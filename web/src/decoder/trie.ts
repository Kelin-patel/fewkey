import type { Keymap } from './keymap.ts';
import type { Lexicon } from './lexicon.ts';

/** Number of most frequent subtree words kept per node for stems/completions (ARCHITECTURE §8). */
export const TOP_PER_NODE = 8;

const NONE = 0; // the root (node 0) is never anyone's child, so 0 can mean "no child"
const EMPTY: readonly number[] = Object.freeze([]);

/**
 * Trie over key codes. The path from the root spells a key sequence; each node lists
 *  - `exact`: the words whose whole code equals the path, most frequent first;
 *  - `top`:   the ≤ TOP_PER_NODE most frequent words anywhere in the subtree (the node's
 *             own exact words included), most frequent first.
 *
 * Word ids are lexicon indices. `Lexicon.fromJSON` guarantees that index order is frequency
 * rank, so "most frequent first" is simply ascending index order.
 */
export class KeyTrie {
  readonly k: number;
  readonly layoutId: string;
  /** child[node * k + g] = child node id, or NONE. */
  private readonly child: Int32Array;
  private readonly exactLists: (readonly number[])[];
  private readonly topLists: (readonly number[])[];

  private constructor(
    k: number,
    layoutId: string,
    child: Int32Array,
    exactLists: (readonly number[])[],
    topLists: (readonly number[])[],
  ) {
    this.k = k;
    this.layoutId = layoutId;
    this.child = child;
    this.exactLists = exactLists;
    this.topLists = topLists;
  }

  static build(lexicon: Lexicon, keymap: Keymap): KeyTrie {
    const k = keymap.k;
    const child: number[] = new Array<number>(k).fill(NONE);
    const exact: number[][] = [[]];

    // Insert in index (= frequency) order so every exact list comes out sorted.
    for (let i = 0; i < lexicon.size; i++) {
      const code = keymap.code(lexicon.word(i));
      let node = 0;
      for (const g of code) {
        let next = child[node * k + g];
        if (next === NONE) {
          next = exact.length;
          exact.push([]);
          for (let j = 0; j < k; j++) child.push(NONE);
          child[node * k + g] = next;
        }
        node = next;
      }
      exact[node].push(i);
    }

    // Children always have larger ids than their parent, so a reverse sweep is post-order.
    const nodes = exact.length;
    const top = new Array<readonly number[]>(nodes);
    for (let node = nodes - 1; node >= 0; node--) {
      const pool = exact[node].slice(0, TOP_PER_NODE);
      for (let g = 0; g < k; g++) {
        const c = child[node * k + g];
        if (c !== NONE) pool.push(...top[c]);
      }
      pool.sort((a, b) => a - b);
      top[node] = pool.length > TOP_PER_NODE ? pool.slice(0, TOP_PER_NODE) : pool;
    }

    const exactLists = exact.map((list) => (list.length === 0 ? EMPTY : list));
    return new KeyTrie(k, keymap.layout.id, Int32Array.from(child), exactLists, top);
  }

  /** Number of trie nodes (root included). */
  get nodeCount(): number {
    return this.exactLists.length;
  }

  /** Node id reached by `keys`, or -1 when no lexicon word has this code prefix. */
  private nodeOf(keys: readonly number[]): number {
    let node = 0;
    for (const g of keys) {
      if (!Number.isInteger(g) || g < 0 || g >= this.k) return -1;
      node = this.child[node * this.k + g];
      if (node === NONE) return -1;
    }
    return node;
  }

  /** True when at least one lexicon word's code starts with `keys`. */
  hasPrefix(keys: readonly number[]): boolean {
    return this.nodeOf(keys) >= 0;
  }

  /** Words whose code is exactly `keys`, most frequent first. Do not mutate the result. */
  exact(keys: readonly number[]): readonly number[] {
    const node = this.nodeOf(keys);
    return node < 0 ? EMPTY : this.exactLists[node];
  }

  /**
   * The `limit` most frequent words whose code starts with `keys` (exact matches included),
   * most frequent first. `limit` is capped at TOP_PER_NODE.
   */
  completions(keys: readonly number[], limit: number = TOP_PER_NODE): readonly number[] {
    const node = this.nodeOf(keys);
    if (node < 0) return EMPTY;
    const top = this.topLists[node];
    return limit >= top.length ? top : top.slice(0, Math.max(0, limit));
  }
}
