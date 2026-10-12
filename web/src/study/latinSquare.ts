/**
 * Balanced (Williams) Latin squares for counterbalancing condition order.
 *
 * For an even number of conditions n, one n×n square balances first-order carry-over:
 * every condition precedes every other exactly once. For odd n, the square and its
 * row-reversed mirror are both needed (2n rows).
 *
 * Row r of the first square: c_0 = r, then alternately r+1, r−1, r+2, r−2, … (mod n),
 * i.e. the classic sequence 0, 1, n−1, 2, n−2, … offset by r.
 */
export function balancedLatinSquare(n: number): number[][] {
  if (!Number.isInteger(n) || n < 1) throw new Error(`invalid n: ${n}`);
  const base: number[] = [];
  for (let j = 0, lo = 1, hi = n - 1; j < n; j++) {
    if (j === 0) base.push(0);
    else if (j % 2 === 1) base.push(lo++);
    else base.push(hi--);
  }
  const rows: number[][] = [];
  for (let r = 0; r < n; r++) rows.push(base.map((v) => (v + r) % n));
  if (n % 2 === 1) {
    for (let r = 0; r < n; r++) rows.push([...rows[r]].reverse());
  }
  return rows;
}

/** Order `items` by row `row` (mod the number of rows) of a balanced Latin square. */
export function latinOrder<T>(items: readonly T[], row: number): T[] {
  const square = balancedLatinSquare(items.length);
  const r = ((row % square.length) + square.length) % square.length;
  return square[r].map((i) => items[i]);
}
