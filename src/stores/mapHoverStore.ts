/**
 * mapHoverStore — 主题地图抽屉里「地图 ↔ 下方列表」的悬停联动：停在列表行上，地图对应节点出字、连线加深；
 * 停在组名上，那块主题区域描边；反过来停在地图节点上，列表那一行出底。
 *
 * 只给抽屉里的小图用（全库地图不读不写）；同一时刻只有一个抽屉，所以一个全局值就够。
 * 存的是关系图节点 id（`page:<rel>` / `book:<id>`），null = 没停在任何东西上。
 */
import { create } from 'zustand';

type MapHoverStore = {
  id: string | null;
  set: (id: string | null) => void;
};

export const useMapHoverStore = create<MapHoverStore>(set => ({
  id: null,
  set: id => set(state => (state.id === id ? state : { id })),
}));
