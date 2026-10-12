import { describe, expect, it } from 'vitest';
import { Sounds } from './sounds.ts';

interface Tone {
  freq: number;
  type: string;
  start: number;
  stop: number;
}

/** Minimal stand-in for the parts of AudioContext that Sounds uses. */
function fakeContext(state: AudioContextState = 'running') {
  const tones: Tone[] = [];
  /** First exponential-ramp target of each gain node = the envelope peak. */
  const peaks: number[] = [];
  let resumed = 0;
  const ctx = {
    state,
    currentTime: 10,
    destination: {},
    resume: () => {
      resumed += 1;
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
    createGain() {
      let first = true;
      return {
        gain: {
          setValueAtTime: () => undefined,
          exponentialRampToValueAtTime: (v: number) => {
            if (first) peaks.push(v);
            first = false;
          },
        },
        connect: () => undefined,
      };
    },
    createOscillator() {
      const tone: Tone = { freq: 0, type: '', start: 0, stop: 0 };
      tones.push(tone);
      return {
        set type(t: string) {
          tone.type = t;
        },
        frequency: { setValueAtTime: (f: number) => (tone.freq = f) },
        connect: () => undefined,
        start: (t: number) => (tone.start = t),
        stop: (t: number) => (tone.stop = t),
      };
    },
  };
  return { ctx: ctx as unknown as AudioContext, tones, peaks, resumed: () => resumed };
}

describe('Sounds', () => {
  it('is a silent no-op when WebAudio is unavailable', () => {
    expect(() => new Sounds({ createContext: () => null }).click()).not.toThrow();
    const throwing = new Sounds({
      createContext: () => {
        throw new Error('blocked');
      },
    });
    expect(() => {
      throwing.click();
      throwing.error();
      throwing.unlock();
    }).not.toThrow();
  });

  it('works in Node, where AudioContext does not exist', () => {
    expect(() => new Sounds().click()).not.toThrow();
  });

  it('creates the context lazily, once', () => {
    let created = 0;
    const fake = fakeContext();
    const s = new Sounds({
      createContext: () => {
        created += 1;
        return fake.ctx;
      },
    });
    expect(created).toBe(0);
    s.click();
    s.click();
    expect(created).toBe(1);
  });

  it('click is one short high tone; error is two descending tones', () => {
    const fake = fakeContext();
    const s = new Sounds({ createContext: () => fake.ctx });
    s.click();
    expect(fake.tones).toHaveLength(1);
    expect(fake.tones[0].freq).toBeGreaterThan(1000);
    expect(fake.tones[0].stop - fake.tones[0].start).toBeLessThan(0.1);
    s.error();
    expect(fake.tones).toHaveLength(3);
    expect(fake.tones[1].freq).toBeGreaterThan(fake.tones[2].freq);
    expect(fake.tones[2].start).toBeGreaterThan(fake.tones[1].start);
  });

  it('scales the envelope with the volume, clamps it, and is silent at 0', () => {
    const fake = fakeContext();
    const s = new Sounds({ createContext: () => fake.ctx, volume: 1 });
    s.click();
    s.setVolume(0.25);
    s.click();
    expect(fake.peaks[1]).toBeCloseTo(fake.peaks[0] / 4, 9);
    s.setVolume(7);
    expect(s.volume).toBe(1);
    s.setVolume(0);
    s.click();
    expect(fake.tones).toHaveLength(2);
  });

  it('resumes a suspended context when playing or unlocking', () => {
    const fake = fakeContext('suspended');
    const s = new Sounds({ createContext: () => fake.ctx });
    s.unlock();
    expect(fake.resumed()).toBe(1);
    s.click();
    expect(fake.resumed()).toBe(2);
  });

  it('drops tones while the context is suspended instead of queueing them for the resume', () => {
    // A suspended context's currentTime stands still, so tones scheduled before the first user
    // gesture would all start together (summed, in phase) the moment it resumes.
    const fake = fakeContext('suspended');
    const s = new Sounds({ createContext: () => fake.ctx });
    for (let i = 0; i < 5; i++) s.click();
    s.error();
    expect(fake.tones).toHaveLength(0);
    (fake.ctx as { state: AudioContextState }).state = 'running'; // e.g. after unlock() in a click handler
    s.click();
    expect(fake.tones).toHaveLength(1);
  });
});
