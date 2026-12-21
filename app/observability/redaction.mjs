const MASK = '[REDACTED]';
const KEY = /password|passwd|secret|api[-_]?key|(?:access|refresh|auth)[-_]?token|authorization|cookie|private[-_]?key|(?:^|\.)(?:token|reasoning|thinking|chain_of_thought|reasoning_content)$/i;
const RULES = [
  [/\b(?:sk-[A-Za-z0-9_-]{8,}|oc_sk_[A-Za-z0-9_-]{8,}|rtk_[A-Za-z0-9_-]{8,}|etk_[A-Za-z0-9_-]{8,}|gh[op]_[A-Za-z0-9_]{8,})(?![A-Za-z0-9_-])/g, MASK],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${MASK}`],
  [/\b(postgres(?:ql)?|redis):\/\/([^:\s/]+):[^@\s]+@/gi, `$1://$2:${MASK}@`],
  [/\b[A-Za-z0-9._%+-]{1,256}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,}\b/g, MASK],
  [/(?<![A-Za-z0-9_])1[3-9][0-9]{9}(?![A-Za-z0-9_])/g, MASK],
  [/(["']?(?:password|secret|api[_-]?key|(?:access|auth|refresh)[_-]?token|token|cookie|authorization)["']?\s*[:=]\s*)(["'])([^"']*)\2/gi, `$1$2${MASK}$2`],
  [/(\b(?:password|secret|api[_-]?key|(?:access|auth|refresh)[_-]?token|token)\s*[:=]\s*)[^\s"',;&}]+/gi, `$1${MASK}`],
];

export function createRedactor({ secrets = [], maxDepth = 32, maxPendingChars = 16384 } = {}) {
  if (!Array.isArray(secrets) || secrets.some((value) => typeof value !== 'string' || value.length < 1 || value.length > 8192)) throw new TypeError('Secrets must be nonempty strings of at most 8192 characters');
  const known = [...new Set(secrets)].sort((a, b) => b.length - a.length);
  const hold = Math.max(96, ...known.map((value) => value.length + 1));
  if (!Number.isInteger(maxDepth) || maxDepth < 1 || !Number.isInteger(maxPendingChars) || maxPendingChars < hold * 2) throw new TypeError('Invalid redaction limits');
  function text(value) {
    if (typeof value !== 'string') return value;
    let out = value;
    for (const secret of known) out = out.split(secret).join(MASK);
    out = out.replace(/data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=]+)/g, (uri, encoded) => {
      const bytes = Buffer.from(encoded, 'base64');
      return `inline_image_sha256:${createHash('sha256').update(bytes).digest('hex')}:bytes=${bytes.byteLength}`;
    });
    for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
    return out;
  }
  function object(value) {
    const seen = new WeakSet();
    function visit(item, depth) {
      if (typeof item === 'string') return text(item);
      if (item === null || typeof item !== 'object') return item;
      if (depth > maxDepth) return '[REDACTED_DEPTH_LIMIT]';
      if (seen.has(item)) return '[CIRCULAR]';
      seen.add(item);
      if (item instanceof Error) return { name: text(item.name), message: text(item.message), stack: text(item.stack || ''), ...(item.cause ? { cause: visit(item.cause, depth + 1) } : {}) };
      if (Buffer.isBuffer(item)) return '[BINARY_OMITTED]';
      if (Array.isArray(item)) return item.map((child) => visit(child, depth + 1));
      const clean = Object.create(null);
      for (const [key, child] of Object.entries(item)) clean[text(key)] = KEY.test(key) ? MASK : visit(child, depth + 1);
      return clean;
    }
    return visit(value, 0);
  }
  function stream() {
    let pending = '';
    let droppedSegment = false;
    return {
      push(chunk) {
        const incoming = String(chunk ?? '');
        if (droppedSegment) {
          // Continue discarding the same undelimited segment; do not leak a token suffix.
          const boundary = incoming.search(/\s/);
          if (boundary < 0) return '';
          droppedSegment = false; pending = incoming.slice(boundary);
        } else pending += incoming;
        if (pending.length > maxPendingChars) {
          pending = ''; droppedSegment = true;
          return '[REDACTED_OVERSIZE_SEGMENT]';
        }
        const wanted = pending.length - hold;
        if (wanted <= 0) return '';
        // Emit complete lexical segments from RAW input. Redacted lengths never set the cursor.
        let cut = 0;
        for (const match of pending.slice(0, wanted).matchAll(/\s+/g)) cut = match.index + match[0].length;
        if (!cut) return '';
        const prefix = pending.slice(0, cut);
        const bearer = /\b(?:Bearer|Basic)\s*$/i.exec(prefix);
        if (bearer) cut = bearer.index;
        // A quoted credential may contain spaces, so retain its entire unfinished value.
        const quote = /\b(?:password|secret|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["'][^"']*$/i.exec(pending.slice(0, cut));
        if (quote) cut = Math.min(cut, quote.index);
        for (const secret of known) {
          let index = pending.indexOf(secret);
          while (index >= 0) { if (index < cut && index + secret.length > cut) cut = index; index = pending.indexOf(secret, index + 1); }
        }
        for (const [pattern] of RULES) for (const match of pending.matchAll(pattern)) if (match.index < cut && match.index + match[0].length > cut) cut = match.index;
        if (!cut) return '';
        const out = text(pending.slice(0, cut)); pending = pending.slice(cut); return out;
      },
      flush() { const out = droppedSegment ? '' : text(pending); pending = ''; droppedSegment = false; return out; },
    };
  }
  return { text, object, error: (error) => object(error), stream };
}

export const redact = createRedactor();
import { createHash } from 'node:crypto';
