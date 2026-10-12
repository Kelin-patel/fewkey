/**
 * Writes tests/golden/ts_golden.json: outputs of the web app's TypeScript modules that the Python
 * twins in fewkey_analysis must reproduce exactly (tests/test_design.py, tests/test_metrics.py).
 *
 *   uv run python tests/golden/make_cases.py          # (re)writes trial_cases.json
 *   cd ../web && npx tsx ../analysis/tests/golden/ts_golden.ts
 *
 * Contents: the deterministic RNG (rng.ts), blind labels and the full session plans of
 * participants 1–12 (protocol.ts, with the real eligible phrases), the keyboard geometry at
 * 1920×1080 (geometry.ts), and `analyzeTrial` on every case of trial_cases.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { KeyCount, LogEvent } from '../../../web/src/core/types.ts';
import { DEFAULT_DISPLAY } from '../../../web/src/core/units.ts';
import { computeKeyboardGeometry } from '../../../web/src/keyboard/geometry.ts';
import { decoderLabels, flattenTrials, generateSessionPlan } from '../../../web/src/study/protocol.ts';
import { deriveSeed, mulberry32, seededShuffle } from '../../../web/src/study/rng.ts';
import { analyzeTrial } from '../../../web/src/study/trialAnalysis.ts';

const here = dirname(fileURLToPath(import.meta.url));
const phrasesPath = join(here, '../../../web/public/data/phrases.json');
const eligible = (JSON.parse(readFileSync(phrasesPath, 'utf8')) as { eligible: string[] }).eligible;

interface TrialCase {
  name: string;
  phrase: string;
  groups: string[];
  events: LogEvent[];
}
const cases = JSON.parse(readFileSync(join(here, 'trial_cases.json'), 'utf8')) as TrialCase[];

const rngSeeds = [0, 1, 7, 123456789, 4294967295];
const participants = Array.from({ length: 12 }, (_, i) => i + 1);

const golden = {
  rng: {
    mulberry32: rngSeeds.map((seed) => {
      const rand = mulberry32(seed);
      return { seed, values: Array.from({ length: 5 }, () => rand()) };
    }),
    deriveSeed: participants.map((p) => ({ seed: p, salt: 'decoder-labels', value: deriveSeed(p, 'decoder-labels') })),
    seededShuffle: [1, 2, 3].map((seed) => ({ seed, values: seededShuffle([...Array(10).keys()], seed) })),
  },
  decoderLabels: participants.map((p) => ({ participant: p, labels: Object.fromEntries(decoderLabels(p)) })),
  plans: participants.flatMap((p) =>
    [1, 2].map((session) => {
      const plan = generateSessionPlan(`P${p}`, p, session, eligible);
      return {
        participant: p,
        session,
        tlx: plan.blocks.map((b) => b.conditions.map((c) => c.tlx)),
        trials: flattenTrials(plan).map((t) => [
          t.blockIndex,
          t.conditionIndex,
          t.condition.channel,
          t.condition.keys,
          t.condition.decoder,
          t.condition.layoutId,
          t.decoderLabel,
          t.trial.index,
          t.trial.phrase,
          t.trial.practice,
        ]),
      };
    }),
  ),
  geometry: ([3, 5, 8] as KeyCount[]).map((k) => {
    const g = computeKeyboardGeometry({ w: 1920, h: 1080 }, k, {}, DEFAULT_DISPLAY);
    return {
      keys: k,
      letters: g.letters,
      letterHits: g.letterHits,
      controls: g.controls,
      controlHits: g.controlHits,
      textPanel: g.textPanel,
      summary: g.summary,
    };
  }),
  trials: cases.map((c) => ({
    name: c.name,
    metrics: analyzeTrial(c.events, c.phrase, { id: 'case', name: 'case', groups: c.groups }),
  })),
};

writeFileSync(join(here, 'ts_golden.json'), JSON.stringify(golden));
console.log(`wrote ts_golden.json (${cases.length} trial cases)`);
