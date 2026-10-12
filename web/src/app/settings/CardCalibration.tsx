import { useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useViewportSize } from '../useViewportSize.ts';
import {
  cardHeightPx,
  cardWidthPx,
  cardWidthRange,
  pxPerCmFromCardWidth,
  screenDiagonalInches,
  snapCardWidth,
} from './cardCalibration.ts';

export interface CardCalibrationProps {
  pxPerCm: number;
  calibrated: boolean;
  /** A new size was set by the user (saved as calibrated by the caller). */
  onChange(pxPerCm: number): void;
  /** Back to the uncalibrated default. */
  onReset(): void;
}

/**
 * Credit-card display calibration: an ID-1 card outline whose width the user adjusts (drag the
 * right edge, the slider, or the ±1 px buttons) until it matches a real card held against the
 * screen. pxPerCm = outline width / 8.56 cm.
 */
export function CardCalibration({ pxPerCm, calibrated, onChange, onReset }: CardCalibrationProps) {
  const viewport = useViewportSize();
  const range = cardWidthRange(viewport.w);
  const width = snapCardWidth(cardWidthPx(pxPerCm), range);
  const setWidth = (w: number) => onChange(pxPerCmFromCardWidth(snapCardWidth(w, range)));

  const drag = useRef<{ startX: number; startW: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startW: width };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current) setWidth(drag.current.startW + (e.clientX - drag.current.startX));
  };
  const endDrag = () => {
    drag.current = null;
  };

  const diag = screenDiagonalInches(window.screen.width, window.screen.height, pxPerCm);
  return (
    <div className="fk-cardcal">
      <p>
        Hold a bank card or ID card flat against the screen with its left edge on the outline&apos;s left edge, then
        adjust the outline until its width matches the card exactly. Keep the browser zoom at 100% (<kbd>Ctrl</kbd>+
        <kbd>0</kbd>) and calibrate again after changing zoom or display scaling.
      </p>
      <div className="fk-cardcal__stage">
        <div className="fk-cardcal__card" style={{ width, height: cardHeightPx(width) }} data-calibrated={calibrated}>
          <span className="fk-cardcal__chip" aria-hidden="true" />
          <span className="fk-cardcal__label">ID-1 card · 85.60 mm</span>
          <div
            className="fk-cardcal__handle"
            aria-hidden="true"
            title="Drag to resize"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          />
        </div>
      </div>
      <div className="fk-cardcal__controls">
        <button type="button" className="fk-btn fk-btn--small" onClick={() => setWidth(width - 1)} aria-label="One pixel narrower">
          −1 px
        </button>
        <input
          type="range"
          min={range[0]}
          max={range[1]}
          step={0.5}
          value={width}
          onChange={(e) => setWidth(Number(e.target.value))}
          aria-label="Card outline width in pixels"
        />
        <button type="button" className="fk-btn fk-btn--small" onClick={() => setWidth(width + 1)} aria-label="One pixel wider">
          +1 px
        </button>
        <button type="button" className="fk-btn fk-btn--small" onClick={onReset} disabled={!calibrated}>
          Reset to default
        </button>
      </div>
      <p className="fk-cardcal__readout fk-tabular" role="status">
        <strong>{calibrated ? 'Calibrated' : 'Not calibrated (default)'}</strong> · outline {width.toFixed(1)} px ·{' '}
        {pxPerCm.toFixed(2)} px/cm · implies a {diag.toFixed(1)}″ screen ({window.screen.width}×{window.screen.height} CSS px)
      </p>
    </div>
  );
}
