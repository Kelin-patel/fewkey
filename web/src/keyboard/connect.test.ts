import { describe, expect, it } from 'vitest';
import type { DwellEvent } from '../core/types.ts';
import { DwellEngine } from '../dwell/DwellEngine.ts';
import { applySelection, connectDwellToComposer } from './connect.ts';
import type { ComposerActions } from './connect.ts';
import { buildTargets, computeKeyboardGeometry } from './geometry.ts';

function recorder() {
  const calls: string[] = [];
  const actions: ComposerActions = {
    pressKey: (g: number) => {
      calls.push(`key:${g}`);
      return Promise.resolve();
    },
    next: () => (calls.push('next'), Promise.resolve()),
    accept: () => (calls.push('accept'), Promise.resolve()),
    delete: () => (calls.push('delete'), Promise.resolve()),
    done: () => (calls.push('done'), Promise.resolve('')),
  };
  return { calls, actions };
}

const select = (role: DwellEvent['role'], index?: number): DwellEvent => ({
  type: 'select',
  targetId: 'x',
  role,
  index,
  t: 0,
  repeat: false,
});

describe('applySelection', () => {
  it('maps each role to its composer action', () => {
    const { calls, actions } = recorder();
    for (const ev of [select('letter', 3), select('next'), select('accept'), select('delete'), select('done')]) {
      expect(applySelection(actions, ev)).toBeInstanceOf(Promise);
    }
    expect(calls).toEqual(['key:3', 'next', 'accept', 'delete', 'done']);
  });

  it('ignores enter/exit, ui targets and letters without an index', () => {
    const { calls, actions } = recorder();
    expect(applySelection(actions, { type: 'enter', targetId: 'x', role: 'letter', index: 0, t: 0 })).toBeNull();
    expect(applySelection(actions, { type: 'exit', targetId: 'x', role: 'next', t: 0, progress: 0.4 })).toBeNull();
    expect(applySelection(actions, select('ui'))).toBeNull();
    expect(applySelection(actions, select('letter'))).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe('connectDwellToComposer', () => {
  it('logs every dwell event and dispatches selections from a real engine', () => {
    const engine = new DwellEngine({ lockOnMs: 0, dwellMs: 100, resumeTtlMs: 600, hysteresisPx: 0, refractoryMs: 0 });
    const g = computeKeyboardGeometry({ w: 1000, h: 800 }, 3);
    engine.setTargets(buildTargets(g));
    const { calls, actions } = recorder();
    const logged: Record<string, unknown>[] = [];
    const off = connectDwellToComposer(engine, actions, { logger: { log: (type, data) => logged.push({ type, ...data }) } });

    const c = g.letters[1];
    for (let t = 0; t <= 100; t += 10) {
      engine.feed({ x: c.x + c.w / 2, y: c.y + c.h / 2, t, valid: true });
      engine.tick(t);
    }
    expect(calls).toEqual(['key:1']);
    expect(logged).toEqual([
      { type: 'dwell', ev: 'enter', id: 'letter-1', role: 'letter', index: 1 },
      { type: 'dwell', ev: 'select', id: 'letter-1', role: 'letter', index: 1, repeat: false },
    ]);

    off();
    for (let t = 110; t <= 400; t += 10) {
      engine.feed({ x: c.x + c.w / 2, y: c.y + c.h / 2, t, valid: true });
      engine.tick(t);
    }
    expect(calls).toEqual(['key:1']);
  });

  it('neither logs nor applies events of role ui targets (not keyboard dwells, ARCHITECTURE §10)', () => {
    let emit: (ev: DwellEvent) => void = () => undefined;
    const source = { onEvent: (cb: (ev: DwellEvent) => void) => ((emit = cb), () => undefined) };
    const { calls, actions } = recorder();
    const logged: string[] = [];
    connectDwellToComposer(source, actions, { logger: { log: (type) => logged.push(type) } });
    emit({ type: 'enter', targetId: 'start', role: 'ui', t: 0 });
    emit({ ...select('ui'), targetId: 'start' });
    emit({ type: 'exit', targetId: 'start', role: 'ui', t: 0, progress: 0 });
    expect(logged).toEqual([]);
    expect(calls).toEqual([]);
    emit(select('accept'));
    expect(logged).toEqual(['dwell']);
    expect(calls).toEqual(['accept']);
  });

  it('contains synchronous and asynchronous composer failures', async () => {
    const errors: unknown[] = [];
    const orig = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      let emit: (ev: DwellEvent) => void = () => undefined;
      const source = { onEvent: (cb: (ev: DwellEvent) => void) => ((emit = cb), () => undefined) };
      const { actions } = recorder();
      actions.pressKey = () => {
        throw new RangeError('bad group');
      };
      actions.next = () => Promise.reject(new Error('later'));
      connectDwellToComposer(source, actions);
      expect(() => emit(select('letter', 9))).not.toThrow();
      emit(select('next'));
      await new Promise((r) => setTimeout(r, 0));
      expect(errors).toHaveLength(2);
    } finally {
      console.error = orig;
    }
  });
});
