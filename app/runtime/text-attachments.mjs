import { createHash } from 'node:crypto';

const fail = (code) => { throw Object.assign(new Error(code), { code }); };

export function normalizeAttachments(attachments) {
  if (!Array.isArray(attachments) || attachments.length > 4) fail('ATTACHMENT_LIMIT');
  const seen = new Set();
  return attachments.map((attachment) => {
    const parts = String(attachment?.path || '').split('/');
    if (parts.length !== 3 || parts[0] !== 'inputs' || parts[1] !== 'uploads' || !/^[^/]+\.(md|txt|json|csv)$/i.test(parts[2]) || ['.', '..'].includes(parts[2]) || /[\\\0:]/.test(parts[2])) fail('ATTACHMENT_PATH_REJECTED');
    if (seen.has(attachment.path)) fail('ATTACHMENT_DUPLICATE');
    seen.add(attachment.path);
    if ((attachment.kind !== undefined && attachment.kind !== 'text') || attachment.bytes !== undefined || attachment.base64Content !== undefined || attachment.mime !== undefined ||
        typeof attachment.content !== 'string' || !attachment.content || attachment.content.includes('\0')) fail('ATTACHMENT_CHANGED');
    const bytes = Buffer.from(attachment.content);
    if (bytes.length > 256 * 1024 || createHash('sha256').update(bytes).digest('hex') !== attachment.sha256) fail('ATTACHMENT_CHANGED');
    return { kind: 'text', path: attachment.path, content: attachment.content, bytes, sha256: attachment.sha256, size: bytes.length };
  });
}
