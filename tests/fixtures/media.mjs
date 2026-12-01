import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
function crc32(bytes) { let crc=0xffffffff; for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0; }
function chunk(kind,bytes) { const output=Buffer.alloc(bytes.length+12);output.writeUInt32BE(bytes.length);output.write(kind,4,'ascii');bytes.copy(output,8);output.writeUInt32BE(crc32(output.subarray(4,-4)),output.length-4);return output; }
export function png(width=2,height=2) { const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;const pixels=Buffer.alloc((width*3+1)*height);for(let y=0;y<height;y++)for(let x=0;x<width;x++)pixels[(width*3+1)*y+1+x*3]=255;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]); }
export function imageAttachment(bytes=png(),name='red.png') { return {path:`inputs/uploads/${name}`,kind:'image',mime:'image/png',base64Content:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')}; }
export const visionMetadata = (model) => ({[model]:{modelId:model,inputs:['text','image'],verified:true,source:'live-capability-test',evidenceId:'handwritten-native-protocol-fixture'}});
