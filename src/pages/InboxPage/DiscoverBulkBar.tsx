/**
 * DiscoverBulkBar — 发现页勾选之后底部居中的浮条（发现页表格化方案 §0.5，外壳与按钮样式同订阅页的 FeedBulkBar）。
 *
 * 「已选 N 个」|「订阅到…」（TopicPicker，向上弹）|「取消订阅」| ×。
 * 混选时各管各的：「订阅到…」只订其中未订阅的（picker 里提示已订阅的会跳过），「取消订阅」只取消其中已订阅的；
 * 全是已订阅 →「订阅到…」置灰，全是未订阅 →「取消订阅」置灰。做完一个动作就清掉选择。
 */
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DiscoverRow } from '@/services/feed/discoverTable';
import type { FeedFolder } from '@/services/feed/types';
import { BAR_BTN, BarShell } from './FeedBulkBar';
import { TopicPicker } from './TopicPicker';
import { createTopicAndFollow, followToTopic, unsubscribeFeeds } from './feedActions';

const DISABLED = 'disabled:pointer-events-none disabled:opacity-40';

export function DiscoverBulkBar({ rows, folders, onClear }: {
  /** 勾选的行（按表格可见顺序） */
  rows: DiscoverRow[];
  folders: FeedFolder[];
  onClear: () => void;
}) {
  const [picking, setPicking] = useState(false);
  if (!rows.length) return null;

  const toFollow = rows.filter(row => !row.feed).map(row => row.entry);
  const toUnsubscribe = rows.flatMap(row => (row.feed ? [row.feed] : []));
  const mixed = toFollow.length > 0 && toUnsubscribe.length > 0;

  return (
    <BarShell label={`已选 ${rows.length} 个`} onClear={onClear}>
      <TopicPicker
        folders={folders}
        current={undefined}
        hint={mixed ? '订阅到哪个主题（已订阅的会跳过）' : '订阅到哪个主题'}
        open={picking}
        onOpenChange={setPicking}
        onPick={folderId => { onClear(); void followToTopic(toFollow, folderId); }}
        onCreate={name => { onClear(); void createTopicAndFollow(toFollow, name); }}
        side="top"
        trigger={(
          <button type="button" disabled={!toFollow.length} className={cn(BAR_BTN, DISABLED)}>
            <Plus />订阅到…
          </button>
        )}
      />
      <button
        type="button"
        disabled={!toUnsubscribe.length}
        className={cn(BAR_BTN, DISABLED, 'text-destructive hover:bg-destructive/8')}
        onClick={() => { onClear(); unsubscribeFeeds(toUnsubscribe); }}
      >
        <Trash2 />取消订阅
      </button>
    </BarShell>
  );
}
