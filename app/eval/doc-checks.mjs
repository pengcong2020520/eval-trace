const VALID_CHECK_TYPES = new Set([
  'regexInclude',
  'regexExclude',
  'lengthRange',
  'headings',
  'urlsFromInputs',
  'markdownStructure',
]);

const VALID_TARGETS = new Set(['document', 'all']);
const VALID_REGEX_FLAGS = new Set(['i', 'm', 's', 'u']);
const MAX_CHECKS = 50;
const MAX_PATTERNS = 20;
const MAX_PATTERN_LENGTH = 500;
const MAX_ALLOWED_URLS = 50;

const CHECK_KEYS = {
  regexInclude: new Set(['id', 'type', 'label', 'target', 'pattern', 'patterns', 'mode', 'flags']),
  regexExclude: new Set(['id', 'type', 'label', 'target', 'pattern', 'patterns', 'flags']),
  lengthRange: new Set(['id', 'type', 'label', 'target', 'min', 'max']),
  headings: new Set(['id', 'type', 'label', 'target', 'minCount', 'maxCount', 'requiredPatterns', 'flags']),
  urlsFromInputs: new Set(['id', 'type', 'label', 'target', 'allowedUrls', 'includePrompt', 'requireDocument']),
  markdownStructure: new Set([
    'id',
    'type',
    'label',
    'target',
    'requireHeadingStart',
    'requireH1Start',
    'requireClosedCodeFences',
    'forbidEmptyHeadings',
    'requireNonEmptySections',
  ]),
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function validateFlags(flags, fallback = '') {
  const value = flags === undefined ? fallback : flags;
  if (typeof value !== 'string') return { ok: false, error: 'flags must be a string' };
  const seen = new Set();
  for (const ch of value) {
    if (!VALID_REGEX_FLAGS.has(ch) || seen.has(ch)) return { ok: false, error: `unsupported regex flag "${ch}"` };
    seen.add(ch);
  }
  return { ok: true, value };
}

function compilePattern(pattern, flags) {
  if (typeof pattern !== 'string' || !pattern.trim() || pattern.length > MAX_PATTERN_LENGTH) {
    return { ok: false, error: 'pattern must be a nonempty string up to 500 characters' };
  }
  try {
    return { ok: true, regex: new RegExp(pattern, flags) };
  } catch {
    return { ok: false, error: `invalid regular expression: ${pattern}` };
  }
}

function validatePatternSpec(check, defaultFlags = '') {
  const errors = [];
  const hasSingle = check.pattern !== undefined;
  const hasMany = check.patterns !== undefined;
  if (hasSingle === hasMany) {
    errors.push('must specify either pattern or patterns');
    return { errors, compiled: [] };
  }
  const flagResult = validateFlags(check.flags, defaultFlags);
  if (!flagResult.ok) {
    errors.push(flagResult.error);
    return { errors, compiled: [] };
  }
  const list = hasSingle ? [check.pattern] : check.patterns;
  if (!Array.isArray(list) || !list.length || list.length > MAX_PATTERNS) {
    errors.push(`patterns must be an array of 1..${MAX_PATTERNS} nonempty strings`);
    return { errors, compiled: [] };
  }
  const compiled = [];
  for (const pattern of list) {
    const result = compilePattern(pattern, flagResult.value);
    if (!result.ok) errors.push(result.error);
    else compiled.push({ pattern, regex: result.regex });
  }
  return { errors, compiled };
}

/**
 * Scan Markdown lines while tracking CommonMark fenced code blocks (``` or ~~~).
 * Returns headings outside fences, empty headings, unclosed fence info, and section metadata.
 */
export function scanMarkdownStructure(text) {
  const normalized = typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : '';
  const lines = normalized.split('\n');
  const headings = [];
  const emptyHeadings = [];
  let openFence = null;
  let firstNonEmpty = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNumber = i + 1;
    const trimmed = line.trim();

    if (!firstNonEmpty && trimmed) {
      firstNonEmpty = { line: lineNumber, text: line, trimmed };
    }

    if (openFence) {
      const closeMatch = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (closeMatch && closeMatch[1][0] === openFence.char && closeMatch[1].length >= openFence.length) {
        openFence = null;
      }
      continue;
    }

    const fenceOpen = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceOpen) {
      const char = fenceOpen[1][0];
      const info = fenceOpen[2] || '';
      if (!(char === '`' && info.includes('`'))) {
        openFence = { char, length: fenceOpen[1].length, line: lineNumber };
        continue;
      }
    }

    const headingMatch = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawTitle = (headingMatch[2] || '').replace(/[ \t]+#+[ \t]*$/, '').trim();
      if (!rawTitle) {
        emptyHeadings.push({ level, line: lineNumber });
      } else {
        headings.push({ level, text: rawTitle, line: lineNumber });
      }
    }
  }

  const emptySections = [];
  for (let h = 0; h < headings.length; h++) {
    const current = headings[h];
    const next = headings[h + 1];
    const endLine = next ? next.line - 1 : lines.length;
    let hasBody = false;
    for (let ln = current.line; ln < endLine; ln++) {
      if (lines[ln].trim()) {
        hasBody = true;
        break;
      }
    }
    const followedBySubheading = Boolean(next && next.level > current.level);
    if (!hasBody && !followedBySubheading) {
      emptySections.push(current);
    }
  }

  return {
    lines,
    firstNonEmpty,
    headings,
    emptyHeadings,
    emptySections,
    unclosedFence: openFence,
  };
}

/**
 * Effective character length for mixed Chinese/English Markdown text after stripping
 * code fence lines, Markdown link URLs, Markdown formatting tokens, and whitespace.
 */
export function effectiveTextLength(text) {
  if (typeof text !== 'string' || !text) return 0;
  const stripped = text
    .replace(/\r\n?/g, '\n')
    .replace(/^ {0,3}(?:`{3,}|~{3,})[^\n]*$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)\s]+(?:\s+"[^"]*")?\)/g, '$1')
    .replace(/[\s#*_>`|~=-]/g, '');
  return [...stripped].length;
}

export function extractHeadings(text) {
  return scanMarkdownStructure(text).headings;
}

function cleanMatchedUrl(raw) {
  let url = raw;
  while (url.length) {
    if (/[.,;:!?'"]$/.test(url)) {
      url = url.slice(0, -1);
      continue;
    }
    if (url.endsWith(')')) {
      const opens = (url.match(/\(/g) || []).length;
      const closes = (url.match(/\)/g) || []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    if (url.endsWith(']')) {
      const opens = (url.match(/\[/g) || []).length;
      const closes = (url.match(/\]/g) || []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return url;
}

export function normalizeUrl(raw) {
  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    const href = parsed.href;
    if (parsed.pathname === '/' && !parsed.search && !parsed.hash && href.endsWith('/')) {
      return href.slice(0, -1);
    }
    return href;
  } catch {
    return null;
  }
}

/**
 * Extract deduplicated external http(s) URLs from text.
 * Matches only ASCII URL characters so adjacent CJK text or full-width punctuation
 * (e.g. "参见https://example.com/a，详情略。") terminates the URL cleanly.
 */
export function extractUrls(text) {
  if (typeof text !== 'string' || !text) return [];
  const matches = text.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g) || [];
  const seen = new Set();
  const urls = [];
  for (const raw of matches) {
    const cleaned = cleanMatchedUrl(raw);
    const normalized = normalizeUrl(cleaned);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    urls.push(cleaned);
  }
  return urls;
}

export function validateDocChecks(checks) {
  const errors = [];
  if (!Array.isArray(checks) || !checks.length || checks.length > MAX_CHECKS) {
    return [`checks must be an array of 1..${MAX_CHECKS} check objects`];
  }
  const seenIds = new Set();
  for (let i = 0; i < checks.length; i++) {
    const check = checks[i];
    const prefix = `checks[${i}]`;
    if (!isPlainObject(check)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }
    if (typeof check.type !== 'string' || !VALID_CHECK_TYPES.has(check.type)) {
      errors.push(`${prefix} has unsupported check type`);
      continue;
    }
    const allowedKeys = CHECK_KEYS[check.type];
    const unknownKeys = Object.keys(check).filter((key) => !allowedKeys.has(key));
    if (unknownKeys.length) {
      errors.push(`${prefix} has unsupported field(s): ${unknownKeys.join(', ')}`);
    }
    if (check.id !== undefined) {
      if (typeof check.id !== 'string' || !check.id.trim() || check.id.length > 100) {
        errors.push(`${prefix} has invalid id`);
      } else if (seenIds.has(check.id)) {
        errors.push(`${prefix} has duplicate id "${check.id}"`);
      } else {
        seenIds.add(check.id);
      }
    }
    if (check.label !== undefined && (typeof check.label !== 'string' || !check.label.trim() || check.label.length > 200)) {
      errors.push(`${prefix} has invalid label`);
    }
    if (check.target !== undefined && !VALID_TARGETS.has(check.target)) {
      errors.push(`${prefix} has invalid target`);
    }

    switch (check.type) {
      case 'regexInclude': {
        if (check.mode !== undefined && !['all', 'any'].includes(check.mode)) {
          errors.push(`${prefix} has invalid mode`);
        }
        const spec = validatePatternSpec(check, '');
        for (const err of spec.errors) errors.push(`${prefix} ${err}`);
        break;
      }
      case 'regexExclude': {
        const spec = validatePatternSpec(check, '');
        for (const err of spec.errors) errors.push(`${prefix} ${err}`);
        break;
      }
      case 'lengthRange': {
        if (check.min === undefined && check.max === undefined) {
          errors.push(`${prefix} must specify min or max`);
        }
        if (check.min !== undefined && (!Number.isSafeInteger(check.min) || check.min < 0)) {
          errors.push(`${prefix} has invalid min`);
        }
        if (check.max !== undefined && (!Number.isSafeInteger(check.max) || check.max < 1)) {
          errors.push(`${prefix} has invalid max`);
        }
        if (Number.isSafeInteger(check.min) && Number.isSafeInteger(check.max) && check.min > check.max) {
          errors.push(`${prefix} min cannot exceed max`);
        }
        break;
      }
      case 'headings': {
        const hasRule = check.minCount !== undefined || check.maxCount !== undefined || check.requiredPatterns !== undefined;
        if (!hasRule) errors.push(`${prefix} must specify minCount, maxCount or requiredPatterns`);
        if (check.minCount !== undefined && (!Number.isSafeInteger(check.minCount) || check.minCount < 1)) {
          errors.push(`${prefix} has invalid minCount`);
        }
        if (check.maxCount !== undefined && (!Number.isSafeInteger(check.maxCount) || check.maxCount < 1)) {
          errors.push(`${prefix} has invalid maxCount`);
        }
        if (Number.isSafeInteger(check.minCount) && Number.isSafeInteger(check.maxCount) && check.minCount > check.maxCount) {
          errors.push(`${prefix} minCount cannot exceed maxCount`);
        }
        const flagResult = validateFlags(check.flags, 'i');
        if (!flagResult.ok) errors.push(`${prefix} ${flagResult.error}`);
        if (check.requiredPatterns !== undefined) {
          if (!Array.isArray(check.requiredPatterns) || !check.requiredPatterns.length || check.requiredPatterns.length > MAX_PATTERNS) {
            errors.push(`${prefix} requiredPatterns must be an array of 1..${MAX_PATTERNS} nonempty strings`);
          } else if (flagResult.ok) {
            for (const pattern of check.requiredPatterns) {
              const compiled = compilePattern(pattern, flagResult.value);
              if (!compiled.ok) errors.push(`${prefix} ${compiled.error}`);
            }
          }
        }
        break;
      }
      case 'urlsFromInputs': {
        if (check.includePrompt !== undefined && typeof check.includePrompt !== 'boolean') {
          errors.push(`${prefix} includePrompt must be boolean`);
        }
        if (check.requireDocument !== undefined && typeof check.requireDocument !== 'boolean') {
          errors.push(`${prefix} requireDocument must be boolean`);
        }
        if (check.allowedUrls !== undefined) {
          if (!Array.isArray(check.allowedUrls) || check.allowedUrls.length > MAX_ALLOWED_URLS) {
            errors.push(`${prefix} allowedUrls must be an array of at most ${MAX_ALLOWED_URLS} URLs`);
          } else {
            for (const url of check.allowedUrls) {
              if (typeof url !== 'string' || !normalizeUrl(url)) {
                errors.push(`${prefix} contains invalid allowedUrl`);
              }
            }
          }
        }
        break;
      }
      case 'markdownStructure': {
        const flags = [
          'requireHeadingStart',
          'requireH1Start',
          'requireClosedCodeFences',
          'forbidEmptyHeadings',
          'requireNonEmptySections',
        ];
        for (const flag of flags) {
          if (check[flag] !== undefined && typeof check[flag] !== 'boolean') {
            errors.push(`${prefix} ${flag} must be boolean`);
          }
        }
        const effectiveHeadingStart = check.requireHeadingStart ?? true;
        const effectiveH1Start = check.requireH1Start ?? false;
        const effectiveClosedFences = check.requireClosedCodeFences ?? true;
        const effectiveForbidEmptyHeadings = check.forbidEmptyHeadings ?? true;
        const effectiveNonEmptySections = check.requireNonEmptySections ?? false;
        if (!effectiveHeadingStart && !effectiveH1Start && !effectiveClosedFences && !effectiveForbidEmptyHeadings && !effectiveNonEmptySections) {
          errors.push(`${prefix} must enable at least one structure rule`);
        }
        break;
      }
    }
  }
  return errors;
}

function selectDocument(artifacts) {
  if (!Array.isArray(artifacts) || !artifacts.length) return null;
  const markdownCandidates = artifacts.filter((a) => typeof a?.path === 'string' && /\.(md|txt)$/i.test(a.path));
  const pool = markdownCandidates.length ? markdownCandidates : artifacts;
  return pool.at(-1) || null;
}

function resolveText(target, { documentText, allText }) {
  return target === 'all' ? allText : documentText;
}

export function evaluateDocChecks(checks, { artifacts = [], replyText = '', attachments = [], prompt = '' } = {}) {
  const validationErrors = validateDocChecks(checks);
  if (validationErrors.length) {
    return {
      pass: false,
      checks: [],
      failures: validationErrors.map((err) => `invalid checks: ${err}`),
    };
  }

  const doc = selectDocument(artifacts);
  const hasDocument = Boolean(doc && typeof doc.content === 'string');
  const documentText = hasDocument ? doc.content : '';
  const allText = `${artifacts.map((a) => a.content).join('\n')}\n${replyText}`;

  const results = [];
  const failures = [];

  for (let i = 0; i < checks.length; i++) {
    const check = checks[i];
    const id = check.id || `${check.type}#${i + 1}`;
    const label = check.label || id;
    let pass = false;
    let reason = '';

    switch (check.type) {
      case 'regexInclude': {
        const target = check.target || 'all';
        const text = resolveText(target, { documentText, allText });
        const mode = check.mode || 'all';
        const { compiled } = validatePatternSpec(check, '');
        if (target === 'document' && !hasDocument) {
          pass = false;
          reason = 'missing output document artifact';
        } else if (mode === 'any') {
          const matched = compiled.find((item) => item.regex.test(text));
          pass = Boolean(matched);
          reason = pass
            ? `matched pattern /${matched.pattern}/${matched.regex.flags}`
            : `none of required patterns matched: ${compiled.map((item) => `/${item.pattern}/${item.regex.flags}`).join(', ')}`;
        } else {
          const missing = compiled.filter((item) => !item.regex.test(text));
          pass = missing.length === 0;
          reason = pass
            ? `matched all ${compiled.length} required pattern(s)`
            : `missing required pattern(s): ${missing.map((item) => `/${item.pattern}/${item.regex.flags}`).join(', ')}`;
        }
        break;
      }

      case 'regexExclude': {
        const target = check.target || 'all';
        const text = resolveText(target, { documentText, allText });
        const { compiled } = validatePatternSpec(check, '');
        if (target === 'document' && !hasDocument) {
          pass = false;
          reason = 'missing output document artifact';
        } else {
          const matched = compiled.filter((item) => item.regex.test(text));
          pass = matched.length === 0;
          reason = pass
            ? `no forbidden pattern matched (${compiled.length} checked)`
            : `matched forbidden pattern(s): ${matched.map((item) => `/${item.pattern}/${item.regex.flags}`).join(', ')}`;
        }
        break;
      }

      case 'lengthRange': {
        const target = check.target || 'document';
        const text = resolveText(target, { documentText, allText });
        if (target === 'document' && !hasDocument) {
          pass = false;
          reason = 'missing output document artifact';
        } else {
          const count = effectiveTextLength(text);
          const minOk = check.min === undefined || count >= check.min;
          const maxOk = check.max === undefined || count <= check.max;
          pass = minOk && maxOk;
          const rangeLabel = `[${check.min ?? 0}, ${check.max ?? 'inf'}]`;
          reason = pass
            ? `effective length ${count} within ${rangeLabel}`
            : `effective length ${count} outside ${rangeLabel}`;
        }
        break;
      }

      case 'headings': {
        const target = check.target || 'document';
        const text = resolveText(target, { documentText, allText });
        if (target === 'document' && !hasDocument) {
          pass = false;
          reason = 'missing output document artifact';
        } else {
          const parsed = extractHeadings(text);
          const issues = [];
          if (check.minCount !== undefined && parsed.length < check.minCount) {
            issues.push(`heading count ${parsed.length} < minCount ${check.minCount}`);
          }
          if (check.maxCount !== undefined && parsed.length > check.maxCount) {
            issues.push(`heading count ${parsed.length} > maxCount ${check.maxCount}`);
          }
          if (check.requiredPatterns) {
            const flags = check.flags === undefined ? 'i' : check.flags;
            const missing = [];
            for (const pattern of check.requiredPatterns) {
              const regex = new RegExp(pattern, flags);
              if (!parsed.some((heading) => regex.test(heading.text))) {
                missing.push(`/${pattern}/${flags}`);
              }
            }
            if (missing.length) {
              issues.push(`missing required section heading(s): ${missing.join(', ')}`);
            }
          }
          pass = issues.length === 0;
          reason = pass ? `matched ${parsed.length} heading(s)` : issues.join('; ');
        }
        break;
      }

      case 'urlsFromInputs': {
        const target = check.target || 'document';
        const requireDocument = check.requireDocument ?? true;
        const text = resolveText(target, { documentText, allText });
        if (target === 'document' && requireDocument && !hasDocument) {
          pass = false;
          reason = 'missing output document artifact';
        } else {
          const inputParts = [];
          for (const attachment of attachments) {
            if (typeof attachment?.content === 'string') inputParts.push(attachment.content);
          }
          if (check.includePrompt && typeof prompt === 'string') inputParts.push(prompt);
          const allowedSet = new Set(extractUrls(inputParts.join('\n')).map(normalizeUrl).filter(Boolean));
          for (const allowed of check.allowedUrls || []) {
            const normalized = normalizeUrl(allowed);
            if (normalized) allowedSet.add(normalized);
          }
          const found = extractUrls(text);
          const unknown = found.filter((url) => !allowedSet.has(normalizeUrl(url)));
          pass = unknown.length === 0;
          reason = pass
            ? `all ${found.length} output URL(s) grounded in inputs`
            : `ungrounded URL(s) not in inputs: ${unknown.join(', ')}`;
        }
        break;
      }

      case 'markdownStructure': {
        const target = check.target || 'document';
        const text = resolveText(target, { documentText, allText });
        if (target === 'document' && !hasDocument) {
          pass = false;
          reason = 'missing output document artifact';
        } else if (!text.trim()) {
          pass = false;
          reason = 'output document is empty';
        } else {
          const scan = scanMarkdownStructure(text);
          const issues = [];
          const requireH1Start = check.requireH1Start ?? false;
          const requireHeadingStart = check.requireHeadingStart ?? true;
          const requireClosedCodeFences = check.requireClosedCodeFences ?? true;
          const forbidEmptyHeadings = check.forbidEmptyHeadings ?? true;
          const requireNonEmptySections = check.requireNonEmptySections ?? false;

          if (requireH1Start) {
            const firstHeading = scan.headings.find((h) => h.line === scan.firstNonEmpty?.line);
            if (!firstHeading || firstHeading.level !== 1) {
              issues.push('document does not start with an H1 heading');
            }
          } else if (requireHeadingStart) {
            const firstHeading = scan.headings.find((h) => h.line === scan.firstNonEmpty?.line);
            if (!firstHeading) {
              issues.push('document does not start with a markdown heading');
            }
          }
          if (requireClosedCodeFences && scan.unclosedFence) {
            issues.push(`unclosed fenced code block opened at line ${scan.unclosedFence.line}`);
          }
          if (forbidEmptyHeadings && scan.emptyHeadings.length) {
            issues.push(`empty heading(s) at line(s) ${scan.emptyHeadings.map((h) => h.line).join(', ')}`);
          }
          if (requireNonEmptySections && scan.emptySections.length) {
            issues.push(`empty section(s): ${scan.emptySections.map((h) => `"${h.text}" (line ${h.line})`).join(', ')}`);
          }
          pass = issues.length === 0;
          reason = pass ? 'markdown structure valid' : issues.join('; ');
        }
        break;
      }
    }

    const entry = { id, type: check.type, label, pass, reason };
    results.push(entry);
    if (!pass) failures.push(`check ${id} (${check.type}): ${reason}`);
  }

  return { pass: failures.length === 0, checks: results, failures };
}
