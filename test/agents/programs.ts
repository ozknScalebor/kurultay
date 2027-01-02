/**
 * Is the real agent program there to be tested? The two of the package come from `node scripts/fetch-agents.mjs`; Claude
 * Code is the one of the computer (npm install -g @anthropic-ai/claude-code, or KURULTAY_CLAUDE_PATH names it).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENTS, type AgentId } from '../../src/agents/specs.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
export const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(ROOT, 'vendor', 'agents');

/** why the tests of an agent are skipped; false: it is there */
export function missing(id: AgentId): string | false {
  const { title, bin, program } = AGENTS[id];
  if (program) return program() ? false : `${title} is not on this computer – npm install -g @anthropic-ai/claude-code, or KURULTAY_CLAUDE_PATH`;
  try {
    if (existsSync(join(agentsDir, id, bin()))) return false;
  } catch {
    /* not for this computer */
  }
  return `${title} is not installed – run: node scripts/fetch-agents.mjs ${id}`;
}

/** the end of the message that asks for a summary of the conversation: OpenCode's, and Claude Code's (Qwen Code asks with a system prompt of its own) */
export const SUMMARY_ASKED = /Return only the structured summary in the requested format\.|did not fill in the required summary template\.|Your task is to create a detailed summary of/;

/** the same step in each agent's words */
export const CALLS: Record<AgentId, {
  read(path: string): { name: string; args: Record<string, unknown> };
  write(path: string, content: string): { name: string; args: Record<string, unknown> };
  edit(path: string, from: string, to: string): { name: string; args: Record<string, unknown> };
  run(command: string): { name: string; args: Record<string, unknown> };
}> = {
  opencode: {
    read: (path) => ({ name: 'read', args: { path } }),
    write: (path, content) => ({ name: 'write', args: { path, content } }),
    edit: (path, oldString, newString) => ({ name: 'edit', args: { path, oldString, newString } }),
    run: (command) => ({ name: 'shell', args: { command, description: 'a step' } }),
  },
  qwen: {
    read: (file_path) => ({ name: 'read_file', args: { file_path } }),
    write: (file_path, content) => ({ name: 'write_file', args: { file_path, content } }),
    edit: (file_path, old_string, new_string) => ({ name: 'edit', args: { file_path, old_string, new_string } }),
    run: (command) => ({ name: 'run_shell_command', args: { command, description: 'a step', is_background: false } }),
  },
  claude: {
    read: (file_path) => ({ name: 'Read', args: { file_path } }),
    write: (file_path, content) => ({ name: 'Write', args: { file_path, content } }),
    edit: (file_path, old_string, new_string) => ({ name: 'Edit', args: { file_path, old_string, new_string } }),
    run: (command) => ({ name: 'Bash', args: { command, description: 'a step' } }),
  },
};
