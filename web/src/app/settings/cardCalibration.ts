/**
 * On-screen size calibration with an ID-1 card (bank card, ID card; ISO/IEC 7810: 85.60 × 53.98 mm).
 * The experimenter scales an outline until it matches a real card held against the screen; the
 * outline's CSS width then gives CSS px per cm. DOM-free.
 */
import { SETTINGS_LIMITS } from '../../core/settings.ts';
import { ID1_CARD_WIDTH_CM } from '../../core/units.ts';

export const ID1_CARD_HEIGHT_CM = 5.398;

/** Margin kept between the outline and the window edges, px. */
const VIEWPORT_MARGIN_PX = 64;

export function cardWidthPx(pxPerCm: number): number {
  return pxPerCm * ID1_CARD_WIDTH_CM;
}

export function pxPerCmFromCardWidth(widthPx: number): number {
  return widthPx / ID1_CARD_WIDTH_CM;
}

export function cardHeightPx(widthPx: number): number {
  return (widthPx * ID1_CARD_HEIGHT_CM) / ID1_CARD_WIDTH_CM;
}

/** Diagonal in inches of a screen of `wPx × hPx` CSS px at `pxPerCm` (a sanity check for the user). */
export function screenDiagonalInches(wPx: number, hPx: number, pxPerCm: number): number {
  return Math.hypot(wPx, hPx) / pxPerCm / 2.54;
}

/** Card widths the control offers: those allowed by the pxPerCm limits that fit in the window. */
export function cardWidthRange(viewportW: number): [number, number] {
  const lo = Math.ceil(cardWidthPx(SETTINGS_LIMITS.pxPerCm[0]));
  const hi = Math.floor(Math.min(cardWidthPx(SETTINGS_LIMITS.pxPerCm[1]), viewportW - VIEWPORT_MARGIN_PX));
  return [lo, Math.max(lo, hi)];
}

/** Clamp a requested width into `range` and round it to 0.5 px (finer than anyone can match by eye). */
export function snapCardWidth(widthPx: number, range: readonly [number, number]): number {
  return Math.min(range[1], Math.max(range[0], Math.round(widthPx * 2) / 2));
}
