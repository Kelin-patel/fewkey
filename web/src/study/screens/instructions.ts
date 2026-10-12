/**
 * The instructions read to the participant (STUDY_PROTOCOL §5), shown on the block intro so the
 * experimenter can read them aloud and the participant can follow along.
 */
import type { ChannelKind } from '../../core/types.ts';

export const GENERAL_INSTRUCTIONS: readonly string[] = [
  "You'll type short phrases without using your hands. The letters are grouped onto a few large keys. To select a key, keep pointing at it until it fills up. For each letter, select the key that contains it. Don't try to find the exact letter.",
  "After the last letter of a word, a word appears in the middle panel. If it's the word you wanted, select Accept. If not, select Next until it appears, then Accept. Delete removes the last key. If you're between words, Delete brings back the previous word so you can fix it. When the whole phrase is done, hold Done.",
  "Please type as quickly and accurately as you can. Fix mistakes you notice in the current word, but don't worry about going back further. There are two word-guessing methods, called A and B. You don't need to do anything differently for them.",
];

export const CHANNEL_INSTRUCTIONS: Readonly<Record<ChannelKind, string>> = {
  head: 'Point with your nose, as if it were a laser pointer. Keep your body still and move only your head.',
  gaze: 'Just look at the key. Keep your head fairly still and at the same distance. Blinking is fine.',
  mouse: "Use the mouse to point, but don't click. Rest on the key until it fills.",
};

/** Every phrase starts with a Start target (drift check). */
export const START_TARGET_NOTE = 'Each phrase begins with a round Start target. Read the phrase, then select Start to begin typing.';
