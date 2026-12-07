/**
 * 划词翻译的存档（1.8，架构 v2 任务 B4）：阅读页划词 / 划句翻出来的结果存一条，翻译面板与生词卡读它。
 */
import { Type } from 'typebox';

import { command, query } from '../op.js';
import { Id, Millis } from '../schema.js';

const HighlightType = Type.Union([Type.Literal('word'), Type.Literal('sentence')]);

export const Translation = Type.Object({
  id: Id,
  bookId: Id,
  sourceText: Type.String(),
  targetText: Type.String(),
  contextSentence: Type.Optional(Type.String()),
  cfiPosition: Type.Optional(Type.String()),
  highlightType: HighlightType,
  provider: Type.String(),
  createdAt: Millis,
  isFlashcard: Type.Boolean(),
});

export const TRANSLATIONS = {
  'translations.list': query('一份资料存下的翻译，新的在前', Type.Object({ bookId: Id }), Type.Array(Translation)),
  'translations.save': command(
    '存一条翻译',
    Type.Object({
      bookId: Id,
      sourceText: Type.String(),
      targetText: Type.String(),
      contextSentence: Type.Optional(Type.String()),
      cfiPosition: Type.Optional(Type.String()),
      highlightType: HighlightType,
      isFlashcard: Type.Boolean(),
    }),
    Translation,
    { callers: ['ui'] },
  ),
  'translations.delete': command('删一条翻译', Type.Object({ id: Id }), Type.Null(), { callers: ['ui'] }),
} as const;
