/**
 * youtube/subtitles.ts — YouTube 字幕当文字稿用到的纯函数（不碰 electron，测试直接 import）。
 *
 * 选哪条字幕：说的是什么语言就要什么语言的字幕，翻译出来的不要（文字稿要和声音对得上）。
 *   · 人工字幕优先于自动字幕；视频原语言（yt-dlp 的 language）对得上的才算；
 *   · 自动字幕只要原语言那条（yt-dlp 把它标成 `<语言>-orig`，或键名就是原语言），其余都是机器翻译；
 *   · 不知道原语言时：人工字幕按中文 → 英文 → 第一条挑；自动字幕只认 `-orig`、或只有一条的。
 * 解析：json3（YouTube 自己的格式，自动字幕每个事件只带新出的词）和 vtt（自动字幕是滚动的，
 * 每一屏重复上一行，要去重）都转成「一行一段」的碎片，再按句末标点 / 停顿 / 长度合并成句子级的段。
 */

export interface SubtitleTrack {
  /** yt-dlp 里的语言键（`--sub-langs` 用） */
  lang: string;
  /** true = 自动字幕（--write-auto-subs） */
  auto: boolean;
}

export interface SubtitleInfo {
  language?: unknown;
  subtitles?: unknown;
  automatic_captions?: unknown;
}

/** 合并后的一句：时间是毫秒 */
export interface CaptionSegment {
  idx: number;
  beginMs: number;
  endMs: number;
  text: string;
}

interface Fragment {
  startMs: number;
  endMs: number;
  text: string;
}

/** 不是字幕的轨（聊天回放） */
const NOT_CAPTIONS = new Set(['live_chat', 'rechat']);

function trackKeys(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object') return [];
  return Object.entries(raw as Record<string, unknown>)
    .filter(([key, formats]) => !NOT_CAPTIONS.has(key) && Array.isArray(formats) && formats.length > 0)
    .map(([key]) => key);
}

/** 语言主干：`en-US` → `en`，`zh-Hans` → `zh`，`en-orig` → `en` */
function baseLang(lang: string): string {
  return lang.toLowerCase().split(/[-_]/)[0];
}

function firstOfBase(keys: string[], base: string): string | undefined {
  // 完全相同的优先（`en` 胜过 `en-GB`）
  return keys.find(key => key.toLowerCase() === base) ?? keys.find(key => baseLang(key) === base);
}

/** 按上面的规则挑一条字幕；没有能用的返回 null（走语音识别） */
export function pickSubtitleTrack(info: SubtitleInfo): SubtitleTrack | null {
  const orig = typeof info.language === 'string' && info.language.trim() ? baseLang(info.language.trim()) : null;
  const manual = trackKeys(info.subtitles);
  const auto = trackKeys(info.automatic_captions);
  const autoOrig = auto.filter(key => /-orig$/i.test(key));

  if (orig) {
    const m = firstOfBase(manual, orig);
    if (m) return { lang: m, auto: false };
    const a = autoOrig.find(key => baseLang(key) === orig) ?? firstOfBase(auto.filter(key => !/-orig$/i.test(key)), orig);
    if (a) return { lang: a, auto: true };
    // 写的原语言和字幕键对不上（少见）：自动字幕里标了 -orig 的就是原声
    if (autoOrig.length > 0) return { lang: autoOrig[0], auto: true };
    return null;
  }
  const m = firstOfBase(manual, 'zh') ?? firstOfBase(manual, 'en') ?? manual[0];
  if (m) return { lang: m, auto: false };
  if (autoOrig.length > 0) return { lang: autoOrig[0], auto: true };
  if (auto.length === 1) return { lang: auto[0], auto: true };
  return null;
}

/** `--sub-langs` 收正则：语言键按字面精确匹配 */
export function subLangsArg(lang: string): string {
  return `^${lang.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 自动字幕里的音效标注（[Music]、[音乐]、[Applause]）不算说话 */
function isSoundTag(text: string): boolean {
  return /^[[(（【][^\])）】]{1,30}[\])）】]$/.test(text);
}

/** json3：每个事件一段，文字是 segs 拼起来的 */
export function parseJson3(raw: string): Fragment[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  const events = (data as { events?: unknown })?.events;
  if (!Array.isArray(events)) return [];
  const out: Fragment[] = [];
  for (const event of events as Array<Record<string, unknown>>) {
    const segs = event?.segs;
    if (!Array.isArray(segs)) continue;
    const start = Number(event.tStartMs);
    if (!Number.isFinite(start)) continue;
    const text = clean(decodeEntities(segs.map(seg => String((seg as { utf8?: unknown })?.utf8 ?? '')).join('')));
    if (!text || isSoundTag(text)) continue;
    const duration = Number(event.dDurationMs);
    out.push({ startMs: start, endMs: start + (Number.isFinite(duration) && duration > 0 ? duration : 0), text });
  }
  return out;
}

function vttTime(raw: string): number | null {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(raw.trim());
  if (!m) return null;
  const [, h, min, sec, frac] = m;
  return ((Number(h ?? 0) * 60 + Number(min)) * 60 + Number(sec)) * 1000 + Number(frac.padEnd(3, '0'));
}

/**
 * vtt：去掉行内时间戳与样式标签；自动字幕每一屏会重复上一屏的行，和最近几行一样的就跳过，
 * 只留新出的那一行。
 */
export function parseVtt(raw: string): Fragment[] {
  const blocks = raw.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const out: Fragment[] = [];
  const recent: string[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const at = lines.findIndex(line => line.includes('-->'));
    if (at === -1) continue;
    const [from, rest] = lines[at].split('-->');
    const start = vttTime(from);
    const end = vttTime((rest ?? '').trim().split(/\s+/)[0] ?? '');
    if (start == null) continue;
    for (const line of lines.slice(at + 1)) {
      const text = clean(decodeEntities(line.replace(/<[^>]*>/g, '')));
      if (!text || isSoundTag(text) || recent.includes(text)) continue;
      recent.push(text);
      if (recent.length > 3) recent.shift();
      out.push({ startMs: start, endMs: end ?? start, text });
    }
  }
  return out;
}

const SENTENCE_END = /[.?!。？！…♪]["'”’)）]*$/;
/** 停顿超过这么久就断句（自动字幕没有标点，只能靠停顿与长度） */
const PAUSE_MS = 1500;
/** 一句最长这么多字 / 这么久，超了就在碎片边界断开 */
const MAX_CHARS = 160;
const MAX_MS = 20_000;

function joinText(prev: string, next: string): string {
  if (!prev) return next;
  // 中文、日文直接接；拉丁文字补一个空格
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}，。、？！：；]$/u.test(prev)
    && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}，。、？！：；]/u.test(next)
    ? prev + next
    : `${prev} ${next}`;
}

/** 碎片合并成句子级的段（时间单调不减，结束时间不早于开始） */
export function mergeCaptionFragments(fragments: Fragment[]): CaptionSegment[] {
  const sorted = [...fragments].sort((a, b) => a.startMs - b.startMs);
  const out: CaptionSegment[] = [];
  let cur: { beginMs: number; endMs: number; text: string } | null = null;
  const flush = () => {
    if (cur && cur.text.trim()) out.push({ idx: out.length, beginMs: cur.beginMs, endMs: Math.max(cur.endMs, cur.beginMs), text: cur.text.trim() });
    cur = null;
  };
  sorted.forEach((frag, i) => {
    const next = sorted[i + 1];
    // 自动字幕的事件时长常常盖住下一句，结束时间截到下一段开头
    const endMs = next && frag.endMs > next.startMs ? Math.max(frag.startMs, next.startMs) : frag.endMs;
    if (cur && (frag.startMs - cur.endMs > PAUSE_MS || cur.text.length >= MAX_CHARS || frag.startMs - cur.beginMs >= MAX_MS)) flush();
    if (!cur) cur = { beginMs: frag.startMs, endMs, text: frag.text };
    else {
      cur.text = joinText(cur.text, frag.text);
      cur.endMs = Math.max(cur.endMs, endMs);
    }
    if (SENTENCE_END.test(frag.text)) flush();
  });
  flush();
  return out;
}

/** 字幕文件 → 文字稿的段；看不懂的返回空 */
export function captionSegments(raw: string, ext: string): CaptionSegment[] {
  const fragments = ext.toLowerCase() === 'json3' ? parseJson3(raw) : parseVtt(raw);
  return mergeCaptionFragments(fragments);
}

/** yt-dlp 下载进度行 `[download]  42.1% of ...` 里的百分比；不是进度行返回 null */
export function ytDlpDownloadPercent(line: string): number | null {
  const m = /\[download\]\s+([\d.]+)%/.exec(line);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
}

/**
 * 下纯音频的格式：itag 140（m4a AAC 128k）；没有就挑其他 m4a / mp4 里的 AAC 音频，直链下载的。
 * 不要 webm / opus：本地转写用 macOS 的 afconvert 抽音频，它解不了。
 */
export const AUDIO_FORMAT = '140/bestaudio[ext=m4a][protocol^=http]/bestaudio[ext=mp4][protocol^=http]/bestaudio[acodec^=mp4a][protocol^=http]';
