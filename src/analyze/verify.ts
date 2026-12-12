import type { VerifyConfig } from '../config.js';
import { detectPipelineVerify } from './pipeline.js';
import { detectBuildSystem } from './build-files.js';

export interface VerifyStep {
  name: 'build' | 'test' | 'lint';
  command: string;
  ok: boolean;
  code: number | null;
  timedOut: boolean;
  output: string;
  ms: number;
}

export interface VerifyResult {
  /** no commands configured */
  skipped: boolean;
  ok: boolean;
  /** 0..1 */
  score: number;
  steps: VerifyStep[];
  /** why the build/test step was skipped although commands exist (the build cannot run here) */
  note?: string;
  /** the build failed with the first commands and passed with other ones (verify.alternatives): which */
  fallback?: { from: string; to: string };
}

/** Verification commands for `kurultay init`: the CI pipeline's, else the project's build system. */
export function detectVerifyCommands(root: string): VerifyConfig {
  const p = detectPipelineVerify(root);
  if (p && (p.build || p.test)) return { build: p.build, test: p.test, lint: '' };
  const d = detectBuildSystem(root);
  return { build: d?.build ?? '', test: d?.test ?? '', lint: '' };
}
