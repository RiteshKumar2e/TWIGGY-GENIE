/** Kept free of imports so the eval runner can use it without loading the server environment. */

/**
 * USD per 1M tokens (input, output), from the providers' public pricing pages.
 * Used only for the *estimated* cost in evaluation reports; unknown models report null.
 */
export const PRICING_USD_PER_M: Record<string, { input: number; output: number }> = {
  'openai/gpt-oss-120b': { input: 0.15, output: 0.6 },
  'openai/gpt-oss-20b': { input: 0.075, output: 0.3 },
  'llama-3.3-70b-versatile': { input: 0.59, output: 0.79 },
  'moonshotai/kimi-k2-instruct': { input: 1.0, output: 3.0 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-2.5-pro': { input: 1.25, output: 10 },
};

export function estimateCostUsd(modelId: string, inputTokens: number, outputTokens: number): number | null {
  const p = PRICING_USD_PER_M[modelId];
  if (!p) return null;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}
