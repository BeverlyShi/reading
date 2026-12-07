/**
 * 导入后的「轻量 AI」（摘要 + 自动归进旧分组）早已停用：导入一律落待整理，放进主题由用户手动做。
 * 执行代码随架构 v2 任务 B4 删除（找回：git show d338412:src/services/lightweightAiService.ts）；
 * 结果的形状还留着，书库与对话导入的回调签名沿用它。
 */
export interface LightweightAiResult {
  aiSummary: string;
  tags: string[];
  topicId: string | null;
  /** 归类来源：被手动钉住（topic_source='user'）时 AI 不挪，回传 'user' + 原 topicId */
  topicSource: 'ai' | 'user';
  /** AI 给出的主题名（null = 无法识别/钉住保留原归类） */
  topicName: string | null;
  /** 本次是否新建了主题 */
  topicIsNew: boolean;
}
