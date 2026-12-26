// An opt-in, per-request recorder for agents using the JSON trace endpoint.
// No global "current span", raw prompts, provider headers or background uploads.
import { randomBytes } from 'node:crypto';
import {linkedInput,validateLineage} from './lineage.mjs';
import { performance } from 'node:perf_hooks';

const id = size => randomBytes(size).toString('hex');
const now = () => performance.timeOrigin + performance.now();

export function startRequest({
  traceId = id(16), spanId = id(8), sessionId, businessTaskId, trigger = 'user',
  position = 1, previous, name, input, startMs = now(), ...options
}) {
  const request = { version: 1, businessTaskId, position, trigger, receiptRequired:options.receiptRequired };
  if(options.lineage!=null&&options.lineage!=='strict')throw Error('INVALID_LINEAGE');
  const root = { traceId, spanId, sessionId, name, input, startMs, kind: 'agent' };
  const spans = [root], ids = new Set([spanId]);
  let closed = false;
  function active() {
    if (closed) throw new Error('REQUEST_ALREADY_CLOSED');
  }
  for (const key of ['agentId','agentHash','agentVersion','environment']) {
    if (options[key] != null) root[key] = options[key];
  }
  if (previous) {
    root.parentTraceId = previous.traceId;
    root.links = [{ traceId: previous.traceId, spanId: previous.spanId,
      attributes: { relation: previous.relation ?? 'follows' } }];
  }

  function record(stage, { parentSpanId = root.spanId, spanId = id(8), attributes, from, ...data } = {}) {
    active();
    if (!ids.has(parentSpanId) || ids.has(spanId)) throw new Error('INVALID_REQUEST_TREE');
    if(from!==undefined)data.input=linkedInput(stage,data.input,from,spans);
    ids.add(spanId);
    const span = { name: stage, ...data, traceId, spanId, parentSpanId,
      attributes: { ...attributes, stage, sequence: spans.length } };
    spans.push(span);
    return span;
  }

  // The caller explicitly supplies a projection of the result, never the entire
  // tool/provider response. Both synchronous and asynchronous calls are supported.
  function observe(stage, fields, run, project = () => null) {
    const span = record(stage, { ...fields, startMs: now() });
    function success(value) {
      span.endMs = now();
      span.output = project(value);
      span.status = 'OK';
      return value;
    }
    function failure(error) {
      span.status = 'ERROR';
      span.endMs = now();
      span.errorCode = /^[A-Z][A-Z0-9_]{1,63}$/.test(error?.code) ? error.code : 'CALL_FAILED';
      throw error;
    }
    try {
      const result = run(span.spanId);
      return result?.then ? Promise.resolve(result).then(success).catch(failure) : success(result);
    } catch (error) { return failure(error); }
  }
  function finish({ output, status = 'OK', errorCode, endMs = now(), metadata, tags, total, evaluation } = {}) {
    active();
    if (spans.some(s => s !== root && s.startMs != null && s.endMs == null && s.elapsedMs == null))
      throw new Error('REQUEST_STILL_RUNNING');
    // Knowledge pipelines require explicit edges. Plain event-only callers
    // keep their existing contract unless strict validation is requested.
    const stages=new Set(spans.slice(1).map(s=>s.attributes.stage));
    if(options.lineage==='strict'||stages.has('select')&&stages.has('context')){
      request.lineage='strict';
      if(!validateLineage(spans.slice(1),output))throw Error('INVALID_LINEAGE');
    }
    closed = true;
    Object.assign(root, { endMs, output, status, errorCode, tags,
      metadata: { ...metadata, requestTrace: { ...request, total, evaluation } } });
    return { traceId, spans: structuredClone(spans) };
  }
  return { traceId, spanId, record, observe, finish };
}
