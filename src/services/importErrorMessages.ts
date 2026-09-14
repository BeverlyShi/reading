/**
 * importErrorMessages.ts — 导入失败的错误码 → 中文文案（导入弹窗与对话内导入共用）
 *
 * 原来这套映射只长在 ImportModal 里；对话内导入（决策 9：失败要说人话并引导去导入弹窗手动导）
 * 需要同一份措辞，抄第二份必然漂移，故整体抽到这里。纯函数、无 IO。
 *
 * 分三组按来源匹配（播客 / 知乎 / 网络与解析），`importErrorText` 按同一优先级串起来，
 * 认不出来的一律交给调用方给的兜底句——错误码是内部约定，不该原样漏给用户。
 */

/** 播客适配器错误码（BEV-250） */
export function podcastImportError(msg?: string): string | null {
  if (!msg) return null;
  if (msg.includes('UNSUPPORTED_PODCAST_SOURCE'))
    return '暂不支持该播客来源（如 Apple / Spotify），目前支持小宇宙和标准 RSS / Fireside';
  if (msg.includes('XIAOYUZHOU_PRIVATE_MEDIA')) return '该单集为付费 / 会员内容，无法获取音频';
  if (msg.includes('RSS_EPISODE_NOT_FOUND')) return '未在该播客 RSS 中找到这一期，请确认是单集链接';
  if (
    msg.includes('AUDIO_NOT_FOUND') ||
    msg.includes('ENCLOSURE_NOT_FOUND') ||
    msg.includes('RSS_NO_ITEMS') ||
    msg.includes('RSS_PARSE_FAILED')
  )
    return '未能从该链接解析出播客音频，请确认地址是否正确';
  return null;
}

/** 知乎抓取失败码（BEV-201） */
export function zhihuImportError(msg?: string): string | null {
  if (!msg) return null;
  if (msg.includes('ZHIHU_LOGIN_REQUIRED')) return '该知乎回答需要登录才能查看，暂时无法导入';
  if (msg.includes('ZHIHU_RISK_WALL')) return '知乎触发了安全验证，请稍后再试';
  if (msg.includes('ZHIHU_CHALLENGE_FAILED')) return '知乎安全验证未通过，请稍后重试';
  if (msg.includes('ZHIHU_TIMEOUT')) return '抓取知乎回答超时，请检查网络后重试';
  if (msg.includes('ZHIHU_')) return '知乎回答抓取失败，请稍后重试';
  return null;
}

/** 网络与正文提取失败：HTTP 状态码、Readability、扫描版 PDF */
export function networkImportError(msg?: string): string | null {
  if (!msg) return null;
  if (msg.includes('HTTP 403') || msg.includes('HTTP 401')) return '该网页需要登录才能访问，无法导入';
  const http = msg.match(/HTTP \d+/)?.[0];
  if (http) return `网页访问失败（${http}），请检查地址是否正确`;
  if (msg.includes('READABILITY_FAILED')) return '无法提取正文，该页面可能需要 JavaScript 渲染或登录';
  if (msg.includes('Unsupported format')) return '暂不支持这种格式';
  return null;
}

/** 三组按序匹配，都认不出就回兜底句 */
export function importErrorText(msg: string | undefined, fallback: string): string {
  return podcastImportError(msg) ?? zhihuImportError(msg) ?? networkImportError(msg) ?? fallback;
}

/**
 * 从原始错误信息里挑出一个可上报的错误码（对话内导入把它一并交给模型，便于它复述得准）。
 * 认不出来返回 'PARSE_FAILED'——不把整串堆栈原样外泄。
 */
const KNOWN_CODES = [
  'DUPLICATE',
  'ZHIHU_LOGIN_REQUIRED',
  'ZHIHU_RISK_WALL',
  'ZHIHU_CHALLENGE_FAILED',
  'ZHIHU_TIMEOUT',
  'UNSUPPORTED_PODCAST_SOURCE',
  'XIAOYUZHOU_PRIVATE_MEDIA',
  'RSS_EPISODE_NOT_FOUND',
  'AUDIO_NOT_FOUND',
  'ENCLOSURE_NOT_FOUND',
  'RSS_NO_ITEMS',
  'RSS_PARSE_FAILED',
  'READABILITY_FAILED',
  'SCANNED_PDF',
] as const;

export function importErrorCode(msg?: string): string {
  if (!msg) return 'PARSE_FAILED';
  const known = KNOWN_CODES.find(code => msg.includes(code));
  if (known) return known;
  return msg.match(/HTTP \d+/)?.[0].replace(' ', '_') ?? 'PARSE_FAILED';
}
