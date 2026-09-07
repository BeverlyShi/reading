/** 知识库页面关系的共享类型。 */

/** 父子将 parent/children 合为一种关系，方向保存在地图边中。 */
export type RelationKind = 'parent' | 'related' | 'depends' | 'conflict' | 'link';
