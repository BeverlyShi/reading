/**
 * wiki 内容迁移器（服务进程里跑，会 import `node:*`，界面不要引）。说明见 runner.ts 与 docs/architecture/knowledge-service.md。
 */
export * from './runner.js';
export * from './types.js';
export { registerRewritePage, rewritePage, hashContent, REWRITE_PAGE_OP } from './pageRewrite.js';
export { migratedRelationsContent, withRelatedLine, relatedLine } from './relations.js';
export { retiredPageContent } from './retireKnowledge.js';
export { migratedContent, migratedParents, sameMigratedBody, planSourceMigration, sourcePagesMigration } from './sourcePages.js';
export {
  hasPlanGuideModule,
  learningPlansMigration,
  planHome,
  planIdFor,
  planLegacyPlanMigration,
  planNameFromGuide,
  planReconcileFolders,
} from './learningPlans.js';
