import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakeEnv: Record<string, unknown> = {};
vi.mock('../../src/config/env.js', () => ({ env: fakeEnv }));

async function load(env: Record<string, unknown>) {
  vi.resetModules();
  for (const k of Object.keys(fakeEnv)) delete fakeEnv[k];
  Object.assign(fakeEnv, env);
  return import('../../src/agent/llm.js');
}

describe('Genie model fallback chain', () => {
  beforeEach(() => vi.useRealTimers());

  it('on Groq, falls back to the smaller Groq model first (its own rate limits), then Google', async () => {
    const llm = await load({ LLM_PROVIDER: 'groq', GROQ_API_KEY: 'g', GOOGLE_GENERATIVE_AI_API_KEY: 'x' });
    expect(llm.getModel().modelId).toBe('openai/gpt-oss-120b');
    expect(llm.getFallbackModels().map((h) => `${h.provider}:${h.modelId}`)).toEqual(['groq:openai/gpt-oss-20b', 'google:gemini-3.5-flash-lite']);
  });

  it('with only a Groq key there is still a fallback', async () => {
    const llm = await load({ LLM_PROVIDER: 'groq', GROQ_API_KEY: 'g' });
    expect(llm.getFallbackModels().map((h) => h.modelId)).toEqual(['openai/gpt-oss-20b']);
  });

  it('does not list the primary model as its own fallback', async () => {
    const llm = await load({ LLM_PROVIDER: 'groq', LLM_MODEL: 'openai/gpt-oss-20b', GROQ_API_KEY: 'g' });
    expect(llm.getFallbackModels()).toEqual([]);
  });

  it('on Google, falls back to both Groq models when a Groq key is set', async () => {
    const llm = await load({ LLM_PROVIDER: 'google', GROQ_API_KEY: 'g', GOOGLE_GENERATIVE_AI_API_KEY: 'x' });
    expect(llm.getFallbackModels().map((h) => h.modelId)).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
  });

  it("cools a rate-limited model down for the provider's stated wait, per model", async () => {
    vi.useFakeTimers();
    const llm = await load({ LLM_PROVIDER: 'groq', GROQ_API_KEY: 'g' });
    llm.noteLimited('openai/gpt-oss-120b', 'Rate limit reached for model openai/gpt-oss-120b. Please try again in 41.5s.');
    expect(llm.coolingDown('openai/gpt-oss-120b')).toBe(true);
    expect(llm.coolingDown('openai/gpt-oss-20b')).toBe(false);
    vi.advanceTimersByTime(42_000);
    expect(llm.coolingDown('openai/gpt-oss-120b')).toBe(false);
  });

  it('caps a daily-limit wait at 30 minutes', async () => {
    vi.useFakeTimers();
    const llm = await load({ LLM_PROVIDER: 'groq', GROQ_API_KEY: 'g' });
    llm.noteLimited('openai/gpt-oss-120b', 'requests per day (RPD): Limit 100. Please try again in 4h48m0s.');
    vi.advanceTimersByTime(29 * 60_000);
    expect(llm.coolingDown('openai/gpt-oss-120b')).toBe(true);
    vi.advanceTimersByTime(2 * 60_000);
    expect(llm.coolingDown('openai/gpt-oss-120b')).toBe(false);
  });
});
