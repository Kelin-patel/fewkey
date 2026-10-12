// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStore } from '../../study/logger.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The Data screen reads the app's local log store; use an in-memory one with one session.
const store = new MemoryStore();
vi.mock('../services.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services.ts')>()),
  localLogStore: store,
}));
const { DataScreen } = await import('./DataScreen.tsx');

const LOGS = [
  {
    path: 'P01/S1/20261005-120000-000000_trial_t000.json',
    participantId: 'P01',
    session: 1,
    kind: 'trial',
    name: 't000',
    bytes: 2048,
    modified: '2026-10-05T12:00:00',
  },
  {
    path: 'P01/S1/20261005-130000-000000_session_x.json',
    participantId: 'P01',
    session: 1,
    kind: 'session',
    name: null,
    bytes: 40960,
    modified: '2026-10-05T13:00:00',
  },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await store.putSession({ sessionId: 'P01-S1-1', participantId: 'P01', session: 1, startedWall: '2026-10-05T11:00:00Z' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderScreen() {
  await act(async () => root.render(<DataScreen />));
  await act(async () => new Promise((r) => setTimeout(r, 0)));
}

const tables = () => [...container.querySelectorAll('table')];

describe('DataScreen', () => {
  it('lists local sessions and the server logs, newest first', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(LOGS), { status: 200 })));
    await renderScreen();
    const [local, server] = tables();
    expect(local.textContent).toContain('P01-S1-1');
    expect(local.querySelector('button')?.textContent).toBe('Export JSON');
    const rows = [...server.querySelectorAll('tbody tr')].map((r) => r.textContent ?? '');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('session'); // 13:00 before 12:00
    expect(rows[1]).toContain('t000');
    expect(rows[0]).toContain('40 kB');
  });

  it('explains when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await renderScreen();
    expect(container.textContent).toContain('the log server is unreachable (Failed to fetch)');
  });

  it('rejects an unexpected response shape', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ files: [] }), { status: 200 })));
    await renderScreen();
    expect(container.textContent).toContain('unexpected shape');
  });
});
