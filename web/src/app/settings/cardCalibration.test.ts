import { describe, expect, it } from 'vitest';
import { DEFAULT_DISPLAY, ID1_CARD_WIDTH_CM } from '../../core/units.ts';
import {
  cardHeightPx,
  cardWidthPx,
  cardWidthRange,
  pxPerCmFromCardWidth,
  screenDiagonalInches,
  snapCardWidth,
} from './cardCalibration.ts';

describe('card calibration', () => {
  it('converts between card width and px per cm', () => {
    expect(pxPerCmFromCardWidth(ID1_CARD_WIDTH_CM * 40)).toBeCloseTo(40);
    expect(cardWidthPx(pxPerCmFromCardWidth(321.5))).toBeCloseTo(321.5);
  });

  it('keeps the ID-1 aspect ratio', () => {
    expect(cardHeightPx(856)).toBeCloseTo(539.8);
  });

  it('recovers the 15.6-inch default display', () => {
    expect(screenDiagonalInches(1920, 1080, DEFAULT_DISPLAY.pxPerCm)).toBeCloseTo(15.6, 1);
  });

  it('offers widths within the settings limits that fit the window', () => {
    const [lo, hi] = cardWidthRange(1280);
    expect(lo).toBe(86); // 10 px/cm
    expect(hi).toBe(1216);
    expect(cardWidthRange(4000)[1]).toBe(1712); // 200 px/cm
    expect(cardWidthRange(50)).toEqual([86, 86]);
  });

  it('snaps to half pixels within the range', () => {
    expect(snapCardWidth(400.3, [86, 1000])).toBe(400.5);
    expect(snapCardWidth(5, [86, 1000])).toBe(86);
    expect(snapCardWidth(5000, [86, 1000])).toBe(1000);
  });
});
