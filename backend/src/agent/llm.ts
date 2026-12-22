import type { LanguageModel } from 'ai';
import { createGroq } from '@ai-sdk/groq';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

/** Provider abstraction: Genie only ever sees an AI SDK LanguageModel. */
export interface ModelHandle {
  provider: 'groq' | 'google';
  modelId: string;
  model: LanguageModel;
}

const DEFAULT_MODEL: Record<'groq' | 'google', string> = {
  groq: 'openai/gpt-oss-120b',
  google: 'gemini-3.5-flash-lite',
};

/**
 * USD per 1M tokens (input, output), from the providers' public pricing pages.
 * Used only for the *estimated* cost in evaluation reports; unknown models report null.
 */
const PRICING_USD_PER_M: Record<string, { input: number; output: number }> = {
  'openai/gpt-oss-120b': { input: 0.15, output: 0.6 },
  'openai/gpt-oss-20b': { input: 0.075, output: 0.3 },
  'llama-3.3-70b-versatile': { input: 0.59, output: 0.79 },
  'moonshotai/kimi-k2-instruct': { input: 1.0, output: 3.0 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
  'gemini-2.5-pro': { input: 1.25, output: 10 },
};

export function estimateCostUsd(modelId: string, inputTokens: number, outputTokens: number): number | null {
  const p = PRICING_USD_PER_M[modelId];
  if (!p) return null;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}

let cached: ModelHandle | null = null;

export function getModel(): ModelHandle {
  if (cached) return cached;
  const provider = env.LLM_PROVIDER;
  const modelId = env.LLM_MODEL ?? DEFAULT_MODEL[provider];
  if (provider === 'groq') {
    if (!env.GROQ_API_KEY) throw new AppError('SERVICE_UNAVAILABLE', 'Genie is not configured: GROQ_API_KEY is missing.');
    cached = { provider, modelId, model: createGroq({ apiKey: env.GROQ_API_KEY })(modelId) };
  } else {
    if (!env.GOOGLE_GENERATIVE_AI_API_KEY) throw new AppError('SERVICE_UNAVAILABLE', 'Genie is not configured: GOOGLE_GENERATIVE_AI_API_KEY is missing.');
    cached = { provider, modelId, model: createGoogleGenerativeAI({ apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY })(modelId) };
  }
  return cached;
}

let fallbackCached: ModelHandle | null | undefined;

/**
 * The other provider, used once when the primary is rate-limited or down.
 * Returns null when its key is not set, so a single-provider deployment works unchanged.
 */
export function getFallbackModel(): ModelHandle | null {
  if (fallbackCached !== undefined) return fallbackCached;
  const primary = env.LLM_PROVIDER;
  if (primary === 'groq' && env.GOOGLE_GENERATIVE_AI_API_KEY) {
    const modelId = DEFAULT_MODEL.google;
    fallbackCached = { provider: 'google', modelId, model: createGoogleGenerativeAI({ apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY })(modelId) };
  } else if (primary === 'google' && env.GROQ_API_KEY) {
    const modelId = DEFAULT_MODEL.groq;
    fallbackCached = { provider: 'groq', modelId, model: createGroq({ apiKey: env.GROQ_API_KEY })(modelId) };
  } else {
    fallbackCached = null;
  }
  return fallbackCached;
}

// When the primary provider reports a rate limit (Groq's free tier has a daily token cap), later
// turns go straight to the fallback until the provider's own "try again in …" time has passed.
let primaryCoolUntil = 0;

export function notePrimaryLimited(errorMessage: string): void {
  const m = /try again in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i.exec(errorMessage);
  const ms = m && (m[1] || m[2] || m[3]) ? ((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 1000 : 60_000;
  primaryCoolUntil = Date.now() + Math.min(Math.max(ms, 10_000), 30 * 60_000);
}

export function primaryCoolingDown(): boolean {
  return Date.now() < primaryCoolUntil;
}
