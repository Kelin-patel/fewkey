/**
 * Hash routing without a router library: `#/`, `#/free`, `#/check`, `#/settings`, `#/data`,
 * `#/study` and (dev builds only) `#/playground`. The hash survives reloads and needs no server
 * configuration.
 */
import { useSyncExternalStore } from 'react';

export const ROUTES = ['home', 'study', 'free', 'check', 'settings', 'data', 'playground'] as const;
export type Route = (typeof ROUTES)[number];

/** Routes that only exist in development builds. */
const DEV_ONLY: ReadonlySet<Route> = new Set<Route>(['playground']);

/**
 * The route of a location hash, or null for an unknown one. '', '#' and '#/' are home; a
 * trailing slash and query string are ignored ('#/free/?x' is 'free').
 */
export function parseRoute(hash: string, dev: boolean = import.meta.env.DEV): Route | null {
  const path = hash.replace(/^#/, '').split('?')[0].replace(/^\/+|\/+$/g, '');
  if (path === '') return 'home';
  const route = ROUTES.find((r) => r === path && r !== 'home');
  if (!route || (DEV_ONLY.has(route) && !dev)) return null;
  return route;
}

/** The href of a route ('#/' for home). */
export function routeHref(route: Route): string {
  return route === 'home' ? '#/' : `#/${route}`;
}

export function navigate(route: Route): void {
  window.location.hash = routeHref(route);
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

const getHash = () => window.location.hash;

/** The current route (null for an unknown hash); re-renders on `hashchange`. */
export function useHashRoute(): Route | null {
  return parseRoute(useSyncExternalStore(subscribe, getHash));
}
