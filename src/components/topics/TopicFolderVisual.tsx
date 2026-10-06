/**
 * TopicFolderVisual — 主题文件夹卡的文件夹造型：Rare UI Folder 的几何与动效，改写成 CSS 动效。See RARE-UI-LICENSE.txt.
 *
 * 封面纸露第一份资料（有封面显示封面，否则类型色淡底 + 标题），中间纸是第二份资料的类型色淡底 + 横线，最后一张是横线纸；
 * 磨砂翻盖左下角写「N 份资料 · M 篇文档」，随翻盖一起翻动。悬停 / 聚焦由外层 `.topic-folder-trigger` 触发。
 */

import { useId, useState } from 'react';
import type { Book } from '@/types/book';
import './topic-folder-visual.css';

const FLAP_PATH = 'M0 25C0 11.1929 11.1929 0 25 0H136.084C143.044 0 149.689 2.90139 154.42 8.00608L178.08 33.5343C182.811 38.639 189.456 41.5404 196.416 41.5404H296C309.807 41.5404 321 52.7333 321 66.5404V216C321 229.807 309.807 241 296 241H25C11.1929 241 0 229.807 0 216V25Z';

export function TopicFolderVisual({ materials, outputCount }: {
  /** 该主题的资料，纸张取前两份 */
  materials: Book[];
  outputCount: number;
}) {
  const clipId = `topic-folder-${useId().replace(/:/g, '')}`;
  const [failedCover, setFailedCover] = useState<string | null>(null);
  const [first, second] = materials;

  return (
    <span className="topic-folder" aria-hidden="true">
      <span className="topic-folder__frame">
        <span className="topic-folder__back" />
        <span className="topic-folder__paper topic-folder__paper--right"><span className="topic-folder__lines" /></span>
        <span className={`topic-folder__paper topic-folder__paper--middle${second ? ` topic-folder__paper--typed topic-folder__paper--${second.format}` : ''}`}>
          <span className="topic-folder__lines" />
        </span>
        <span className={`topic-folder__paper topic-folder__paper--cover${first ? ` topic-folder__paper--typed topic-folder__paper--${first.format}` : ''}`}>
          {!first ? (
            <span className="topic-folder__lines" />
          ) : first.coverData && first.coverData !== failedCover ? (
            <img src={first.coverData} alt="" loading="lazy" onError={() => setFailedCover(first.coverData ?? null)} />
          ) : (
            <span className="topic-folder__cover-title">{first.title || '未命名资料'}</span>
          )}
        </span>
        <span className="topic-folder__flap">
          <span className="topic-folder__glass" style={{ clipPath: `url(#${clipId})` }} />
          <svg viewBox="0 0 321 241" fill="none" className="topic-folder__outline">
            <defs>
              <clipPath id={clipId} clipPathUnits="objectBoundingBox">
                <path d={FLAP_PATH} transform="scale(0.0031152648 0.0041493776)" />
              </clipPath>
            </defs>
            <path d={FLAP_PATH} className="topic-folder__edge" />
          </svg>
          <span className="topic-folder__meta">
            <span className="topic-folder__big">{materials.length}</span> 份资料{outputCount > 0 && ` · ${outputCount} 篇主题页`}
          </span>
        </span>
      </span>
    </span>
  );
}
