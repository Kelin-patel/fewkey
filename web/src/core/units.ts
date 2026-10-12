import type { DisplayGeometry } from './types.ts';

/** Visual angle (degrees) subtended by `px` CSS pixels at the given display geometry. */
export function pxToDeg(px: number, g: DisplayGeometry): number {
  const cm = px / g.pxPerCm;
  return (2 * Math.atan(cm / (2 * g.viewingDistanceCm)) * 180) / Math.PI;
}

/** CSS pixels subtending `deg` degrees of visual angle at the given display geometry. */
export function degToPx(deg: number, g: DisplayGeometry): number {
  const cm = 2 * g.viewingDistanceCm * Math.tan((deg * Math.PI) / 360);
  return cm * g.pxPerCm;
}

/** Width of an ISO/IEC 7810 ID-1 card (credit card), used for on-screen size calibration. */
export const ID1_CARD_WIDTH_CM = 8.56;

/**
 * Fallback geometry when the experimenter has not calibrated the display: assumes a
 * 15.6" 1920x1080 panel at 100% scaling (≈55.6 px/cm) viewed from 60 cm.
 */
export const DEFAULT_DISPLAY: DisplayGeometry = { pxPerCm: 55.6, viewingDistanceCm: 60 };
