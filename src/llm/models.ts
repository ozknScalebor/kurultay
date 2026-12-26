import { existsSync, readFileSync } from 'node:fs';
import type { Role } from '../config.js';
import type { Blindness } from './images.js';
import { knownContextWindow } from './known-windows.js';

/** What we know about a single model on a single endpoint (filled by the probe). */
export interface ModelCapabilities {
  key: string; // model@endpoint
  model: string;
  endpoint: string;
  reachable: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  nativeTools: boolean;
  jsonMode: boolean;
  /** it sees pictures (the test showed it one); undefined = not known yet */
  images?: boolean;
  /** … and why it is taken for one that does not */
  blind?: Blindness;
  /** response_format json_schema (constrained decoding) works; undefined = not known yet */
  jsonSchema?: boolean;
  streaming: boolean;
  /** emits <think> / reasoning_content */
  thinking: boolean;
  ttftMs: number;
  tokensPerSec: number;
  /** best sustained parallel requests for the endpoint */
  maxConcurrency: number;
  /** aggregate tok/s at maxConcurrency */
  aggregateTokensPerSec: number;
  /** 0..1 – fraction of mini benchmark tasks passed */
  codingScore: number;
  /** 0..1 – edit accuracy with the best edit format */
  editScore: number;
  /** edit format that worked best for this model (probe); undefined = not measured */
  editFormat?: 'tool' | 'search_replace' | 'whole';
  /** 0..1 per measured edit format */
  editScores?: Partial<Record<'tool' | 'search_replace' | 'whole', number>>;
  /** 0..1 – instruction / JSON following */
  instructionScore: number;
  /** 0..1 per role, derived from the above */
  roleScores: Record<Role, number>;
  probedAt: string;
  /** how long the probe of this model took */
  probeSeconds?: number;
  notes: string[];
}

export interface CapabilitiesFile {
  version: 1;
  generatedAt: string;
  models: ModelCapabilities[];
}

export function defaultCapabilities(model: string, endpoint: string): ModelCapabilities {
  const known = knownContextWindow(model);
  return {
    key: `${model}@${endpoint}`,
    model,
    endpoint,
    reachable: true,
    contextWindow: known ?? 32_768,
    // a family whose window is published writes as much as a probed model of it (a quarter of the
    // window, up to 16k): 4096 cuts an agent's edit of a long file in the middle. An unknown model's
    // window is a guess – it may run less – so its answers stay short until it is probed.
    maxOutputTokens: known ? Math.max(4096, Math.min(16_384, Math.floor(known / 4))) : 4096,
    nativeTools: true,
    jsonMode: false,
    streaming: true,
    thinking: false,
    ttftMs: 0,
    tokensPerSec: 0,
    maxConcurrency: 2,
    aggregateTokensPerSec: 0,
    codingScore: 0.5,
    editScore: 0.5,
    instructionScore: 0.5,
    roleScores: { planner: 0.5, coder: 0.5, summarizer: 0.5, reviewer: 0.5, judge: 0.5, fast: 0.5 },
    probedAt: '',
    notes: ['not probed – default values'],
  };
}

/** Turn raw measurements into per-role suitability scores (0..1). */
export function computeRoleScores(c: Pick<ModelCapabilities, 'contextWindow' | 'nativeTools' | 'tokensPerSec' | 'codingScore' | 'editScore' | 'instructionScore' | 'thinking'> & { streaming?: boolean }, fleetMaxTps: number): Record<Role, number> {
  const ctx = Math.min(1, Math.log2(Math.max(4096, c.contextWindow) / 4096) / Math.log2(262_144 / 4096)); // 4k→0, 256k→1
  const speed = fleetMaxTps > 0 ? Math.min(1, c.tokensPerSec / fleetMaxTps) : 0.5;
  const tools = c.nativeTools ? 1 : 0.6; // prompt-based fallback still works
  const think = c.thinking ? 1 : 0.7;
  // a model that answered "PONG" but could not produce a streamed answer in the speed test
  // (overloaded free tier, broken server) is ranked last everywhere instead of holding a role
  const broken = c.streaming === false && !(c.tokensPerSec > 0) ? 0.3 : 1;
  const clamp = (x: number) => Math.round(Math.max(0, Math.min(1, x * broken)) * 1000) / 1000;
  return {
    planner: clamp(0.45 * c.codingScore + 0.25 * c.instructionScore + 0.15 * ctx + 0.15 * think),
    coder: clamp(0.45 * c.codingScore + 0.3 * c.editScore + 0.15 * tools + 0.1 * speed),
    summarizer: clamp(0.35 * c.instructionScore + 0.35 * speed + 0.3 * ctx),
    reviewer: clamp(0.5 * c.codingScore + 0.3 * c.instructionScore + 0.2 * ctx),
    judge: clamp(0.45 * c.codingScore + 0.4 * c.instructionScore + 0.15 * think),
    fast: clamp(0.7 * speed + 0.3 * c.instructionScore),
  };
}

export function readCapabilitiesFile(path: string): CapabilitiesFile | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const f = JSON.parse(readFileSync(path, 'utf8')) as CapabilitiesFile;
    if (f.version === 1 && Array.isArray(f.models)) return f;
  } catch {
    /* ignore corrupt file – probe will rewrite it */
  }
  return undefined;
}

/** embedding, reranker and speech models: they cannot chat */
export const NON_CHAT_MODEL = /embed|rerank|bge-|\be5-|nomic-embed|gte-|minilm|whisper|tts/i;
