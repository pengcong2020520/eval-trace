export const DEFAULT_MODEL = 'deepseek-v4.1-flash';
export const FREE_MODEL = 'subq-savant-1.4-free';

// Check the provider's current catalogue before using the free route, without a
// fallback to the default model if the listing or either price changes.
export async function selectModel(name = DEFAULT_MODEL, key, fetchImpl = fetch) {
  if (name === DEFAULT_MODEL) return name;
  if (name !== FREE_MODEL) throw new Error('ACQUISITION_MODEL_UNSUPPORTED');
  const response = await fetchImpl('https://opencode.ai/inference/go/openai/v1/models',{
    headers:{authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(15000)
  });
  const matches = response.ok && (await response.json()).data?.filter(row => row.id === name);
  const model = matches?.length === 1 && matches[0];
  if (model?.cost?.text?.input?.price !== 0 || model.cost.text.output?.price !== 0 ||
      model.go?.training !== false || !model.api?.responses) throw new Error('ACQUISITION_FREE_MODEL_UNAVAILABLE');
  return name;
}
