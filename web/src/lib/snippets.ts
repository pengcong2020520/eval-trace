// All examples send the JSON form of OTLP. Never interpolate a real key.
const sample = {
  resourceSpans: [{
    resource:{attributes:[{key:'service.name',value:{stringValue:'example-agent'}}]},
    scopeSpans: [{scope:{name:'example'},spans:[{
      traceId:'TRACE_ID',spanId:'SPAN_ID',name:'chat example',
      attributes:[
        {key:'gen_ai.operation.name',value:{stringValue:'chat'}},
        {key:'gen_ai.input.messages',value:{stringValue:JSON.stringify([{role:'user',content:'Hello!'}])}},
        {key:'gen_ai.output.messages',value:{stringValue:JSON.stringify([{role:'assistant',content:'Hi, how can I help?'}])}},
      ],
    }]}],
  }],
};
export function snippets(origin:string) {
  const url=origin+'/v1/traces';
  const json=JSON.stringify(sample);
  const ts=json.replace('"TRACE_ID"',"randomBytes(16).toString('hex')").replace('"SPAN_ID"',"randomBytes(8).toString('hex')");
  const py=json.replace('"TRACE_ID"','secrets.token_hex(16)').replace('"SPAN_ID"','secrets.token_hex(8)');
  const shell=json.replace('TRACE_ID',"'\"$(openssl rand -hex 16)\"'").replace('SPAN_ID',"'\"$(openssl rand -hex 8)\"'");
  return {
    curl:[
      "curl --fail-with-body '"+url+"' \\",
      '  -H "Authorization: Bearer $EVAL_TRACE_KEY" \\',
      "  -H 'Content-Type: application/json' \\",
      "  --data-binary '"+shell+"'",
    ].join('\n'),
    Python:[
      'import json, os, secrets, urllib.request',
      'payload = '+py,
      'req = urllib.request.Request("'+url+'",',
      '    data=json.dumps(payload).encode(),',
      '    headers={"Authorization": "Bearer " + os.environ["EVAL_TRACE_KEY"],',
      '             "Content-Type": "application/json"})',
      'with urllib.request.urlopen(req, timeout=15) as result:',
      '    print(result.read().decode())',
    ].join('\n'),
    TypeScript:[
      "import { randomBytes } from 'node:crypto';",
      'const payload = '+ts+';',
      "const res = await fetch('"+url+"', {",
      "  method: 'POST', body: JSON.stringify(payload),",
      "  headers: { 'Content-Type': 'application/json',",
      "    Authorization: 'Bearer ' + process.env.EVAL_TRACE_KEY },",
      "  redirect: 'error', signal: AbortSignal.timeout(15000)",
      '});',
      'if (!res.ok) throw new Error(await res.text());',
      'console.log(await res.json());',
    ].join('\n'),
  };
}
