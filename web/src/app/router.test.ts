import { describe, expect, it } from 'vitest';
import { ROUTES, parseRoute, routeHref } from './router.ts';

describe('parseRoute', () => {
  it('maps empty hashes to home', () => {
    for (const h of ['', '#', '#/', '#//']) expect(parseRoute(h, false)).toBe('home');
  });

  it('parses every route and ignores trailing slashes and queries', () => {
    expect(parseRoute('#/free', false)).toBe('free');
    expect(parseRoute('#/settings/', false)).toBe('settings');
    expect(parseRoute('#/data?x=1', false)).toBe('data');
    expect(parseRoute('#study', false)).toBe('study');
  });

  it('rejects unknown routes', () => {
    expect(parseRoute('#/nope', false)).toBeNull();
    expect(parseRoute('#/home', false)).toBeNull(); // home is '#/' only
    expect(parseRoute('#/free/extra', false)).toBeNull();
  });

  it('only allows the playground in development', () => {
    expect(parseRoute('#/playground', true)).toBe('playground');
    expect(parseRoute('#/playground', false)).toBeNull();
  });

  it('round-trips with routeHref', () => {
    for (const r of ROUTES) expect(parseRoute(routeHref(r), true)).toBe(r);
  });
});
