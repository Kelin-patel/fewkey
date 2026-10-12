/**
 * Glue between the dwell engine and the composer: log the dwell events of keyboard targets (§10
 * `dwell`) and turn their selections into composer actions. DOM-free.
 */

import type { DwellEvent, EventLogger } from '../core/types.ts';
import { dwellLogFields } from '../dwell/DwellEngine.ts';
import type { Composer } from './Composer.ts';

export type ComposerActions = Pick<Composer, 'pressKey' | 'next' | 'accept' | 'delete' | 'done'>;

export interface DwellEventSource {
  onEvent(cb: (ev: DwellEvent) => void): () => void;
}

/**
 * Apply one dwell event to the composer. Returns the action's promise for a `select` on a keyboard
 * target, and null for enter/exit events and for targets the keyboard does not own (role 'ui').
 */
export function applySelection(composer: ComposerActions, ev: DwellEvent): Promise<unknown> | null {
  if (ev.type !== 'select') return null;
  switch (ev.role) {
    case 'letter':
      return ev.index === undefined ? null : composer.pressKey(ev.index);
    case 'next':
      return composer.next();
    case 'accept':
      return composer.accept();
    case 'delete':
      return composer.delete();
    case 'done':
      return composer.done();
    case 'ui':
      return null;
  }
}

export interface ConnectOptions {
  /** Receives one `dwell` event per engine event on a keyboard target. */
  logger?: EventLogger;
}

/**
 * Subscribe `composer` to `engine`'s selections and log every dwell event of the keyboard's targets.
 * Returns the unsubscribe function. Composer failures are reported on the console and never reach
 * the engine.
 *
 * Events of role 'ui' targets are neither logged nor applied: `dwell` events are keyboard events
 * (ARCHITECTURE §10: the pre-trial Start target is not logged as `dwell`, and trial analysis counts
 * every logged `dwell` select as a keyboard selection), so an owner that shares the engine with its
 * own UI targets logs those itself.
 */
export function connectDwellToComposer(
  engine: DwellEventSource,
  composer: ComposerActions,
  opts: ConnectOptions = {},
): () => void {
  return engine.onEvent((ev) => {
    if (ev.role === 'ui') return;
    opts.logger?.log('dwell', dwellLogFields(ev));
    try {
      applySelection(composer, ev)?.catch((err: unknown) => console.error('[keyboard] action failed', err));
    } catch (err) {
      console.error('[keyboard] action failed', err);
    }
  });
}
