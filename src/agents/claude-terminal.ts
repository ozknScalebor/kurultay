/**
 * kurultay tui: Claude Code's own terminal interface, in the terminal Kurultay runs in – on the local gateway and with the
 * same settings as everywhere, but for what is the person's own business when they sit before it: it asks its questions
 * itself, "@name" is a file to send with the message, and its /rewind has what it needs.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startOf, usableVersion } from './claude-find.js';
import { clearLogs } from './claude-store.js';
import { addedPrompt, claudeEnv, claudeSettings, configDir, ofTheComputer, rulesOf, terminalArgs, mcpConfig, tempDir, type ClaudeWay } from './claude-settings.js';

/** what Kurultay lets it do without asking, in Claude Code's own words (read-only is no terminal of its own) */
const MODE: Record<ClaudeWay['permissions'], Record<string, unknown>> = {
  'read-only': { defaultMode: 'plan' },
  'ask-all': { defaultMode: 'default' },
  // (it allows some commands itself where edits are: "ask" stands above that)
  'ask-commands': { defaultMode: 'acceptEdits', ask: ['Bash', 'PowerShell'] },
  auto: { defaultMode: 'acceptEdits', allow: ['Bash', 'PowerShell'] },
};

/** resolves with its exit code */
export async function terminal(way: ClaudeWay, token: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  await usableVersion(way.bin);
  const model = way.models.find((m) => m.id === 'auto') ?? way.models[0] ?? { id: 'auto', context: 32_768, output: 4096 };
  // (no model is named with each request: /model is the person's. What a server keeps of a prompt is its own affair: with
  // this said, every start warned of it)
  const { CLAUDE_CODE_EXTRA_BODY: _model, CLAUDE_CODE_DISABLE_FILE_MENTIONS: _names, CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING: _rewind, DISABLE_PROMPT_CACHING: _cache, ...own } = claudeEnv(way, model);
  const run = join(way.home, 'run');
  for (const d of [run, configDir(way.home), tempDir(way.home)]) mkdirSync(d, { recursive: true });
  const id = randomUUID();
  const settings = claudeSettings(way, own);
  const files = { settings: join(run, `${id}.settings.json`), mcp: join(run, `${id}.mcp.json`), prompt: join(run, `${id}.rules.md`) };
  // (/model shows its maker's own models otherwise, each of them "auto" here)
  const modelPicker = { replaceBuiltInOptions: true, options: way.models.map((m) => ({ model: m.id, label: m.name ?? m.id, description: m.id === 'auto' ? 'the model Kurultay picks, and the next one when it does not answer' : `${Math.round(m.context / 1024)}K tokens` })) };
  writeFileSync(files.settings, JSON.stringify({ ...settings, modelPicker, permissions: { ...(settings.permissions as Record<string, unknown>), ...MODE[way.permissions] } }, null, 2), { mode: 0o600 });
  writeFileSync(files.mcp, JSON.stringify(mcpConfig(way.mcpServers ?? [])), { mode: 0o600 });
  writeFileSync(files.prompt, addedPrompt(rulesOf(way, process.cwd())), { mode: 0o600 });
  // (Ctrl+C is for it, not for the program that waits here)
  const stay = (): void => undefined;
  process.on('SIGINT', stay);
  try {
    return await new Promise<number>((resolve, reject) => {
      const s = startOf(way.bin, terminalArgs(way, files, id));
      const p = spawn(s.command, s.args, { stdio: 'inherit', env: { ...ofTheComputer(env), ...own, ANTHROPIC_AUTH_TOKEN: token, ...s.env } });
      p.on('error', reject);
      p.on('exit', (code) => resolve(code ?? 1));
      for (const s of ['SIGTERM', 'SIGHUP'] as const) process.once(s, () => p.kill(s));
    });
  } finally {
    process.off('SIGINT', stay);
    for (const f of Object.values(files)) rmSync(f, { force: true });
    clearLogs(way.home, id, process.cwd());
  }
}
