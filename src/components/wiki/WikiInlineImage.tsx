/**
 * WikiInlineImage — 正文里的图片（wiki 编辑器 · 批 2a）
 *
 * 从 WikiMarkdown 抽出来，阅读态与编辑态（image 节点的 NodeView）共用一份。
 * 外链原样交给浏览器，wiki 目录内的相对路径走 Rust 读盘转 data URL
 * （asset 白名单是编译期静态的，覆不住运行时自选的 wiki 根）。
 * 读盘期间占位，读失败也占位——正文不该因为一张图缺失而塌掉。
 */

import { useEffect, useMemo, useState, type ImgHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import { classifyImageSrc } from '@/services/wiki/pageView';
import { readImage } from '@/services/wiki/wikiService';
import { useWikiStore } from '@/stores/wikiStore';

export function WikiInlineImage({ src, alt, pageRel, ...rest }: {
  src?: string;
  alt?: string;
  /** 当前页面的 rel：相对路径按它所在目录解析 */
  pageRel?: string;
} & ImgHTMLAttributes<HTMLImageElement>) {
  const { t } = useTranslation('editor');
  const root = useWikiStore(s => s.root);
  const target = useMemo(() => classifyImageSrc(src, pageRel ?? ''), [src, pageRel]);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (target.kind !== 'local') return;
    if (!root) { setFailed(true); return; }
    let alive = true;
    setDataUrl(null);
    setFailed(false);
    readImage(root, target.rel)
      .then(url => { if (alive) setDataUrl(url); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [root, target]);

  if (target.kind === 'external') {
    return <img src={src} alt={alt ?? ''} className="max-w-full rounded-lg" {...rest} />;
  }
  if (target.kind === 'invalid' || failed) {
    return (
      <span className="inline-flex items-center rounded-lg border border-dashed border-border px-2.5 py-1 text-[11px] text-muted-foreground">
        {alt ? t('image.unavailableNamed', { alt }) : t('image.unavailable')}
      </span>
    );
  }
  if (!dataUrl) {
    return (
      <span className="inline-flex items-center rounded-lg border border-dashed border-border/70 px-2.5 py-1 text-[11px] text-muted-foreground/70">
        {t('image.loading')}
      </span>
    );
  }
  return <img src={dataUrl} alt={alt ?? ''} title={target.rel} className="max-w-full rounded-lg" {...rest} />;
}
