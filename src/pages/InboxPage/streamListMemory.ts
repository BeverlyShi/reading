/**
 * 订阅动态列表记着的样子：哪个范围 + 筛选（key）、画到第几条、滚到哪。FeedStreamList 卸载（进正文）后还留着，
 * 从正文返回时 key 对得上就恢复。单独成一个小模块：App 点侧栏「订阅」时要清掉它，又不该为此把整个订阅页拉进首包。
 */
export interface StreamListView {
  key: string;
  limit: number;
  scrollTop: number;
}

let lastView: StreamListView | null = null;

export function getStreamListView(): StreamListView | null {
  return lastView;
}

export function setStreamListView(view: StreamListView): void {
  lastView = view;
}

/**
 * 忘掉记着的列表位置。测试在用例之间清场用；点侧栏进订阅也用——侧栏是「回到订阅列表那一层」，从顶上一批开始，
 * 不恢复上回滚到的深处：恢复要把那么多行同步建出来（滚过几百条就是几百行），切栏目的开销又会跟着数据量涨。
 */
export function resetStreamListMemory(): void {
  lastView = null;
}
