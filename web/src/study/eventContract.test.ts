/**
 * Contract test for the §10 event schema across modules: the real Composer (keyboard/), the
 * dwell log fields (dwell/) and SessionLogger produce a trial log, and analyzeTrial must read it.
 * A renamed event or field in any producer makes these metrics wrong, so this fails first.
 */
import { describe, expect, it } from 'vitest';
import type { DwellEvent, TargetRole } from '../core/types.ts';
import { createDecoder } from '../decoder/createDecoder.ts';
import { ACD3, makeLexiconJSON } from '../decoder/fixtures.ts';
import { Lexicon } from '../decoder/lexicon.ts';
import { dwellLogFields } from '../dwell/DwellEngine.ts';
import { Composer } from '../keyboard/Composer.ts';
import { SessionLogger } from './logger.ts';
import { analyzeTrial } from './trialAnalysis.ts';

describe('event contract: Composer + dwell fields + SessionLogger → analyzeTrial', () => {
  it('computes the metrics of a trial logged by the real producers', async () => {
    let now = 0;
    const logger = new SessionLogger({
      sessionId: 's',
      participantId: 'p',
      session: 1,
      now: () => now,
    });
    // Fixture lexicon under ACD-3: the = [2,1,0]; good, gone = [0,1,1,0] (good ranks first).
    const composer = new Composer({
      decoder: createDecoder('ngram', ACD3, Lexicon.fromJSON(makeLexiconJSON())),
      logger,
    });
    const dwell = (ev: DwellEvent) => logger.log('dwell', dwellLogFields(ev));
    /** One dwell selection per second, logged before the action it triggers (as the runner does). */
    const select = (role: TargetRole, index?: number) => {
      now += 1000;
      const targetId = role === 'letter' ? `letter-${index}` : role;
      dwell({ type: 'select', targetId, role, index, t: now, repeat: false });
    };
    const type = async (code: number[]) => {
      for (const g of code) {
        select('letter', g);
        await composer.pressKey(g);
      }
    };

    logger.markTrialStart();
    logger.log('trial_start', { trial: { index: 0, phrase: 'the good', practice: false } });
    await type([2, 1, 0]);
    select('accept');
    await composer.accept(); // "the"
    dwell({ type: 'exit', targetId: 'next', role: 'next', t: now, progress: 0.6 }); // aborted dwell
    logger.logPointer({ x: 5, y: 5, t: now, valid: false });
    now += 250;
    logger.logPointer({ x: 5, y: 5, t: now, valid: true });
    await type([0, 1, 1, 0]);
    select('next');
    await composer.next(); // "gone" (rank 1)
    select('accept');
    await composer.accept(); // commits the wrong word
    select('delete');
    await composer.delete(); // un-commit: keys restored, "gone" re-selected
    select('next');
    await composer.next(); // back to "good"
    select('done');
    await composer.done(); // auto-accepts "good"

    const m = analyzeTrial(logger.trialEvents(), 'the good', ACD3);
    expect(m).toMatchObject({
      transcribed: 'the good',
      durationS: 12.25, // 13 selections, 1 s apart, plus the 250 ms of lost tracking
      chars: 8,
      selections: 13,
      letterSelections: 7,
      accepts: 3, // the, gone, and good (accepted by Done)
      nexts: 2,
      deletes: 1,
      noops: 0,
      keyErrors: 0,
      keyErrorRate: 0,
      abortedDwells: 1,
      wordsCommitted: 2,
      wordsCorrect: 2,
      top1Rate: 1,
      meanRankCorrect: 0,
      fallbacks: 0,
      trackingLostMs: 250,
      msdErrorRate: 0,
      wer: 0,
    });
    expect(m.wpm).toBeCloseTo(((8 - 1) / 12.25) * 12);
    expect(m.kspc).toBeCloseTo(13 / 8);
    expect(Number.isFinite(m.decodeLatencyP50)).toBe(true);
  });
});
