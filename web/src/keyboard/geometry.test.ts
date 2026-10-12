import { describe, expect, it } from 'vitest';
import type { Rect } from '../core/types.ts';
import { KEY_COUNTS } from '../core/types.ts';
import { DEFAULT_DISPLAY, pxToDeg } from '../core/units.ts';
import {
  CONTROL_NAMES,
  DEFAULT_GEOMETRY_OPTIONS,
  buildTargets,
  computeKeyboardGeometry,
  controlTargetId,
  geometryLogSummary,
  letterTargetId,
} from './geometry.ts';

const HD = { w: 1920, h: 1080 };
const EPS = 1e-6;

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS;
}

function inside(r: Rect, outer: Rect): boolean {
  return r.x >= outer.x - EPS && r.y >= outer.y - EPS && r.x + r.w <= outer.x + outer.w + EPS && r.y + r.h <= outer.y + outer.h + EPS;
}

const unique = (xs: number[]) => [...new Set(xs.map((x) => Math.round(x * 1000) / 1000))];

describe('computeKeyboardGeometry', () => {
  it('uses the documented defaults', () => {
    expect(DEFAULT_GEOMETRY_OPTIONS).toEqual({
      marginPx: 16,
      gapPx: 16,
      letterFrac: 0.52,
      textFrac: 0.17,
      controlFrac: 0.31,
      controlsPosition: 'bottom',
    });
  });

  it.each(KEY_COUNTS)('K=%i: K letter rects, 4 controls, all inside the viewport and non-overlapping', (k) => {
    for (const vp of [HD, { w: 1280, h: 720 }, { w: 1707, h: 1067 }, { w: 800, h: 1200 }]) {
      const g = computeKeyboardGeometry(vp, k);
      expect(g.letters).toHaveLength(k);
      expect(Object.keys(g.controls)).toEqual([...CONTROL_NAMES]);
      const all = [...g.letters, ...CONTROL_NAMES.map((n) => g.controls[n]), g.textPanel];
      const view = { x: 0, y: 0, ...vp };
      for (const r of all) {
        expect(inside(r, view)).toBe(true);
        expect(r.w).toBeGreaterThan(0);
        expect(r.h).toBeGreaterThan(0);
      }
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) expect(overlaps(all[i], all[j])).toBe(false);
      }
    }
  });

  it('respects the margins and gaps exactly', () => {
    const g = computeKeyboardGeometry(HD, 5);
    expect(g.letterArea.x).toBe(16);
    expect(g.letterArea.y).toBe(16);
    expect(g.letterArea.w).toBe(1888);
    expect(g.textPanel.y).toBeCloseTo(g.letterArea.y + g.letterArea.h + 16, 9);
    expect(g.controlArea.y).toBeCloseTo(g.textPanel.y + g.textPanel.h + 16, 9);
    expect(g.controlArea.y + g.controlArea.h).toBeCloseTo(1080 - 16, 9);
    expect(g.letters[1].x - (g.letters[0].x + g.letters[0].w)).toBeCloseTo(16, 9);
    expect(g.letters[4].x + g.letters[4].w).toBeCloseTo(1920 - 16, 9);
  });

  it('splits the usable height 52 / 17 / 31 by default (1920×1080)', () => {
    const g = computeKeyboardGeometry(HD, 3);
    const usable = 1080 - 2 * 16 - 2 * 16;
    expect(g.letterArea.h).toBeCloseTo(usable * 0.52, 9);
    expect(g.textPanel.h).toBeCloseTo(usable * 0.17, 9);
    expect(g.controlArea.h).toBeCloseTo(usable * 0.31, 9);
  });

  it('K=3 and K=5 are single rows of equal keys spanning the letter area', () => {
    for (const k of [3, 5] as const) {
      const g = computeKeyboardGeometry(HD, k);
      expect(g.grid).toEqual({ cols: k, rows: 1 });
      expect(unique(g.letters.map((r) => r.y))).toHaveLength(1);
      expect(unique(g.letters.map((r) => r.w))).toHaveLength(1);
      expect(g.letters[0].h).toBeCloseTo(g.letterArea.h, 9);
      const xs = g.letters.map((r) => r.x);
      expect([...xs].sort((a, b) => a - b)).toEqual(xs); // left to right in group order
    }
    expect(computeKeyboardGeometry(HD, 3).summary.letterW).toBeCloseTo((1888 - 32) / 3, 9);
    expect(computeKeyboardGeometry(HD, 5).summary.letterW).toBeCloseTo(364.8, 9);
  });

  it('K=8 is a 4×2 grid, row-major, whose columns line up with the controls', () => {
    const g = computeKeyboardGeometry(HD, 8);
    expect(g.grid).toEqual({ cols: 4, rows: 2 });
    const [r0, r1] = [g.letters.slice(0, 4), g.letters.slice(4)];
    expect(unique(r0.map((r) => r.y))).toHaveLength(1);
    expect(unique(r1.map((r) => r.y))).toHaveLength(1);
    expect(r1[0].y).toBeGreaterThan(r0[0].y);
    expect(r1.map((r) => r.x)).toEqual(r0.map((r) => r.x));
    expect(r0.map((r) => r.x)).toEqual(CONTROL_NAMES.map((n) => g.controls[n].x));
    expect(g.summary.letterW).toBeCloseTo(460, 9);
    expect(g.summary.letterH).toBeCloseTo((1016 * 0.52 - 16) / 2, 9);
  });

  it('controls are a 1×4 row in the order delete, accept, next, done', () => {
    const g = computeKeyboardGeometry(HD, 5);
    const xs = CONTROL_NAMES.map((n) => g.controls[n].x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    expect(unique(CONTROL_NAMES.map((n) => g.controls[n].y))).toHaveLength(1);
    expect(g.summary.controlW).toBeCloseTo(460, 9);
    expect(g.summary.controlH).toBeCloseTo(1016 * 0.31, 9);
  });

  it("controlsPosition 'top' mirrors the band order", () => {
    const bottom = computeKeyboardGeometry(HD, 5);
    const top = computeKeyboardGeometry(HD, 5, { controlsPosition: 'top' });
    expect(bottom.letterArea.y).toBeLessThan(bottom.textPanel.y);
    expect(bottom.textPanel.y).toBeLessThan(bottom.controlArea.y);
    expect(top.controlArea.y).toBeLessThan(top.textPanel.y);
    expect(top.textPanel.y).toBeLessThan(top.letterArea.y);
    expect(top.controlArea.y).toBe(16);
    expect(top.summary).toEqual(bottom.summary);
  });

  it('honours custom margins, gaps and fractions, and an offset region', () => {
    const g = computeKeyboardGeometry({ x: 100, y: 50, w: 1000, h: 600 }, 3, {
      marginPx: 10,
      gapPx: 20,
      letterFrac: 2,
      textFrac: 1,
      controlFrac: 1,
    });
    expect(g.viewport).toEqual({ x: 100, y: 50, w: 1000, h: 600 });
    expect(g.letterArea).toEqual({ x: 110, y: 60, w: 980, h: (600 - 20 - 40) / 2 });
    expect(g.textPanel.h).toBeCloseTo(g.controlArea.h, 9);
    expect(g.controlArea.y + g.controlArea.h).toBeCloseTo(50 + 600 - 10, 9);
    expect(g.letters[1].x - (g.letters[0].x + g.letters[0].w)).toBeCloseTo(20, 9);
  });

  it('summarises the minimum letter side in px and, given a display, in degrees', () => {
    const plain = computeKeyboardGeometry(HD, 8);
    expect(plain.summary.minLetterSidePx).toBeCloseTo(Math.min(plain.summary.letterW, plain.summary.letterH), 9);
    expect(plain.summary.minLetterSideDeg).toBeNull();
    expect(plain.summary.minControlSideDeg).toBeNull();

    const g = computeKeyboardGeometry(HD, 8, {}, DEFAULT_DISPLAY);
    expect(g.summary.minLetterSideDeg).toBeCloseTo(pxToDeg(g.summary.minLetterSidePx, DEFAULT_DISPLAY), 9);
    expect(g.summary.minControlSideDeg).toBeCloseTo(pxToDeg(g.summary.minControlSidePx, DEFAULT_DISPLAY), 9);
    // Smaller letter side shrinks monotonically with K (keyboard-design.md §3: 10.2° → 6.3° → 5.0°).
    const degs = KEY_COUNTS.map((k) => computeKeyboardGeometry(HD, k, {}, DEFAULT_DISPLAY).summary.minLetterSideDeg!);
    expect(degs[0]).toBeGreaterThan(degs[1]);
    expect(degs[1]).toBeGreaterThan(degs[2]);
    expect(degs[2]).toBeGreaterThan(4);
  });

  it('geometryLogSummary has exactly the condition_start fields', () => {
    const g = computeKeyboardGeometry(HD, 3, {}, DEFAULT_DISPLAY);
    expect(Object.keys(geometryLogSummary(g)).sort()).toEqual(
      ['controlH', 'controlW', 'letterH', 'letterW', 'minLetterSideDeg', 'minLetterSidePx'].sort(),
    );
  });

  it('floors sizes at zero for degenerate viewports', () => {
    const g = computeKeyboardGeometry({ w: 20, h: 30 }, 8);
    const hits = [...g.letterHits, ...Object.values(g.controlHits)];
    for (const r of [...g.letters, g.textPanel, ...Object.values(g.controls), ...hits]) {
      expect(r.w).toBeGreaterThanOrEqual(0);
      expect(r.h).toBeGreaterThanOrEqual(0);
    }
  });

  it('rejects invalid options', () => {
    expect(() => computeKeyboardGeometry(HD, 3, { gapPx: -1 })).toThrow(RangeError);
    expect(() => computeKeyboardGeometry(HD, 3, { letterFrac: 0 })).toThrow(RangeError);
    expect(() => computeKeyboardGeometry(HD, 4 as 3)).toThrow(RangeError);
  });
});

describe('buildTargets', () => {
  it.each(KEY_COUNTS)('K=%i: letter-i targets in group order, then the four controls', (k) => {
    const g = computeKeyboardGeometry(HD, k);
    const targets = buildTargets(g);
    expect(targets.map((t) => t.id)).toEqual([
      ...Array.from({ length: k }, (_, i) => `letter-${i}`),
      'ctl-delete',
      'ctl-accept',
      'ctl-next',
      'ctl-done',
    ]);
    targets.slice(0, k).forEach((t, i) => {
      expect(t).toEqual({ id: letterTargetId(i), role: 'letter', index: i, rect: g.letterHits[i], enabled: true });
    });
    for (const name of CONTROL_NAMES) {
      const t = targets.find((x) => x.id === controlTargetId(name))!;
      expect(t.role).toBe(name);
      expect(t.rect).toEqual(g.controlHits[name]);
      expect(t.enabled).toBe(true);
      expect(t.index).toBeUndefined();
    }
  });

  it('Done needs a 2× dwell and does not repeat; other targets use the defaults', () => {
    const targets = buildTargets(computeKeyboardGeometry(HD, 5));
    const done = targets.find((t) => t.role === 'done')!;
    expect(done.dwellScale).toBe(2);
    expect(done.allowRepeat).toBe(false);
    for (const t of targets.filter((x) => x.role !== 'done')) {
      expect(t.dwellScale).toBeUndefined();
      expect(t.allowRepeat).toBeUndefined();
    }
  });

  it('copies the rects (mutating a target does not change the geometry)', () => {
    const g = computeKeyboardGeometry(HD, 3);
    const targets = buildTargets(g);
    targets[0].rect.x = -1;
    expect(g.letterHits[0].x).toBe(0);
    expect(g.letters[0].x).toBe(16);
  });
});

describe('hit rects (gaps are visual only, ARCHITECTURE §4)', () => {
  const area = (r: Rect) => r.w * r.h;
  const cases = KEY_COUNTS.flatMap((k) =>
    (['bottom', 'top'] as const).map((controlsPosition) => ({ k, controlsPosition })),
  );

  it.each(cases)('K=$k, controls $controlsPosition: hit rects contain their keys and tile both bands', ({ k, controlsPosition }) => {
    const region = { x: 0, y: 52, w: 1920, h: 1028 };
    const g = computeKeyboardGeometry(region, k, { controlsPosition });
    const hits = [...g.letterHits, ...CONTROL_NAMES.map((n) => g.controlHits[n])];
    const keys = [...g.letters, ...CONTROL_NAMES.map((n) => g.controls[n])];
    keys.forEach((key, i) => expect(inside(key, hits[i])).toBe(true));
    for (let i = 0; i < hits.length; i++) {
      expect(inside(hits[i], g.viewport)).toBe(true);
      expect(overlaps(hits[i], g.textPanel)).toBe(false);
      for (let j = i + 1; j < hits.length; j++) expect(overlaps(hits[i], hits[j])).toBe(false);
    }
    // No overlaps + total area = region minus the full-width text row (panel and its two gaps) ⇒ tiling.
    const textRow = region.w * (g.textPanel.h + 2 * g.options.gapPx);
    const total = hits.reduce((s, r) => s + area(r), 0);
    expect(total).toBeCloseTo(area(g.viewport) - textRow, 6);
  });

  it('points in the gaps between keys and in the outer margins hit a key; the text-panel gap does not', () => {
    const g = computeKeyboardGeometry(HD, 8);
    const targets = buildTargets(g);
    const hitAt = (x: number, y: number) =>
      targets.filter((t) => x >= t.rect.x && x < t.rect.x + t.rect.w && y >= t.rect.y && y < t.rect.y + t.rect.h);
    const [l0, l1, , , l4] = g.letters;
    const midY = l0.y + l0.h / 2;
    const gapX = l0.x + l0.w; // the 16 px gap between letter-0 and letter-1
    expect(hitAt(gapX + 4, midY).map((t) => t.id)).toEqual(['letter-0']);
    expect(hitAt(gapX + 12, midY).map((t) => t.id)).toEqual(['letter-1']);
    expect(hitAt(l1.x + 5, l0.y + l0.h + 4).map((t) => t.id)).toEqual(['letter-1']); // between rows 1 and 2
    expect(hitAt(l1.x + 5, l4.y - 4).map((t) => t.id)).toEqual(['letter-5']);
    expect(hitAt(5, 5).map((t) => t.id)).toEqual(['letter-0']); // top-left margin corner
    expect(hitAt(1915, 1075).map((t) => t.id)).toEqual(['ctl-done']); // bottom-right margin corner
    expect(hitAt(500, g.textPanel.y - 8)).toEqual([]); // gap above the text panel
    expect(hitAt(500, g.textPanel.y + g.textPanel.h + 8)).toEqual([]); // gap below it
  });
});
