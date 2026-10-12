import { describe, expect, it } from 'vitest';
import { createKeymap } from './keymap.ts';
import { Lexicon } from './lexicon.ts';
import { KeyTrie, TOP_PER_NODE } from './trie.ts';
import { ACD3, makeLexiconJSON } from './fixtures.ts';

const lex = Lexicon.fromJSON(makeLexiconJSON());
const km = createKeymap(ACD3);
const trie = KeyTrie.build(lex, km);
const words = (ids: readonly number[]) => ids.map((i) => lex.word(i));

describe('KeyTrie', () => {
  it('records the layout', () => {
    expect(trie.layoutId).toBe('acd-3');
    expect(trie.k).toBe(3);
  });

  it('exact() lists same-code words, most frequent first', () => {
    expect(words(trie.exact([1, 0]))).toEqual(['of', 'he', 'if']);
    expect(words(trie.exact([1, 1, 1, 0]))).toEqual(['home', 'hood']);
    expect(words(trie.exact([0, 1, 1, 0]))).toEqual(['good', 'gone']);
    expect(words(trie.exact([2, 1, 0]))).toEqual(['the']);
    expect(words(trie.exact([0]))).toEqual(['a']);
  });

  it('exact() is empty for codes without words, invalid keys and the root', () => {
    expect(trie.exact([1, 1, 1])).toEqual([]); // prefix of home/hood, but no 3-letter word
    expect(trie.exact([2, 2, 2])).toEqual([]);
    expect(trie.exact([3])).toEqual([]);
    expect(trie.exact([-1])).toEqual([]);
    expect(trie.exact([])).toEqual([]);
  });

  it('completions() returns the most frequent words of the subtree, exact matches included', () => {
    expect(words(trie.completions([0, 1]))).toEqual(['and', 'go', 'good', 'gone']);
    expect(words(trie.completions([1]))).toEqual(['of', 'in', 'is', 'he', 'if', 'home', 'hood']);
    expect(words(trie.completions([1], 3))).toEqual(['of', 'in', 'is']);
    expect(words(trie.completions([1, 1, 1]))).toEqual(['home', 'hood']);
    expect(trie.completions([2, 2])).toEqual([]);
  });

  it('keeps at most TOP_PER_NODE words per node', () => {
    const root = words(trie.completions([], 100));
    expect(root).toHaveLength(TOP_PER_NODE);
    expect(root).toEqual(['the', 'of', 'and', 'to', 'a', 'in', 'is', 'he']);
  });

  it('hasPrefix() tells valid code prefixes from dead ends', () => {
    expect(trie.hasPrefix([1, 1, 1])).toBe(true);
    expect(trie.hasPrefix([2, 2])).toBe(false);
    expect(trie.hasPrefix([])).toBe(true);
  });
});
