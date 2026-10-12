/**
 * Screen geometry of the keyboard (ARCHITECTURE §4). A pure, DOM-free function of the viewport:
 * the renderer and the dwell hit-tester both take their rects from it, so the DOM is never measured.
 *
 *   ┌───────────────────────────────┐  margin
 *   │ LETTER AREA  1×3 | 1×5 | 4×2  │  letterFrac of the usable height
 *   ├───────────────────────────────┤  gap
 *   │ TEXT PANEL (not dwellable)    │  textFrac
 *   ├───────────────────────────────┤  gap
 *   │ [⌫ Delete][␣ Accept][⟳ Next][✓ Done] │  controlFrac, 1×4
 *   └───────────────────────────────┘  margin
 *
 * Letters sit at the top by default: they are ≈80% of selections and webcam gaze is least accurate
 * near the bottom edge of the screen (Feit et al. CHI 2017; keyboard-design.md §2.1). K=8 uses a 4×2
 * grid rather than 8×1 so its smaller side stays ≈5° instead of ≈3.8° (keyboard-design.md §3).
 *
 * Visual rects vs hit rects. Gaps are visual only (ARCHITECTURE §4; keyboard-design.md §2.2, after
 * Feit et al.: "do not create dead zones"). The key rects (`letters`, `controls`) are what is drawn;
 * the hit rects (`letterHits`, `controlHits`) are what `buildTargets` gives the dwell engine. Within
 * a band, neighbouring keys split the gap between them at its midpoint, and keys on the band's outer
 * side extend over the margin to the region edge, so the hit rects tile their band. The text panel
 * and the gaps around it stay non-reactive: they are the place to rest the pointer (§2.5), and they
 * keep the active key's hysteresis band (§6) from reaching far into the panel.
 */

import type { DisplayGeometry, DwellTargetSpec, KeyCount, Rect } from '../core/types.ts';
import { pxToDeg } from '../core/units.ts';

export type ControlsPosition = 'top' | 'bottom';

export interface KeyboardGeometryOptions {
  /** Outer margin on every side, px. */
  marginPx: number;
  /** Gap between bands and between keys, px. */
  gapPx: number;
  /** Relative heights of the three bands (normalised by their sum). */
  letterFrac: number;
  textFrac: number;
  controlFrac: number;
  /** Where the control row goes; the letters take the opposite edge. Keep constant within a study. */
  controlsPosition: ControlsPosition;
}

export const DEFAULT_GEOMETRY_OPTIONS: Readonly<KeyboardGeometryOptions> = Object.freeze({
  marginPx: 16,
  gapPx: 16,
  letterFrac: 0.52,
  textFrac: 0.17,
  controlFrac: 0.31,
  controlsPosition: 'bottom',
});

/** Letter grid per key count: columns × rows, filled row-major in layout order. */
export const LETTER_GRID: Readonly<Record<KeyCount, { cols: number; rows: number }>> = Object.freeze({
  3: { cols: 3, rows: 1 },
  5: { cols: 5, rows: 1 },
  8: { cols: 4, rows: 2 },
});

/** Controls, left to right. Done is far from Accept and needs a 2× dwell (keyboard-design.md §3). */
export const CONTROL_NAMES = ['delete', 'accept', 'next', 'done'] as const;
export type ControlName = (typeof CONTROL_NAMES)[number];

/** The area to lay out: a viewport size, optionally offset (e.g. below a toolbar). */
export interface ViewportRegion {
  w: number;
  h: number;
  x?: number;
  y?: number;
}

export interface GeometrySummary {
  letterW: number;
  letterH: number;
  controlW: number;
  controlH: number;
  minLetterSidePx: number;
  /** Visual angle of the smaller letter-key side; null without a DisplayGeometry. */
  minLetterSideDeg: number | null;
  /** Smaller control side (validation accepts an error below 1/3 of it, ARCHITECTURE §5). */
  minControlSidePx: number;
  minControlSideDeg: number | null;
}

export interface KeyboardGeometry {
  /** The laid-out region in viewport px. */
  viewport: Rect;
  keyCount: KeyCount;
  grid: { cols: number; rows: number };
  /** Letter key rects in group order (row-major), as drawn. */
  letters: Rect[];
  /** Control rects, as drawn. */
  controls: Record<ControlName, Rect>;
  /** Dwell hit rects of the letter keys: each contains its key rect; together they tile the letter band. */
  letterHits: Rect[];
  /** Dwell hit rects of the controls: each contains its control rect; together they tile the control band. */
  controlHits: Record<ControlName, Rect>;
  textPanel: Rect;
  letterArea: Rect;
  controlArea: Rect;
  options: KeyboardGeometryOptions;
  summary: GeometrySummary;
}

/** Split `area` into a cols × rows grid separated by `gap`, row-major. */
function gridCells(area: Rect, cols: number, rows: number, gap: number): Rect[] {
  const w = Math.max(0, (area.w - (cols - 1) * gap) / cols);
  const h = Math.max(0, (area.h - (rows - 1) * gap) / rows);
  const cells: Rect[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) cells.push({ x: area.x + c * (w + gap), y: area.y + r * (h + gap), w, h });
  }
  return cells;
}

/** Vertical extent of a band's hit area. */
interface Span {
  top: number;
  bottom: number;
}

/**
 * Hit rects for the row-major `cells` of a cols × rows grid with gaps `gap`: inner edges move to the
 * middle of the gap, outer edges to `left`/`right` horizontally and to `span` vertically.
 */
function hitCells(
  cells: readonly Rect[],
  cols: number,
  rows: number,
  gap: number,
  left: number,
  right: number,
  span: Span,
): Rect[] {
  return cells.map((c, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x0 = col === 0 ? left : c.x - gap / 2;
    const x1 = col === cols - 1 ? right : c.x + c.w + gap / 2;
    const y0 = row === 0 ? span.top : c.y - gap / 2;
    const y1 = row === rows - 1 ? span.bottom : c.y + c.h + gap / 2;
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  });
}

function validate(o: KeyboardGeometryOptions): void {
  for (const key of ['marginPx', 'gapPx', 'letterFrac', 'textFrac', 'controlFrac'] as const) {
    if (!(o[key] >= 0)) throw new RangeError(`${key} must be >= 0 (got ${o[key]})`);
  }
  if (!(o.letterFrac > 0 && o.controlFrac > 0)) throw new RangeError('letterFrac and controlFrac must be > 0');
  if (o.controlsPosition !== 'top' && o.controlsPosition !== 'bottom') {
    throw new RangeError(`controlsPosition must be 'top' or 'bottom' (got ${String(o.controlsPosition)})`);
  }
}

/**
 * Lay out the keyboard in `viewport` for K letter keys. Supplying `display` adds visual angles to
 * the summary. Sizes are floored at 0 for degenerate viewports.
 */
export function computeKeyboardGeometry(
  viewport: ViewportRegion,
  k: KeyCount,
  opts: Partial<KeyboardGeometryOptions> = {},
  display?: DisplayGeometry | null,
): KeyboardGeometry {
  const options: KeyboardGeometryOptions = { ...DEFAULT_GEOMETRY_OPTIONS, ...opts };
  validate(options);
  const grid = LETTER_GRID[k];
  if (!grid) throw new RangeError(`unsupported key count ${String(k)}`);
  const { marginPx: m, gapPx: g } = options;

  const region: Rect = { x: viewport.x ?? 0, y: viewport.y ?? 0, w: viewport.w, h: viewport.h };
  const innerW = Math.max(0, region.w - 2 * m);
  const innerH = Math.max(0, region.h - 2 * m - 2 * g);
  const fracSum = options.letterFrac + options.textFrac + options.controlFrac;
  const heights = {
    letters: (innerH * options.letterFrac) / fracSum,
    text: (innerH * options.textFrac) / fracSum,
    controls: (innerH * options.controlFrac) / fracSum,
  };

  const order = options.controlsPosition === 'bottom'
    ? (['letters', 'text', 'controls'] as const)
    : (['controls', 'text', 'letters'] as const);
  const bands = {} as Record<'letters' | 'text' | 'controls', Rect>;
  let y = region.y + m;
  for (const band of order) {
    bands[band] = { x: region.x + m, y, w: innerW, h: heights[band] };
    y += heights[band] + g;
  }

  const letters = gridCells(bands.letters, grid.cols, grid.rows, g);
  const controlCells = gridCells(bands.controls, CONTROL_NAMES.length, 1, g);
  const byName = (rects: readonly Rect[]) =>
    Object.fromEntries(CONTROL_NAMES.map((name, i) => [name, rects[i]])) as Record<ControlName, Rect>;
  const controls = byName(controlCells);

  // Hit areas: the band, widened over the margins to the region's left/right edges and, on the side
  // away from the text panel, to its top/bottom edge.
  const [left, right] = [region.x, region.x + region.w];
  const outerSpan = (band: Rect, atTop: boolean): Span =>
    atTop ? { top: region.y, bottom: band.y + band.h } : { top: band.y, bottom: region.y + region.h };
  const controlsOnTop = options.controlsPosition === 'top';
  const letterSpan = outerSpan(bands.letters, !controlsOnTop);
  const controlSpan = outerSpan(bands.controls, controlsOnTop);
  const letterHits = hitCells(letters, grid.cols, grid.rows, g, left, right, letterSpan);
  const controlHits = byName(hitCells(controlCells, CONTROL_NAMES.length, 1, g, left, right, controlSpan));

  const letterW = letters[0].w;
  const letterH = letters[0].h;
  const controlW = controlCells[0].w;
  const controlH = controlCells[0].h;
  const minLetterSidePx = Math.min(letterW, letterH);
  const minControlSidePx = Math.min(controlW, controlH);
  const deg = (px: number) => (display ? pxToDeg(px, display) : null);

  return {
    viewport: region,
    keyCount: k,
    grid: { ...grid },
    letters,
    controls,
    letterHits,
    controlHits,
    textPanel: bands.text,
    letterArea: bands.letters,
    controlArea: bands.controls,
    options,
    summary: {
      letterW,
      letterH,
      controlW,
      controlH,
      minLetterSidePx,
      minLetterSideDeg: deg(minLetterSidePx),
      minControlSidePx,
      minControlSideDeg: deg(minControlSidePx),
    },
  };
}

/** Dwell target id of letter key `index` ('letter-0', 'letter-1', …). */
export function letterTargetId(index: number): string {
  return `letter-${index}`;
}

/** Dwell target id of a control ('ctl-delete', 'ctl-accept', 'ctl-next', 'ctl-done'). */
export function controlTargetId(name: ControlName): string {
  return `ctl-${name}`;
}

/**
 * Dwell targets for a geometry: letter keys (role 'letter', index = group) and the four controls
 * (role = control name), with the hit rects (`letterHits` / `controlHits`) so the visual gaps are
 * not dead zones. Done needs a 2× dwell and never repeats on stay (ARCHITECTURE §6).
 * Every target is enabled: controls that would do nothing stay dwellable and the composer logs the
 * no-op (ARCHITECTURE §7).
 */
export function buildTargets(geometry: KeyboardGeometry): DwellTargetSpec[] {
  const letters: DwellTargetSpec[] = geometry.letterHits.map((rect, index) => ({
    id: letterTargetId(index),
    role: 'letter',
    index,
    rect: { ...rect },
    enabled: true,
  }));
  const controls: DwellTargetSpec[] = CONTROL_NAMES.map((name) => ({
    id: controlTargetId(name),
    role: name,
    rect: { ...geometry.controlHits[name] },
    enabled: true,
    ...(name === 'done' ? { dwellScale: 2, allowRepeat: false } : {}),
  }));
  return [...letters, ...controls];
}

/** The `geometry` object of the `condition_start` log event (ARCHITECTURE §10). */
export function geometryLogSummary(geometry: KeyboardGeometry): {
  letterW: number;
  letterH: number;
  controlW: number;
  controlH: number;
  minLetterSidePx: number;
  minLetterSideDeg: number | null;
} {
  const { letterW, letterH, controlW, controlH, minLetterSidePx, minLetterSideDeg } = geometry.summary;
  return { letterW, letterH, controlW, controlH, minLetterSidePx, minLetterSideDeg };
}
