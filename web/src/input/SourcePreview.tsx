/**
 * Small camera preview with a status badge, for setup and camera-check screens.
 *
 *  - Takes its own CameraHub lease, so it can show the camera before any source starts. It
 *    attaches the shared stream to its own <video>, mirrored with CSS only. Trackers always
 *    receive unmirrored frames.
 *  - With a `source`, the badge shows the source status. A dot shows whether the latest sample
 *    is valid, and a live line shows head pose (head) or the pointer position (gaze). These
 *    update through refs, not React state, so 30 Hz samples cause no re-renders.
 *  - A mouse source has no camera; only its status is shown.
 */
import { useEffect, useRef, useState } from 'react';
import type { PointerSource, SourceStatus } from '../core/types.ts';
import { cameraHub, type CameraState } from './camera.ts';
import './calibration/calibration.css';
import type { HeadPoseSnapshot } from './headPointer.ts';

export interface SourcePreviewProps {
  source?: PointerSource | null;
  /** Width in CSS px (height follows the camera aspect). Default 240. */
  width?: number;
  /** Mirror the image like a mirror (display only). Default true. */
  mirrored?: boolean;
  className?: string;
}

const SOURCE_LABEL: Record<SourceStatus, string> = {
  idle: 'Stopped',
  starting: 'Starting…',
  'needs-calibration': 'Needs calibration',
  ready: 'Ready',
  lost: 'Face lost',
  error: 'Error',
};

const CAMERA_LABEL: Record<CameraState, string> = {
  idle: 'Camera off',
  starting: 'Opening camera…',
  running: 'Camera on',
  error: 'Camera error',
};

function poseOf(s: PointerSource): HeadPoseSnapshot | null | undefined {
  const g = (s as { getPose?: () => HeadPoseSnapshot | null }).getPose;
  return typeof g === 'function' ? g.call(s) : undefined;
}

const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`;

export function SourcePreview({ source = null, width = 240, mirrored = true, className }: SourcePreviewProps) {
  const usesCamera = source === null || source.kind !== 'mouse';
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLSpanElement>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useState<{ state: CameraState; detail?: string }>({
    state: cameraHub.state,
    detail: cameraHub.stateDetail,
  });
  // Status updates from the current source; until the first one, read source.status() directly.
  const [statusUpdate, setStatusUpdate] = useState<{
    source: PointerSource;
    status: SourceStatus;
    detail?: string;
  } | null>(null);
  const status: { status: SourceStatus; detail?: string } | null = source
    ? statusUpdate?.source === source
      ? statusUpdate
      : { status: source.status() }
    : null;

  useEffect(() => {
    if (!usesCamera) return;
    const attach = () => {
      const v = videoRef.current;
      if (v && cameraHub.stream && v.srcObject !== cameraHub.stream) {
        v.srcObject = cameraHub.stream;
        v.play().catch(() => {
          // Muted autoplay is allowed; a failure here only affects the preview, not tracking.
        });
      }
    };
    const unsubscribe = cameraHub.onState((state, detail) => {
      setCamera({ state, detail });
      if (state === 'running') attach();
    });
    cameraHub.acquire().then(attach, () => {
      // The readable reason arrives through onState('error', detail).
    });
    const video = videoRef.current;
    return () => {
      unsubscribe();
      if (video) video.srcObject = null;
      cameraHub.release();
    };
  }, [usesCamera]);

  useEffect(() => {
    if (!source) return;
    const offStatus = source.onStatus((s, detail) => setStatusUpdate({ source, status: s, detail }));
    let lastText = 0;
    const offSample = source.subscribe((s) => {
      if (trackRef.current) trackRef.current.dataset.valid = s.valid ? '1' : '0';
      const now = performance.now();
      if (!liveRef.current || now - lastText < 100) return;
      lastText = now;
      const pose = poseOf(source);
      liveRef.current.textContent = pose
        ? `yaw ${signed(pose.yawDeg)}° · pitch ${signed(pose.pitchUpDeg)}° · ${pose.distanceCm.toFixed(0)} cm`
        : `${Math.round(s.x)}, ${Math.round(s.y)} px`;
    });
    return () => {
      offStatus();
      offSample();
    };
  }, [source]);

  const badgeKey = status ? status.status : camera.state;
  const badgeText = status ? SOURCE_LABEL[status.status] : CAMERA_LABEL[camera.state];
  const error =
    status?.status === 'error' ? status.detail : camera.state === 'error' && usesCamera ? camera.detail : undefined;

  return (
    <div className={['fk-cal-preview', className].filter(Boolean).join(' ')} style={{ width }}>
      {usesCamera ? (
        <video ref={videoRef} muted playsInline autoPlay className={mirrored ? 'fk-cal-mirror' : undefined} />
      ) : (
        <div className="fk-cal-preview-empty">Mouse: no camera needed</div>
      )}
      <span className="fk-cal-badge" data-status={badgeKey}>
        {badgeText}
      </span>
      {source && <span ref={trackRef} className="fk-cal-track" title="Latest sample valid" />}
      {source && <div ref={liveRef} className="fk-cal-preview-live" />}
      {error && <div className="fk-cal-preview-error">{error}</div>}
    </div>
  );
}
