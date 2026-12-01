import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 40000000;
const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let i=0;i<8;i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }
function dimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16384 || height > 16384 || width * height > MAX_IMAGE_PIXELS) fail('IMAGE_DIMENSIONS_REJECTED');
  return { width, height };
}
export function validateImage(input, declaredMime) {
  if (declaredMime && typeof declaredMime === 'object') declaredMime = declaredMime.mime;
  const bytes = Buffer.isBuffer(input) ? input : input instanceof Uint8Array ? Buffer.from(input) : null;
  if (!bytes || !bytes.length || bytes.length > MAX_IMAGE_BYTES) fail('IMAGE_SIZE_REJECTED');
  let mime, width, height;
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) {
    mime = 'image/png';
    if (bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') fail('IMAGE_STRUCTURE_INVALID');
    width = bytes.readUInt32BE(16); height = bytes.readUInt32BE(20);
    dimensions(width,height);
    const depth=bytes[24], color=bytes[25], channels={0:1,2:3,3:1,4:2,6:4}[color], allowed={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]}[color];
    if (!allowed?.includes(depth) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] > 1) fail('IMAGE_STRUCTURE_INVALID');
    let offset = 8, ended = false; const compressed=[];
    while (offset + 12 <= bytes.length) { const length = bytes.readUInt32BE(offset), kind = bytes.toString('ascii', offset + 4, offset + 8); if (offset + length + 12 > bytes.length || crc32(bytes.subarray(offset+4,offset+8+length)) !== bytes.readUInt32BE(offset+8+length)) fail('IMAGE_STRUCTURE_INVALID'); if (kind==='IHDR' && offset!==8) fail('IMAGE_STRUCTURE_INVALID'); if (kind === 'IDAT') compressed.push(bytes.subarray(offset+8,offset+8+length)); offset += length + 12; if (kind === 'IEND') { if(length!==0) fail('IMAGE_STRUCTURE_INVALID'); ended = true; break; } }
    if (!ended || !compressed.length || offset !== bytes.length) fail('IMAGE_STRUCTURE_INVALID');
    const passes=bytes[28] ? [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] : [[0,0,1,1]];
    const rows=passes.map(([x,y,dx,dy])=>({width:Math.max(0,Math.ceil((width-x)/dx)),height:Math.max(0,Math.ceil((height-y)/dy))})).filter(p=>p.width&&p.height).map(p=>({length:Math.ceil(p.width*channels*depth/8)+1,count:p.height}));
    const decodedSize=rows.reduce((n,p)=>n+p.length*p.count,0); if(decodedSize>64*1024*1024) fail('IMAGE_DECODE_SIZE_REJECTED');
    let decoded; try { decoded=inflateSync(Buffer.concat(compressed),{maxOutputLength:decodedSize}); } catch { fail('IMAGE_STRUCTURE_INVALID'); }
    if(decoded.length!==decodedSize) fail('IMAGE_STRUCTURE_INVALID'); let at=0; for(const row of rows) for(let i=0;i<row.count;i++){if(decoded[at]>4) fail('IMAGE_STRUCTURE_INVALID');at+=row.length;}
  } else if (bytes.length >= 10 && ['GIF87a','GIF89a'].includes(bytes.toString('ascii', 0, 6))) {
    mime = 'image/gif'; width = bytes.readUInt16LE(6); height = bytes.readUInt16LE(8);
    if (bytes.at(-1) !== 0x3b || !bytes.includes(0x2c, 10)) fail('IMAGE_STRUCTURE_INVALID');
  } else if (bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    mime = 'image/webp'; if (bytes.readUInt32LE(4) + 8 !== bytes.length) fail('IMAGE_STRUCTURE_INVALID');
    const kind = bytes.toString('ascii', 12, 16), length = bytes.readUInt32LE(16);
    if (20 + length > bytes.length) fail('IMAGE_STRUCTURE_INVALID');
    if (kind === 'VP8X' && length >= 10) { width = 1 + bytes.readUIntLE(24, 3); height = 1 + bytes.readUIntLE(27, 3); }
    else if (kind === 'VP8L' && length >= 5 && bytes[20] === 0x2f) { const bits = bytes.readUInt32LE(21); width = (bits & 0x3fff) + 1; height = ((bits >>> 14) & 0x3fff) + 1; }
    else if (kind === 'VP8 ' && length >= 10 && bytes.subarray(23,26).equals(Buffer.from([0x9d,0x01,0x2a]))) { width = bytes.readUInt16LE(26) & 0x3fff; height = bytes.readUInt16LE(28) & 0x3fff; }
    else fail('IMAGE_STRUCTURE_INVALID');
  } else if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) {
    mime = 'image/jpeg'; let offset = 2;
    while (offset < bytes.length - 2) {
      if (bytes[offset] !== 0xff) fail('IMAGE_STRUCTURE_INVALID'); while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++]; if (marker === 0xda) break; if ([0xd8,0xd9,0x01].includes(marker) || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) fail('IMAGE_STRUCTURE_INVALID'); const length = bytes.readUInt16BE(offset); if (length < 2 || offset + length > bytes.length) fail('IMAGE_STRUCTURE_INVALID');
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) { if (length < 8) fail('IMAGE_STRUCTURE_INVALID'); height = bytes.readUInt16BE(offset + 3); width = bytes.readUInt16BE(offset + 5); }
      offset += length;
    }
    if (!width || !height) fail('IMAGE_STRUCTURE_INVALID');
  } else fail('IMAGE_MAGIC_REJECTED');
  if (declaredMime && declaredMime !== mime) fail('IMAGE_MIME_MISMATCH');
  return { kind: 'image', mime, ...dimensions(width, height), size: bytes.length, sha256: sha(bytes) };
}
export function normalizeAttachment(attachment) {
  const parts = String(attachment?.path || '').split('/');
  if (parts.length !== 3 || parts[0] !== 'inputs' || parts[1] !== 'uploads' || !parts[2] || ['.','..'].includes(parts[2]) || /[\\\0:]/.test(parts[2])) fail('ATTACHMENT_PATH_REJECTED');
  if (attachment.kind === 'image' || attachment.bytes || attachment.base64Content !== undefined) {
    let bytes = attachment.bytes;
    if (!bytes) { if (typeof attachment.base64Content !== 'string') fail('IMAGE_ENCODING_INVALID'); if (attachment.base64Content.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) fail('IMAGE_SIZE_REJECTED'); if (!/^[A-Za-z0-9+/]*={0,2}$/.test(attachment.base64Content)) fail('IMAGE_ENCODING_INVALID'); bytes = Buffer.from(attachment.base64Content, 'base64'); if (bytes.toString('base64') !== attachment.base64Content) fail('IMAGE_ENCODING_INVALID'); }
    const metadata = validateImage(bytes, attachment.mime);
    if (metadata.sha256 !== attachment.sha256) fail('ATTACHMENT_CHANGED');
    return { ...metadata, path: attachment.path, bytes: Buffer.from(bytes) };
  }
  if (typeof attachment.content !== 'string' || Buffer.byteLength(attachment.content) > 256 * 1024 || sha(attachment.content) !== attachment.sha256) fail('ATTACHMENT_CHANGED');
  return { kind: 'text', path: attachment.path, content: attachment.content, bytes: Buffer.from(attachment.content), sha256: attachment.sha256, size: Buffer.byteLength(attachment.content) };
}
export function normalizeAttachments(attachments) {
  if (!Array.isArray(attachments) || attachments.length > 4) fail('ATTACHMENT_LIMIT');
  const result = attachments.map(normalizeAttachment); if (new Set(result.map((item) => item.path)).size !== result.length) fail('ATTACHMENT_DUPLICATE'); return result;
}
export function verifiedImageCapability(model, metadata) {
  const record = metadata?.[model];
  return record?.modelId === model && record.verified === true && ['official-provider-metadata','live-capability-test'].includes(record.source) && typeof record.evidenceId === 'string' && record.evidenceId.length > 0 && Array.isArray(record.inputs) && record.inputs.includes('image');
}
