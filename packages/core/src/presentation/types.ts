export type JsonPrimitive = string | number | boolean | null;

export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };
export type JsonSchema = Record<string, unknown>;

export type PresentationAssetKind = 'template' | 'component' | 'style_preset';

export interface PresentationAssetRef<
  K extends PresentationAssetKind = PresentationAssetKind,
> {
  kind: K;
  id: string;
  version: number;
}

export interface OutlineSourceRef {
  outline_node_ids: string[];
}

export type TemplateIntent =
  | 'general'
  | 'chronology'
  | 'comparison'
  | 'hierarchy'
  | 'matrix'
  | 'process'
  | 'spatial';

export interface TemplateDescriptor {
  id: string;
  version: number;
  name: string;
  origin: 'builtin' | 'user';
  description: string;
  intents: TemplateIntent[];
  use_when: string[];
  avoid_when: string[];
  constraints: {
    min_claims?: number;
    max_claims?: number;
    required_features?: Array<{
      key: string;
      min_coverage: number;
    }>;
  };
  params_schema: JsonSchema;
  slot_data_schema: JsonSchema;
  fallback_template_id: string | null;
}

export type MaterialKind =
  | 'explanation'
  | 'quote'
  | 'definition'
  | 'metric'
  | 'comparison'
  | 'process'
  | 'timeline_event'
  | 'example'
  | 'action_items';

export type StandardBlockType =
  | 'paragraph'
  | 'heading2'
  | 'heading3'
  | 'bullet_list'
  | 'ordered_list'
  | 'task_list'
  | 'blockquote'
  | 'table'
  | 'divider';

export interface ComponentDescriptor {
  id: string;
  version: number;
  name: string;
  origin: 'builtin' | 'user';
  description: string;
  accepted_material_kinds: MaterialKind[];
  use_when: string[];
  avoid_when: string[];
  input_schema: JsonSchema;
  constraints: {
    min_items?: number;
    max_items?: number;
    requires_numeric_values?: boolean;
    requires_comparable_units?: boolean;
  };
  examples: Array<{
    description: string;
    data: JsonObject;
  }>;
  fallback_renderer: StandardBlockType;
}

/**
 * 一组画布 token 的覆盖值，不带任何可执行代码：键必须落在 CANVAS token 白名单里，
 * 值过统一的安全校验。同 id 的新版本是一整行新记录，旧版本不可变。
 */
export interface StylePresetDescriptor {
  id: string;
  version: number;
  name: string;
  origin: 'builtin' | 'user';
  description: string;
  tokens: Record<string, string>;
}

export type ComponentData = JsonObject;

export type CardBlockType =
  | StandardBlockType
  | 'image'
  | 'audio'
  | 'video'
  | 'component';

export interface CardBlockCapability {
  type: CardBlockType;
  label: string;
  ai_insertable: boolean;
  requires_existing_asset: boolean;
}

export interface CardContentCapabilities {
  supported_blocks: CardBlockCapability[];
  constraints: {
    heading_levels: number[];
    nested_task_list: boolean;
    interactive_components: boolean;
  };
}

/** 库里存在但进不了 Catalog 的组件：说明书不全的老组件仍能在 UI 里用，AI 不能用。 */
export interface ExcludedComponentNote {
  name: string;
  reason: string;
}

export interface PresentationCatalog {
  schema_version: number;
  catalog_version: number;
  templates: TemplateDescriptor[];
  components: ComponentDescriptor[];
  style_presets: StylePresetDescriptor[];
  card_capabilities: CardContentCapabilities;
  excluded_components?: ExcludedComponentNote[];
}

export interface ManagedAspectState {
  user_modified: boolean;
  locked: boolean;
  current_hash: string;
  last_ai_hash: string | null;
}

export interface RegionPresentationState {
  region_id: string;
  issue_id: string | null;
  template: PresentationAssetRef<'template'> | null;
  layout_state: ManagedAspectState;
  presentation_state: ManagedAspectState;
  /** 区域级样式覆盖的受管理状态；当前值 = 该区域绑定上的 style 引用（没有则为 null）。 */
  style_state: ManagedAspectState;
}

export interface CardPresentationState {
  card_id: string;
  claim_id: string | null;
  region_id: string | null;
  title_state: ManagedAspectState;
  layout_state: ManagedAspectState;
  presentation_state: ManagedAspectState;
  generated_block_count: number;
  user_block_count: number;
  component_block_count: number;
  estimated_chars: number;
}

export type ContentMode = 'auto' | 'overridden' | 'suppressed' | 'detached';

export interface BlockPresentationState {
  block_id: string;
  card_id: string;
  plan_block_key: string | null;
  outline_node_ids: string[];
  block_type: CardBlockType;
  component: PresentationAssetRef<'component'> | null;
  content_mode: ContentMode;
  content_state: ManagedAspectState;
  presentation_state: ManagedAspectState;
  component_data_state: ManagedAspectState | null;
  last_generated_hash: string | null;
  last_outline_version: number | null;
}

export interface CanvasPresentationState {
  schema_version: number;
  topic_id: string;
  outline_version: number;
  presentation_version: number | null;
  is_empty: boolean;
  /** 画布级样式的受管理状态；当前值 = 整块画布当前的 style 引用（没有则为 null）。 */
  style_state: ManagedAspectState;
  regions: RegionPresentationState[];
  cards: CardPresentationState[];
  blocks: BlockPresentationState[];
  unmanaged_summary: {
    free_regions: number;
    free_cards: number;
    user_blocks: number;
  };
}

export interface CardBlockBase extends OutlineSourceRef {
  key: string;
  type: CardBlockType;
}

export interface ParagraphBlockPlan extends CardBlockBase {
  type: 'paragraph';
  text: string;
}

export interface HeadingBlockPlan extends CardBlockBase {
  type: 'heading2' | 'heading3';
  text: string;
}

export interface ListBlockPlan extends CardBlockBase {
  type: 'bullet_list' | 'ordered_list' | 'task_list';
  items: Array<{
    text: string;
    checked?: boolean;
    outline_node_ids: string[];
  }>;
}

export interface BlockquoteBlockPlan extends CardBlockBase {
  type: 'blockquote';
  text: string;
  source_label: string;
  source_chunk_id: string | null;
}

export interface TableBlockPlan extends CardBlockBase {
  type: 'table';
  columns: string[];
  rows: Array<{
    cells: string[];
    outline_node_ids: string[];
  }>;
}

export interface DividerBlockPlan {
  key: string;
  type: 'divider';
  outline_node_ids: [];
}

export interface ComponentBlockPlan extends CardBlockBase {
  type: 'component';
  component: PresentationAssetRef<'component'>;
  data: ComponentData;
  reason: string;
}

export type CardBlockPlan =
  | ParagraphBlockPlan
  | HeadingBlockPlan
  | ListBlockPlan
  | BlockquoteBlockPlan
  | TableBlockPlan
  | DividerBlockPlan
  | ComponentBlockPlan;

export interface ClaimPresentationPlan {
  claim_id: string;
  slot_data: JsonObject;
  blocks: CardBlockPlan[];
}

export interface IssuePresentationPlan {
  issue_id: string;
  template: {
    asset: PresentationAssetRef<'template'>;
    params: JsonObject;
    reason: string;
    confidence: number;
  };
  claims: ClaimPresentationPlan[];
  /** 区域级样式覆盖：缺省 = 不表态，保持现状；显式 null = 清除本区域样式，回到画布级。 */
  style?: PresentationAssetRef<'style_preset'> | null;
}

export interface PresentationPlan {
  schema_version: number;
  plan_id: string;
  topic_id: string;
  outline_version: number;
  base_presentation_version: number | null;
  catalog_version: number;
  /** 画布级样式：缺省 = 不表态，保持现状；显式 null = 清除画布样式，回到主题默认。 */
  canvas_style?: PresentationAssetRef<'style_preset'> | null;
  issues: IssuePresentationPlan[];
}

export type PresentationConflictResolution =
  | 'keep_user'
  | 'accept_ai'
  | 'manual_merge';

export interface TargetedOverwriteAuthorization {
  target_path: string;
  reason: string;
}

export type ConflictResolution =
  | {
      conflict_id: string;
      resolution: 'keep_user' | 'accept_ai';
      merged_value?: never;
    }
  | {
      conflict_id: string;
      resolution: 'manual_merge';
      merged_value: JsonValue;
    };

export interface PresentationApplyPolicy {
  preauthorized_overwrites: TargetedOverwriteAuthorization[];
  conflict_resolutions: ConflictResolution[];
}

export type PresentationConflictKind =
  | 'content'
  | 'layout'
  | 'presentation'
  | 'template'
  | 'component_data'
  | 'style'
  | 'locked';

export interface PresentationConflict {
  conflict_id: string;
  plan_id: string;
  target_path: string;
  conflict_kind: PresentationConflictKind;
  base_value: JsonValue | null;
  user_value: JsonValue;
  proposed_value: JsonValue;
  allowed_resolutions: PresentationConflictResolution[];
}

/**
 * 回执条目的实体口径比绑定表宽一级：画布级样式没有绑定行（entity_id = topic_id），
 * 但它同样是一次 apply 里可被创建/更新的东西，得能在回执里报出来。
 */
export type PresentationEntityType = 'canvas' | 'region' | 'card' | 'block';

export interface PresentationApplyItem {
  entity_type: PresentationEntityType;
  entity_id: string;
  outline_node_ids: string[];
  reason: string;
}

export interface PresentationWarning {
  code: string;
  message: string;
  outline_node_ids: string[];
}

export interface PresentationError {
  code: string;
  path: string;
  message: string;
  outline_node_ids: string[];
}

export interface PresentationApplyResult {
  schema_version: number;
  plan_id: string;
  topic_id: string;
  outline_version: number;
  presentation_version: number | null;
  status: 'applied' | 'needs_decision' | 'rejected';
  conflicts: PresentationConflict[];
  created: PresentationApplyItem[];
  updated: PresentationApplyItem[];
  preserved: PresentationApplyItem[];
  removed: PresentationApplyItem[];
  skipped: PresentationApplyItem[];
  errors: PresentationError[];
  warnings: PresentationWarning[];
}

export interface PresentationInspection {
  schema_version: number;
  topic_id: string;
  outline_version: number;
  catalog: PresentationCatalog;
  state: CanvasPresentationState;
}

export interface PresentOutlineRequest {
  schema_version: number;
  topic_id: string;
  note: string;
  plan: PresentationPlan;
  policy: PresentationApplyPolicy;
}
