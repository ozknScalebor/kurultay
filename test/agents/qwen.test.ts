import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { agentContract } from './contract.js';
import { agentFiles } from './files.js';
import { agentIdleResume } from './idle-resume.js';
import { agentLookUps } from './look-ups.js';
import { agentSmallWindow } from './small-window.js';
import { agentWindow } from './window.js';
import { agentJiraGuard } from './jira-guard.js';

agentContract('qwen', {
  // Kurultay turns its tool_search off: MCP tools go to the model directly
  mcp: true,
  modelSwitch: true,
  // in a session and the Jira work; a review has every tool at hand
  searchedTools: true,
  // (its first request has to fit a window of 16K)
  reviewTools: ['read_file', 'grep_search', 'glob', 'zoom_image', 'read_mcp_resource', 'mcp__kurultay__review_comment'],
  // its ask_user_question: a request to allow it, the questions beside it
  questions: true,
  // its follow-up suggestions after each turn, its managed auto-memory (notes and their "dream")
  sideRequests: /\[SUGGESTION MODE|managed memory extraction|managed auto-memory|managed memory entr/i,
  fenceHosts: [],
});

agentIdleResume('qwen');
agentJiraGuard('qwen');
agentWindow('qwen');
agentSmallWindow('qwen');
agentFiles('qwen');
agentLookUps('qwen');

// Windows only (specs.ts): the switch is not a documented one, so a new version of the agent must not lose it unseen
const chunks = join(process.env.KURULTAY_AGENTS_DIR || fileURLToPath(new URL('../../../vendor/agents', import.meta.url)), 'qwen', 'node_modules', '@qwen-code', 'qwen-code', 'chunks');
it('Qwen Code still knows the switch that keeps it from ending other programs when it closes', { skip: existsSync(chunks) ? false : 'not installed' }, () => {
  assert.ok(readdirSync(chunks).some((f) => f.endsWith('.js') && /process\.env(?:\.QWEN_SERVE_NO_MCP_POOL|\["QWEN_SERVE_NO_MCP_POOL"\])\s*===\s*"1"/.test(readFileSync(join(chunks, f), 'utf8'))));
});
