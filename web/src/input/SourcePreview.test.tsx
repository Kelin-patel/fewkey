// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PointerSample, SourceStatus } from '../core/types.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => {
  const hub = {
    refs: 0,
    state: 'idle' as string,
    stateDetail: undefined as string | undefined,
    stream: null as unknown,
    cbs: new Set<(s: string, d?: string) => void>(),
    acquire: async () => {
      hub.refs++;
      return {};
    },
    release: () => {
      hub.refs--;
    },
    onState(cb: (s: string, d?: string) => void) {
      hub.cbs.add(cb);
      return () => hub.cbs.delete(cb);
    },
    emit(s: string, d?: string) {
      hub.state = s;
      hub.stateDetail = d;
      for (const cb of hub.cbs) cb(s, d);
    },
  };
  return { hub };
});
vi.mock('./camera.ts', () => ({ cameraHub: h.hub }));

const { SourcePreview } = await import('./SourcePreview.tsx');

function fakeSource(kind: 'mouse' | 'head' | 'gaze', withPose = false) {
  const samples = new Set<(s: PointerSample) => void>();
  const statuses = new Set<(s: SourceStatus, d?: string) => void>();
  const src = {
    kind,
    status: () => 'starting' as SourceStatus,
    start: async () => {},
    stop() {},
    subscribe(cb: (s: PointerSample) => void) {
      samples.add(cb);
      return () => samples.delete(cb);
    },
    onStatus(cb: (s: SourceStatus, d?: string) => void) {
      statuses.add(cb);
      return () => statuses.delete(cb);
    },
    latest: () => null,
    applyOffset() {},
    info: () => ({}),
    ...(withPose
      ? { getPose: () => ({ yawDeg: 3.24, pitchUpDeg: -8.06, rollDeg: 0, filteredYawDeg: 0, filteredPitchDeg: 0, distanceCm: 61.2, t: 0 }) }
      : {}),
  };
  return {
    src,
    sample: (s: Partial<PointerSample>) => samples.forEach((cb) => cb({ x: 0, y: 0, t: 0, valid: true, ...s })),
    status: (s: SourceStatus, d?: string) => statuses.forEach((cb) => cb(s, d)),
  };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.hub.refs = 0;
  h.hub.cbs.clear();
  h.hub.state = 'idle';
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  container.remove();
});

describe('SourcePreview', () => {
  it('leases the camera, mirrors with CSS, shows camera errors, and releases on unmount', async () => {
    await act(async () => root.render(<SourcePreview />));
    expect(h.hub.refs).toBe(1);
    expect(container.querySelector('video')!.className).toBe('fk-cal-mirror');
    act(() => h.hub.emit('error', 'Camera permission was denied.'));
    expect(container.querySelector('.fk-cal-badge')!.textContent).toBe('Camera error');
    expect(container.querySelector('.fk-cal-preview-error')!.textContent).toBe('Camera permission was denied.');
    act(() => root.unmount());
    expect(h.hub.refs).toBe(0);
  });

  it('follows the source status and shows live head pose without re-rendering', async () => {
    const f = fakeSource('head', true);
    await act(async () => root.render(<SourcePreview source={f.src} />));
    const badge = container.querySelector('.fk-cal-badge')!;
    expect(badge.textContent).toBe('Starting…');
    act(() => f.status('lost', 'Face not detected'));
    expect(badge.textContent).toBe('Face lost');
    expect(badge.getAttribute('data-status')).toBe('lost');

    f.sample({ valid: false, t: 1 });
    expect(container.querySelector<HTMLElement>('.fk-cal-track')!.dataset.valid).toBe('0');
    expect(container.querySelector('.fk-cal-preview-live')!.textContent).toBe('yaw +3.2° · pitch −8.1° · 61 cm');
    act(() => root.unmount());
    expect(h.hub.refs).toBe(0);
  });

  it('does not open the camera for the mouse', async () => {
    const f = fakeSource('mouse');
    await act(async () => root.render(<SourcePreview source={f.src} />));
    expect(h.hub.refs).toBe(0);
    expect(container.querySelector('video')).toBeNull();
    expect(container.textContent).toContain('no camera needed');
    act(() => root.unmount());
  });
});
