export const sample = {
  resourceSpans: [
    {
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'example-agent' } }] },
      scopeSpans: [
        {
          scope: { name: 'example' },
          spans: [
            {
              traceId: 'TRACE_ID',
              spanId: 'SPAN_ID',
              name: 'chat example',
              attributes: [
                { key: 'gen_ai.operation.name', value: { stringValue: 'chat' } },
                {
                  key: 'gen_ai.input.messages',
                  value: { stringValue: JSON.stringify([{ role: 'user', content: 'Hello!' }]) },
                },
                {
                  key: 'gen_ai.output.messages',
                  value: { stringValue: JSON.stringify([{ role: 'assistant', content: 'Hi, how can I help?' }]) },
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};
