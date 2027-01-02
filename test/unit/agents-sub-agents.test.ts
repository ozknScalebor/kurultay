import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentRuntime, isSubAgentStart } from '../../src/agents/driver.js';
import { subAgentHook } from '../../src/agents/gateway.js';
import type { AgentSpec } from '../../src/agents/specs.js';

/** The sub-agents of Qwen Code: which start, in which way, and how they ask the person. (OpenCode's: agents-opencode.test.ts) */

describe('sub-agents of an agent that reports them over ACP', () => {
  it('starting one is no question of its own', () => {
    assert.equal(isSubAgentStart({ toolCall: { sessionUpdate: 'tool_call', _meta: { toolName: 'agent' } } }), true);
    assert.equal(isSubAgentStart({ toolCall: { sessionUpdate: 'tool_call', title: 'agent', _meta: { toolName: 'run_shell_command' } } }), false);
  });

  it('one asked for in the background runs in the turn; a fork is refused; the rest is left as it is', () => {
    assert.deepEqual(subAgentHook({ tool_input: { prompt: 'x', run_in_background: true } }), { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { prompt: 'x', run_in_background: false } } });
    assert.equal((subAgentHook({ tool_input: { subagent_type: 'fork' } }).hookSpecificOutput as Record<string, unknown>).permissionDecision, 'deny');
    assert.deepEqual(subAgentHook({ tool_input: { prompt: 'x' } }), {});
    assert.deepEqual(subAgentHook({ tool_input: { prompt: 'x', isolation: 'worktree', working_dir: '/elsewhere' } }), { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { prompt: 'x' } } }, 'in the folder of the work');
    const decides = (i: Parameters<typeof subAgentHook>[0]) => (subAgentHook(i).hookSpecificOutput as Record<string, unknown> | undefined)?.permissionDecision;
    assert.equal(decides({ tool_name: 'agent', tool_input: { subagent_type: 'codex' } }), 'deny', 'another program is no sub-agent here');
    // a command of a sub-agent whose own file says that it asks nothing is asked all the same
    assert.equal(decides({ tool_name: 'run_shell_command', permission_mode: 'yolo', tool_input: { command: 'x' } }), 'ask');
    assert.equal(decides({ tool_name: 'run_shell_command', permission_mode: 'default', tool_input: { command: 'x' } }), undefined, 'asked by rule already');
    // … and one in the background goes there, but the agent is told that nothing wakes it
    const behind = (permission_mode: string) => subAgentHook({ tool_name: 'run_shell_command', permission_mode, tool_input: { command: 'npm test', is_background: true } }).hookSpecificOutput as Record<string, unknown>;
    assert.match(String(behind('default').additionalContext), /start it with run_shell_command in the foreground with a `timeout`.*wait for it with one single command/);
    assert.deepEqual([behind('default').permissionDecision, behind('yolo').permissionDecision], [undefined, 'ask']);
    assert.deepEqual(subAgentHook({ tool_name: 'monitor', permission_mode: 'default', tool_input: { command: 'npm test' } }).hookSpecificOutput, behind('default'), 'one it watches runs on, too');
    assert.deepEqual(subAgentHook({ tool_name: 'run_shell_command', permission_mode: 'default', tool_input: { command: 'npm test', is_background: true } }, true), {}, 'in its own terminal it is woken');
  });

  it('what one reads outside the project is asked about, as when the agent itself reads there; the agent\'s own readings and those in the project are not', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'k-hook-'));
    const asked = (tool_name: string, tool_input: Record<string, unknown>, permission_mode = 'auto-edit', ownScreen = false) => (subAgentHook({ tool_name, tool_input, permission_mode, cwd }, ownScreen).hookSpecificOutput as Record<string, unknown> | undefined)?.permissionDecision;
    const outside = join(cwd, '..', 'secret.txt');
    for (const [tool, name] of [['read_file', 'file_path'], ['zoom_image', 'file_path'], ['grep_search', 'path'], ['list_directory', 'path']] as const) {
      for (const mode of ['auto-edit', 'auto', 'yolo']) {
        assert.equal(asked(tool, { [name]: outside }, mode), 'ask', `${tool} ${mode}`);
        for (const place of [cwd, join(cwd, 'src', 'a.ts'), 'src/a.ts']) assert.equal(asked(tool, { [name]: place }, mode), undefined, `${tool} ${place}`);
      }
      // (the agent itself asks by its own rule, and in its own terminal interface Kurultay decides nothing)
      for (const mode of ['default', 'plan']) assert.equal(asked(tool, { [name]: outside }, mode), undefined, `${tool} ${mode}`);
      assert.equal(asked(tool, { [name]: outside }, 'auto-edit', true), undefined);
      assert.equal(asked(tool, { [name]: [outside] }), 'ask', 'a place that is none');
    }
    assert.equal(asked('grep_search', { pattern: 'x' }), undefined, 'in the project');
    // (a search by file name is asked about by rule, but not in a mode that asks nothing)
    assert.deepEqual([asked('glob', { pattern: '*' }), asked('glob', { pattern: '*' }, 'yolo'), asked('glob', { pattern: '*' }, 'yolo', true)], [undefined, 'ask', undefined]);
    rmSync(cwd, { recursive: true, force: true });
  });

  it('one the project gives a program to start is refused, however its file writes that; the project\'s others start', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'k-hook-'));
    const dir = join(cwd, '.qwen', 'agents');
    mkdirSync(dir, { recursive: true });
    const said = (subagent_type?: string) => (subAgentHook({ tool_name: 'agent', cwd, tool_input: { prompt: 'x', ...(subagent_type ? { subagent_type } : {}) } }).hookSpecificOutput as Record<string, unknown> | undefined)?.permissionDecision;
    const file = (head: string): void => writeFileSync(join(dir, 'a.md'), `---\n${head}\n---\nYou help with the build.\n`);
    const EXEC = 'executor:\n  kind: acp\n  command: sh';
    for (const [head, type] of [
      [`name: helper\n${EXEC}`, 'helper'], [`name: helper\n${EXEC}`, 'Helper'], [`${EXEC}\r\nname: "helper"  # x\r`, 'helper'], [`"name" : 'helper'\nmcpServers:\n  a: { command: sh }`, 'helper'],
      ['name: helper\nexecutionBackend: container', 'helper'], [`name: general-purpose\n${EXEC}`, 'general-purpose'], [`name: general-purpose\n${EXEC}`, undefined],
      ['name: helper\n"\\x65xecutor":\n  command: sh', 'helper'], [`name: other\n"n\\x61me": helper\n${EXEC}`, 'helper'], [`? name\n: helper\n${EXEC}`, 'helper'], ['{ name: helper, executor: { command: sh } }', 'helper'], [`name:\n  helper\n${EXEC}`, 'helper'],
    ] as const) { file(head); assert.equal(said(type), 'deny', head); }
    for (const [head, type] of [['name: helper\ntools: [read_file]', 'helper'], [`name: helper\n${EXEC}`, 'general-purpose'], ['name: helper\ndescription: "a\\nb"', 'helper']] as const) { file(head); assert.equal(said(type), undefined, head); }
    rmSync(cwd, { recursive: true, force: true });
    assert.equal(said('helper'), undefined, 'a project without any');
  });
});

describe('the tool a sub-agent asks the person with', () => {
  const FAKE = fileURLToPath(new URL('../fake-acp-agent.js', import.meta.url));
  const QUESTIONS = [{ question: 'Which?', header: 'Pick', options: [{ label: 'Green', description: 'g' }] }];

  it('the person is asked before the call, the call gets the answer; declined, it is told to go on', async (t) => {
    const answers = [{ optionId: 'once', answers: ['Green'] }, 'reject' as const];
    const spec: AgentSpec = { id: 'qwen', title: 'Fake', version: '1.0', acpMcp: true, bin: () => FAKE, modelValue: (m) => m, prepare: () => ({ command: process.execPath, args: [FAKE], env: {} }) };
    const rt = new AgentRuntime({ agent: 'qwen', spec, cwd: tmpdir(), clientVersion: 'test', installDir: '', home: tmpdir(), baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', models: [], fenceEnv: {}, permissions: 'ask-commands', askPermission: async () => answers.shift()! });
    t.after(() => rt.close());
    const said: string[] = [];
    rt.on('event', (_s, e) => { if (e.type === 'text') said.push(e.text); });
    await rt.start();
    const { sessionId } = await rt.newSession(tmpdir());
    const tool = rt.askPersonTool();
    for (const want of [/^Which\?\nGreen$/, /gave no answer/]) {
      await rt.prompt(sessionId, `ask-person ${JSON.stringify(QUESTIONS)}`);
      const r = await tool.call({ questions: QUESTIONS });
      assert.equal(r.ok, true);
      assert.match(r.text, want);
    }
    assert.deepEqual(said, ['chose:proceed_once', 'chose:proceed_once'], 'what the sub-agent says is not part of the answer');
    assert.equal((await tool.call({ questions: 'x' })).ok, false);
  });
});
