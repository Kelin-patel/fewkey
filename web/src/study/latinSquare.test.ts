import { describe, expect, it } from 'vitest';
import { balancedLatinSquare, latinOrder } from './latinSquare.ts';

/** Count of each ordered pair (a, b) of adjacent conditions over all rows. */
function carryOver(rows: number[][]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of rows) {
    for (let i = 0; i + 1 < r.length; i++) {
      const k = `${r[i]}>${r[i + 1]}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  return counts;
}

describe('balancedLatinSquare', () => {
  it('reproduces the Williams-3 rows listed in methodology-data.md §6.1', () => {
    expect(balancedLatinSquare(3)).toEqual([
      [0, 1, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
      [0, 2, 1],
      [1, 0, 2],
    ]);
    expect(balancedLatinSquare(6)[0]).toEqual([0, 1, 5, 2, 4, 3]);
    expect(balancedLatinSquare(6)[1]).toEqual([1, 2, 0, 3, 5, 4]);
  });

  for (const n of [2, 3, 4, 5, 6, 7, 8]) {
    describe(`n = ${n}`, () => {
      const rows = balancedLatinSquare(n);
      const squares = n % 2 === 0 ? [rows] : [rows.slice(0, n), rows.slice(n)];

      it(`has ${n % 2 === 0 ? n : 2 * n} rows, each a permutation`, () => {
        expect(rows).toHaveLength(n % 2 === 0 ? n : 2 * n);
        for (const r of rows) expect([...r].sort((a, b) => a - b)).toEqual([...Array(n).keys()]);
      });

      it('puts every condition once in each position of each square', () => {
        for (const sq of squares) {
          for (let pos = 0; pos < n; pos++) {
            expect(new Set(sq.map((r) => r[pos])).size).toBe(n);
          }
        }
      });

      it(`balances first-order carry-over (each ordered pair ${n % 2 === 0 ? 'once' : 'twice'})`, () => {
        const counts = carryOver(rows);
        expect(counts.size).toBe(n * (n - 1));
        for (const c of counts.values()) expect(c).toBe(n % 2 === 0 ? 1 : 2);
      });
    });
  }

  it('rejects invalid sizes', () => {
    expect(() => balancedLatinSquare(0)).toThrow();
    expect(() => balancedLatinSquare(2.5)).toThrow();
  });
});

describe('latinOrder', () => {
  const items = ['mouse', 'head', 'gaze'] as const;

  it('orders items by a row, wrapping modulo the number of rows', () => {
    expect(latinOrder(items, 0)).toEqual(['mouse', 'head', 'gaze']);
    expect(latinOrder(items, 3)).toEqual(['gaze', 'head', 'mouse']);
    expect(latinOrder(items, 6)).toEqual(latinOrder(items, 0));
    expect(latinOrder(items, -1)).toEqual(latinOrder(items, 5));
  });
});
