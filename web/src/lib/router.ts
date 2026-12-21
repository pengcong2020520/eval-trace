import { useMemo, useSyncExternalStore } from 'react';

export const routes = ['traces', 'datasets', 'experiments', 'review', 'rollout', 'sandbox'] as const;
export type Route = typeof routes[number];
export type Role = 'user' | 'reviewer' | 'admin';
export type Query = Record<string, string | number | undefined | null>;

export function allowed(role: Role, route: Route) {
  if (role === 'admin') return true;
  return role === 'reviewer' ? route === 'review' : route === 'sandbox' || route === 'traces';
}
function subscribe(fn: () => void) {
  window.addEventListener('popstate', fn);
  return () => window.removeEventListener('popstate', fn);
}
function snapshot() { return location.pathname + location.search; }
export function href(route: Route, changes: Query = {}, keep = false) {
  const params = new URLSearchParams(keep ? location.search : '');
  for (const [k,v] of Object.entries(changes)) {
    if (v == null || v === '') params.delete(k);
    else params.set(k, String(v));
  }
  return '/' + route + (params.size ? '?' + String(params) : '');
}
export function visit(path: string, replace = false) {
  if (path === snapshot()) return;
  if (!path.startsWith('/') || path.startsWith('//')) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
export function go(route: Route, changes: Query = {}, replace = false) {
  visit(href(route, changes), replace);
}
export function update(changes: Query, replace = false) {
  visit(href(location.pathname.slice(1) as Route, changes, true), replace);
}
export function useQueryState() {
  const current = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => {
    const [path, search] = current.split('?');
    const page = path.slice(1) as Route;
    const params = new URLSearchParams(search);
    return { page, params, get: (name: string) => params.get(name) || '', update };
  }, [current]);
}
