import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, rm, readFile, writeFile, symlink, link } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { validateImage, normalizeAttachments, verifiedImageCapability, MAX_IMAGE_BYTES } from '../app/runtime/media.mjs';
import { loadVersionedCatalogue, assertTrustedCatalogue } from '../app/agents/catalogue.mjs';
import { png, imageAttachment, visionMetadata } from './fixtures/media.mjs';

test('image inputs bind real PNG structure, dimensions, MIME and immutable SHA',()=>{
  const bytes=png(), attachment=imageAttachment(bytes), image=validateImage(bytes,'image/png');
  assert.equal(image.width,2);assert.equal(image.height,2);assert.equal(image.sha256,attachment.sha256);
  assert.deepEqual(normalizeAttachments([attachment])[0].bytes,bytes);
  assert.throws(()=>validateImage(bytes,'image/jpeg'),{code:'IMAGE_MIME_MISMATCH'});
  assert.throws(()=>validateImage(Buffer.alloc(MAX_IMAGE_BYTES+1)),{code:'IMAGE_SIZE_REJECTED'});
  assert.throws(()=>validateImage(Buffer.from('not an image')),{code:'IMAGE_MAGIC_REJECTED'});
  const changed=Buffer.from(bytes);changed[23]^=1;assert.throws(()=>validateImage(changed),{code:'IMAGE_STRUCTURE_INVALID'});
  assert.throws(()=>normalizeAttachments([{...attachment,sha256:'0'.repeat(64)}]),{code:'ATTACHMENT_CHANGED'});
  assert.throws(()=>normalizeAttachments([{...attachment,base64Content:'%%%'}]),{code:'IMAGE_ENCODING_INVALID'});
  assert.throws(()=>normalizeAttachments([{...attachment,path:'inputs/uploads/../red.png'}]),{code:'ATTACHMENT_PATH_REJECTED'});
  assert.throws(()=>normalizeAttachments([attachment,attachment]),{code:'ATTACHMENT_DUPLICATE'});
  assert.throws(()=>normalizeAttachments(Array(5).fill(attachment)),{code:'ATTACHMENT_LIMIT'});
  assert.throws(()=>validateImage(png(16385,1)),{code:'IMAGE_DIMENSIONS_REJECTED'});
});
test('image capability needs a verified keyed model record',()=>{
  assert.equal(verifiedImageCapability('vision',visionMetadata('vision')),true);
  for(const metadata of [null,{vision:{inputs:['image']}},visionMetadata('other'),{vision:{...visionMetadata('vision').vision,verified:false}},{vision:{...visionMetadata('vision').vision,source:'client-request'}}]) assert.equal(verifiedImageCapability('vision',metadata),false);
});
test('complete stable and candidate bundles have reproducible distinct configuration hashes',()=>{
  const catalogue=loadVersionedCatalogue(),again=loadVersionedCatalogue();
  assert.equal(catalogue.variants[catalogue.stable].instructions,catalogue.variants[catalogue.candidate].instructions);
  assert.notEqual(catalogue.hashFor(catalogue.stable),catalogue.hashFor(catalogue.candidate));
  assert.equal(catalogue.hashFor(catalogue.stable),again.hashFor(again.stable));
  assert.equal(catalogue.byHash(catalogue.hashFor(catalogue.candidate)).version,'2.1.0');
  assert.throws(()=>assertTrustedCatalogue(JSON.parse(JSON.stringify(catalogue))),{code:'CATALOGUE_INVALID'});
  assert.throws(()=>catalogue.variants[catalogue.stable].config.scenes.fast.maxOutputTokens=999);
});
test('bundle path traversal, symlinks, hardlinks and privilege escalation are rejected',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'media-catalogue-'));
  try {
    await cp(new URL('../app/agents/',import.meta.url),root,{recursive:true});
    const file=path.join(root,'doc-architect@1.0.0/agent.json'),original=await readFile(file,'utf8');
    for(const mutate of [b=>b.role='../../role.md',b=>b.execution.nativeShell=true,b=>b.scenes.fast.maxOutputTokens=0]) {const bundle=JSON.parse(original);mutate(bundle);await writeFile(file,JSON.stringify(bundle));assert.throws(()=>loadVersionedCatalogue({root}),{code:'CATALOGUE_INVALID'});}
    await writeFile(file,original);
    const role=path.join(root,'doc-architect@1.0.0/role.md'),source=await readFile(role);await rm(role);await symlink('../doc-architect@2.1.0/role.md',role);assert.throws(()=>loadVersionedCatalogue({root}),{code:'CATALOGUE_INVALID'});
    await rm(role);await writeFile(role,source);await link(role,path.join(root,'duplicate.md'));assert.throws(()=>loadVersionedCatalogue({root}),{code:'CATALOGUE_INVALID'});
  } finally {await rm(root,{recursive:true,force:true});}
});
