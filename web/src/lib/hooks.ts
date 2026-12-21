import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import { api, token } from './api';

type FetchState<T> = { path: string; data?: T; loading: boolean; error?: unknown };

export function useAbortableFetch<T>(path: string | null) {
  const [state, set] = useState<FetchState<T>>({path:'',loading:false});
  const [seq, inc] = useState(0);
  const retry = useCallback(() => inc(n => n + 1), []);
  useEffect(() => {
    if (!path) { set({path:'',loading:false}); return; }
    const controller = new AbortController();
    const { signal } = controller;
    set(old => ({path, data:old.path === path ? old.data : undefined, loading:true}));
    void api<T>(path,{signal}).then(data => {
      if (!signal.aborted) set({path, data, loading:false});
    }, error => {
      if (!signal.aborted) set(old => ({...old, loading:false, error}));
    });
    return () => controller.abort();
  }, [path,seq]);
  const current = path === state.path ? state : {path:path ?? '',loading:Boolean(path)};
  return { ...current, retry };
}

export function useActiveJobPolling(active: boolean, refresh: () => void, delay = 2000) {
  const tick = useEffectEvent(refresh);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => { if (!document.hidden) tick(); }, delay);
    return () => clearInterval(timer);
  }, [active,delay]);
}

export function useMedia(query:string) {
  const [matches,set] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const handler = () => set(m.matches);
    handler();
    m.addEventListener('change',handler);
    return () => m.removeEventListener('change',handler);
  }, [query]);
  return matches;
}

export type StreamEvent = { type: string; data: unknown; id: number };

export function useEventStream(path: string | null, onEvent: (e: StreamEvent) => void) {
  const [state, set] = useState<'idle'|'live'|'connecting'|'reconnecting'>('idle');
  const notify = useEffectEvent(onEvent);
  useEffect(() => {
    if (!path) { set('idle');return; }
    let stopped = false, cursor = -1, delay = 500;
    let channel: AbortController, retry: ReturnType<typeof setTimeout>;
    let watchdog: ReturnType<typeof setTimeout>;
    function resetClock() {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => channel.abort(),30_000);
    }
    function consume(block: string) {
      const fields = block.split('\n');
      const id = Number(fields.find(s => s.startsWith('id:'))?.slice(3));
      const data = fields.filter(s => s.startsWith('data:')).map(s => s.slice(5).trimStart()).join('\n');
      if (!data || !Number.isSafeInteger(id) || id <= cursor) return;
      const type = fields.find(s => s.startsWith('event:'))?.slice(6).trim() ?? 'state';
      notify({type,id,data:JSON.parse(data)});
      cursor = id;
    }
    async function connect(endpoint:string) {
      if (stopped) return;
      const key = token();
      channel = new AbortController();
      resetClock();
      try {
        const response = await fetch(endpoint,{signal:channel.signal,cache:'no-store',redirect:'error',
          headers:{accept:'text/event-stream',authorization:'Bearer ' + key,
            ...(cursor > 0 ? {'Last-Event-ID': String(cursor)} : {})}});
        if (response.status === 401 && key === token()) {
          stopped = true;
          window.dispatchEvent(new Event('sessionexpired'));
          return;
        }
        if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return;
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let pending = '';
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done || stopped) break;
          set('live'); delay = 500;
          resetClock();
          pending = (pending + value).replace(/\r\n/g,'\n');
          let end;
          while ((end = pending.indexOf('\n\n')) >= 0) {
            consume(pending.slice(0,end));
            pending = pending.slice(end+2);
          }
        }
      } catch {
        // Resume from the last fully parsed event after a dropped connection.
      } finally {
        clearTimeout(watchdog);
        channel.abort();
        if (!stopped) {
          set('reconnecting');
          retry = setTimeout(() => void connect(endpoint), delay);
          delay = Math.min(8000,delay*2);
        }
      }
    }
    set('connecting');
    void connect(path);
    return () => { stopped = true;channel?.abort();clearTimeout(retry);clearTimeout(watchdog); };
  },[path]);
  return state;
}
