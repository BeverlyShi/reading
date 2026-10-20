/**
 * rewrite-update-yml.mjs — 把 electron-builder 生成的更新清单（latest-mac.yml / latest.yml）里的文件地址
 * 改写成 R2 上 `releases/<版本>/` 的绝对地址，供推广（promote）时放进 `latest/`。
 *
 * 为什么要改写：electron-builder 写的 `url` / `path` 是相对文件名，app 会拿它拼在清单所在目录后面，
 * 也就是 `latest/<文件名>`；而安装包只留档在 `releases/<版本>/`，`latest/` 下只有官网按钮用的固定名。
 * 所以清单里的地址要指回留档目录。
 *
 *   node scripts/release/rewrite-update-yml.mjs --version 0.9.2 --base-url https://dl.readingwiki.com \
 *     --in latest-mac.yml --out latest-mac.yml
 *
 * 成功时把清单引用到的文件名逐行打到 stdout（推广流程拿它核对 R2 上文件齐不齐）。
 * 按行改写，不引 YAML 库：清单格式固定，只动 `url:` / `path:` 两种行，其余原样保留（sha512 等不能碰）。
 * 纯 Node，不装依赖。
 */
import fs from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const URL_LINE = /^(\s*(?:-\s+)?)(url|path):\s*(.*?)\s*$/;
const VERSION_LINE = /^version:\s*(.*?)\s*$/;

function unquote(value) {
  const m = /^(['"])(.*)\1$/.exec(value);
  return m ? m[2] : value;
}

/**
 * 改写清单文本。
 * @param {string} text 清单原文
 * @param {{ version: string, baseUrl: string }} opts version 不带 v；baseUrl 形如 https://dl.readingwiki.com
 * @returns {{ text: string, files: string[] }} 改写后的文本，以及引用到的文件名（去重，按出现顺序）
 */
export function rewriteUpdateYml(text, { version, baseUrl }) {
  if (!version) throw new Error('缺少版本号');
  if (!baseUrl) throw new Error('缺少 base-url');
  const prefix = `${baseUrl.replace(/\/+$/, '')}/releases/${version}/`;

  let declared = null;
  const files = [];
  const lines = text.split(/\r?\n/).map(line => {
    const v = VERSION_LINE.exec(line);
    if (v) declared = unquote(v[1]);

    const m = URL_LINE.exec(line);
    if (!m) return line;
    const [, lead, key, raw] = m;
    const value = unquote(raw);
    if (!value) throw new Error(`${key} 没有值：${line}`);
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      throw new Error(`${key} 已经是绝对地址（${value}）：这份清单像是改写过的，应拿 releases/ 下的原件来改`);
    }
    if (value.includes('/') || value.includes('\\')) {
      throw new Error(`${key} 不是单纯的文件名：${value}`);
    }
    if (!files.includes(value)) files.push(value);
    return `${lead}${key}: ${prefix}${encodeURIComponent(value)}`;
  });

  if (declared === null) throw new Error('清单里没有 version 字段');
  if (declared !== version) {
    throw new Error(`清单里的版本是 ${declared}，与要推广的 ${version} 不一致`);
  }
  if (files.length === 0) throw new Error('清单里没有任何 url / path');
  return { text: lines.join('\n'), files };
}

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`多余的参数：${arg}`);
    flags[arg.slice(2)] = argv[i + 1];
    i += 1;
  }
  return flags;
}

function need(flags, name) {
  const value = flags[name];
  if (!value) throw new Error(`缺少参数 --${name}`);
  return value;
}

function main(argv) {
  const flags = parseFlags(argv);
  const { text, files } = rewriteUpdateYml(fs.readFileSync(need(flags, 'in'), 'utf8'), {
    version: need(flags, 'version'),
    baseUrl: need(flags, 'base-url'),
  });
  fs.writeFileSync(need(flags, 'out'), text);
  process.stdout.write(`${files.join('\n')}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[rewrite-update-yml] ${error.message}`);
    process.exit(1);
  }
}
