// Handwritten protocol fixture. This exercises the real Codex binary, not a live model.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

function specs(body) { return (body.tools || []).flatMap((tool) => tool.type === 'namespace' ? tool.tools.map((item) => ({ ...item, namespace: tool.name })) : [tool]); }
export async function nativeGateway({ delayMs = 0, broken = false, brokenAfter = null, brokenRequests = [], answerText = null, deltaFragments = null, readImagePath = null, skillName = 'spec-writer' } = {}) {
  const requests = [], errors = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push({ body, authorization: req.headers.authorization, traceparent: req.headers.traceparent, baggage: req.headers.baggage, session: req.headers['x-opencode-session'], userAgent: req.headers['user-agent'] });
      const input = body.input || [];
      let lastUser = -1;
      for (let index = 0; index < input.length; index++) if (input[index].role === 'user') lastUser = index;
      const current = input.slice(lastUser + 1), skill = specs(body).find((tool) => tool.name === 'skill_read');
      const alreadyRead = current.some((item) => item.type === 'function_call_output');
      const userText = (input[lastUser]?.content || []).filter((part) => part.type === 'input_text' || part.type === 'text').map((part) => part.text).join('\n');
      if (!skill) throw new Error('Trusted skill tool is absent from actual model inventory');
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const selectedTool = readImagePath ? specs(body).find((tool)=>tool.name==='read_file') : skill;
      const item = alreadyRead ? { type: 'message', id: randomUUID(), role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: answerText ?? `# Native protocol fixture\n500 files, SHA-256 deduplication and rollback.\n${userText.slice(0, 240)}\n`, annotations: [] }] }
        : { type: 'function_call', id: randomUUID(), call_id: randomUUID(), name: selectedTool.name, ...(selectedTool.namespace ? { namespace: selectedTool.namespace } : {}), arguments: JSON.stringify(readImagePath ? {path:readImagePath} : { skillName }), status: 'completed' };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const id = randomUUID();
      event('response.created', { response: { id, object: 'response', status: 'in_progress', output: [] } });
      event('response.output_item.added', { output_index: 0, item: item.type === 'function_call' ? { ...item, arguments: '', status: 'in_progress' } : { ...item, content: [], status: 'in_progress' } });
      if (item.type === 'function_call') {
        event('response.function_call_arguments.delta', { item_id: item.id, output_index: 0, delta: item.arguments });
        event('response.function_call_arguments.done', { item_id: item.id, output_index: 0, arguments: item.arguments });
      } else {
        const fields = { item_id: item.id, output_index: 0, content_index: 0 };
        event('response.content_part.added', { ...fields, part: { type: 'output_text', text: '', annotations: [] } });
        for (const delta of deltaFragments || [item.content[0].text]) event('response.output_text.delta', { ...fields, delta });
        event('response.output_text.done', { ...fields, text: item.content[0].text });
        event('response.content_part.done', { ...fields, part: item.content[0] });
      }
      event('response.output_item.done', { output_index: 0, item });
      if (!broken && !brokenRequests.includes(requests.length) && !(brokenAfter !== null && requests.length > brokenAfter)) event('response.completed', { response: { id, object: 'response', status: 'completed', model: body.model, output: [item], usage: { input_tokens: 1000, output_tokens: 300, total_tokens: 1300, input_tokens_details: { cached_tokens: 100 }, output_tokens_details: { reasoning_tokens: 60 } } } });
      res.end();
    } catch (error) { errors.push(error.message); if (!res.headersSent) res.writeHead(500); res.end('fixture error'); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { requests, errors, url: `http://127.0.0.1:${server.address().port}/v1`, async close() { await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }); } };
}
