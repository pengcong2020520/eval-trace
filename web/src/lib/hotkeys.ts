import { useEffect, useEffectEvent } from 'react';

export function editing(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable ||
    Boolean(target.closest('input,textarea,select,[role="textbox"],[contenteditable=true]')));
}

export function useHotkeys(fn: (e: KeyboardEvent) => void, allowSubmit = false) {
  const handle = useEffectEvent(fn);
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || document.querySelector('dialog[open]')) return;
      if (editing(event.target) && !(allowSubmit && event.key === 'Enter' && (event.ctrlKey || event.metaKey))) return;
      handle(event);
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [allowSubmit]);
}
