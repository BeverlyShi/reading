// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { calcPosition, ABOVE_GAP, BELOW_GAP, NAV_H, MIN_USABLE_HEIGHT } from '../bubblePosition';

// ── Test helpers ──────────────────────────────────────────────────────────────
const CONTAINER_W = 600;
const CONTAINER_H = 700;

/** SourceQuoteBubble parameters */
const SQ_PARAMS = {
  bubbleW: 320,
  formCap: 260,
  minUsableHeight: 180, // FIXED_H(100) + MIN_CONTENT_H(80)
};

/** TranslationBubble word/sentence default parameters */
const TB_PARAMS = {
  bubbleW: 280,
  formCap: 220,
  minUsableHeight: MIN_USABLE_HEIGHT, // 80
};

// ── Normal positioning ────────────────────────────────────────────────────────

describe('calcPosition — above display (normal)', () => {
  it('shows above when spaceAbove >= minUsableHeight', () => {
    const r = calcPosition(300, 500, 550, TB_PARAMS.bubbleW, TB_PARAMS.formCap, CONTAINER_W, CONTAINER_H);
    expect(r.transform).toBe('translateX(-50%) translateY(-100%)');
    expect(r.maxHeight).toBeGreaterThanOrEqual(TB_PARAMS.minUsableHeight);
    expect(r.maxHeight).toBeLessThanOrEqual(TB_PARAMS.formCap);
  });

  it('positions above anchor with ABOVE_GAP gap', () => {
    const r = calcPosition(300, 500, 550, TB_PARAMS.bubbleW, TB_PARAMS.formCap, CONTAINER_W, CONTAINER_H);
    expect(r.topPx).toBe(500 - ABOVE_GAP);
  });
});

describe('calcPosition — below display (normal)', () => {
  it('shows below when spaceAbove < minUsableHeight', () => {
    const r = calcPosition(300, 20, 60, TB_PARAMS.bubbleW, TB_PARAMS.formCap, CONTAINER_W, CONTAINER_H);
    expect(r.transform).toBe('translateX(-50%)');
  });

  it('positions below anchor with BELOW_GAP gap', () => {
    const r = calcPosition(300, 20, 60, TB_PARAMS.bubbleW, TB_PARAMS.formCap, CONTAINER_W, CONTAINER_H);
    expect(r.topPx).toBe(60 + BELOW_GAP);
  });
});

// ── Safety flip ───────────────────────────────────────────────────────────────

describe('calcPosition — safety flip', () => {
  it('flips to above when below has less space than above', () => {
    // Selection fills most of container — both sides tight, below worse
    // y=20, yBottom=700 → spaceAbove=0, spaceBelow=-78
    const r = calcPosition(300, 20, 700, TB_PARAMS.bubbleW, TB_PARAMS.formCap, CONTAINER_W, 700);
    expect(r.transform).toBe('translateX(-50%) translateY(-100%)');
  });

  it('does NOT flip when below genuinely has more space', () => {
    // Selection at top, plenty of room below
    const r = calcPosition(300, 10, 50, TB_PARAMS.bubbleW, TB_PARAMS.formCap, CONTAINER_W, CONTAINER_H);
    expect(r.transform).toBe('translateX(-50%)');
  });
});

// ── maxHeight floor = minUsableHeight ─────────────────────────────────────────

describe('calcPosition — maxHeight floor', () => {
  it('TranslationBubble floor is 80', () => {
    const r = calcPosition(300, 10, 30, TB_PARAMS.bubbleW, TB_PARAMS.formCap, CONTAINER_W, 200);
    expect(r.maxHeight).toBeGreaterThanOrEqual(80);
  });

  it('SourceQuoteBubble floor is 180', () => {
    const r = calcPosition(300, 10, 30, SQ_PARAMS.bubbleW, SQ_PARAMS.formCap, CONTAINER_W, 200, SQ_PARAMS.minUsableHeight);
    expect(r.maxHeight).toBeGreaterThanOrEqual(180);
  });

  it('never falls below minUsableHeight even when space is zero', () => {
    const r = calcPosition(300, 0, 700, SQ_PARAMS.bubbleW, SQ_PARAMS.formCap, CONTAINER_W, 700, SQ_PARAMS.minUsableHeight);
    expect(r.maxHeight).toBeGreaterThanOrEqual(SQ_PARAMS.minUsableHeight);
  });

  it('respects formCap upper bound', () => {
    const r = calcPosition(300, 500, 550, SQ_PARAMS.bubbleW, SQ_PARAMS.formCap, CONTAINER_W, CONTAINER_H, SQ_PARAMS.minUsableHeight);
    expect(r.maxHeight).toBeLessThanOrEqual(SQ_PARAMS.formCap);
  });
});

// ── Runtime debug scenario (exact repro from console) ─────────────────────────

describe('calcPosition — runtime debug scenario', () => {
  it('SourceQuoteBubble gets 180px maxHeight (not 80px)', () => {
    // Exact values from the console debug output
    const r = calcPosition(307.99, 24, 245, 320, 260, 571, 340, 180);
    // spaceAbove=4, spaceBelow=17, showBelow=true, maxHeight=max(180,min(260,17))=180
    expect(r.maxHeight).toBe(180);
  });

  it('bubble bottom does not exceed NAV_H zone', () => {
    const r = calcPosition(307.99, 24, 245, 320, 260, 571, 340, 180);
    const effectiveBottom = 340 - NAV_H - 4;
    expect(r.topPx + r.maxHeight).toBeLessThanOrEqual(effectiveBottom);
  });

  it('content area has at least MIN_CONTENT_H=80px after fixed UI', () => {
    const r = calcPosition(307.99, 24, 245, 320, 260, 571, 340, 180);
    const FIXED_UI = 100;
    expect(r.maxHeight - FIXED_UI).toBeGreaterThanOrEqual(80);
  });
});

// ── Horizontal clamping ───────────────────────────────────────────────────────

describe('calcPosition — horizontal clamping', () => {
  it('clamps left when x is too far left', () => {
    const r = calcPosition(0, 300, 350, TB_PARAMS.bubbleW, TB_PARAMS.formCap, CONTAINER_W, CONTAINER_H);
    expect(r.clampedX).toBeGreaterThanOrEqual(TB_PARAMS.bubbleW / 2 + 8);
  });

  it('clamps right when x is too far right', () => {
    const r = calcPosition(CONTAINER_W, 300, 350, TB_PARAMS.bubbleW, TB_PARAMS.formCap, CONTAINER_W, CONTAINER_H);
    expect(r.clampedX).toBeLessThanOrEqual(CONTAINER_W - TB_PARAMS.bubbleW / 2 - 8);
  });
});

// ── Zero container guard ──────────────────────────────────────────────────────

describe('calcPosition — zero container guard', () => {
  it('returns safe defaults when containerWidth is 0', () => {
    const r = calcPosition(300, 100, 150, 280, 220, 0, CONTAINER_H);
    expect(r.maxHeight).toBe(MIN_USABLE_HEIGHT);
    expect(r.transform).toBe('translateX(-50%) translateY(-100%)');
    expect(r.clampedX).toBe(300);
    expect(r.topPx).toBe(100 - ABOVE_GAP);
  });

  it('returns safe defaults when containerHeight is 0', () => {
    const r = calcPosition(300, 100, 150, 280, 220, CONTAINER_W, 0);
    expect(r.maxHeight).toBe(MIN_USABLE_HEIGHT);
  });

  it('returns safe defaults when both dimensions are 0', () => {
    const r = calcPosition(300, 100, 150, 280, 220, 0, 0);
    expect(r.maxHeight).toBe(MIN_USABLE_HEIGHT);
  });
});

// ── topPx clamping ────────────────────────────────────────────────────────────

describe('calcPosition — topPx clamping', () => {
  it('show-below: bubble stays within NAV_H clearance', () => {
    const r = calcPosition(300, 0, 5, TB_PARAMS.bubbleW, TB_PARAMS.formCap, CONTAINER_W, CONTAINER_H);
    expect(r.transform).toBe('translateX(-50%)');
    expect(r.topPx + r.maxHeight).toBeLessThanOrEqual(CONTAINER_H - NAV_H);
  });
});

