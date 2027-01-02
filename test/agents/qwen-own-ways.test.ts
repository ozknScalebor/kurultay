/**
 * What Qwen Code does by itself and Kurultay has to go along with, against the real program: each of these was found by
 * reading what a new version of it had changed (0.34 to 0.36.1), and none of them is a promise of its own – the next
 * version may word or do it another way, and this says so then.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AgentEvent } from '../../src/agents/driver.js';
import type { McpStdio } from '../../src/agents/host.js';
import { STALLED_NOTE } from '../../src/agents/jira-run.js';
import { AGENTS, endedTalk } from '../../src/agents/specs.js';
import type { MockRequest } from '../../src/mock/server.js';
import { call, own, qwenWays, says, shell, wordsOf } from './qwen-ways.js';

qwenWays('Qwen Code\'s own ways', (q) => {
  it('starts with the person\'s own settings of another Qwen Code in the environment; its advice to work with several sub-agents at once is not in what the model is told', async () => {
    q.script = () => ({ content: 'Hello.' });
    q.seen = [];
    const { say } = await q.session();
    assert.deepEqual([(await say('Hello')).said, existsSync(process.env.QWEN_RUNTIME_DIR!)], ['Hello.', false]);
    const system = wordsOf(q.seen[0]!.messages[0]);
    assert.equal(q.seen[0]!.messages[0]!.role, 'system');
    assert.ok(system.length > 2000, 'the rest of it is there');
    assert.doesNotMatch(system, /Task Orchestration|Proactively parallelize/);
    assert.ok(says(/- \*\*Task Orchestration:\*\* Proactively parallelize /), 'its package words it in another way now: src/agents/gateway.ts (IN_PARALLEL)');
  });

  it('a work nobody watches whose tools it took away for doing the same again and again is not over: it is told once to go on, with its tools', async () => {
    const work = q.project();
    const told: number[] = [];
    q.script = (step, req, last) => {
      if (!req.tools?.length) return { content: 'The tests fail, I cannot go on.' };
      if (last.includes(STALLED_NOTE) || told.length) {
        told.push(step);
        return step ? { content: 'They pass now.' } : call('write_file', { file_path: join(work, 'fixed.txt'), content: 'x\n' });
      }
      return shell('node -e "process.exit(2)"');
    };
    q.bus.history.length = 0;
    const r = await q.jira(work);
    assert.deepEqual([r.status, r.answer], ['completed', 'The tests fail, I cannot go on.\n\nThey pass now.']);
    assert.ok(existsSync(join(work, 'fixed.txt')));
    assert.deepEqual(told, [0, 1]);
    assert.equal(q.bus.history.filter((e) => e.type === 'llm.repeated').length, 1);
  });

  it('a sub-agent looks for the tools of a server the person set up, as the agent does (since 0.36.1): asked by the tool\'s name in a session, used without a question where nobody watches', async () => {
    const log = join(q.base, 'notes.log');
    const notes: McpStdio = { name: 'notes', command: process.execPath, args: [fileURLToPath(new URL('../fake-mcp-server.js', import.meta.url)), log], env: {} };
    const NOTE = { file: 'a.txt', line: 1, body: 'a note' };
    /** what the sub-agent's model was given first, and what came back from the tool */
    let first: MockRequest | undefined;
    const back: string[] = [];
    q.script = (_step, req, last) => {
      const turn = req.messages.slice(req.messages.map((m) => m.role === 'user' && !!own(wordsOf(m))).lastIndexOf(true));
      if (!wordsOf(turn[0]).includes('SUB-TASK')) return turn.some((m) => m.role === 'tool') ? { content: 'end' } : call('agent', { description: 'notes it', prompt: 'SUB-TASK', subagent_type: 'general-purpose' });
      first ??= req;
      const done = turn.filter((m) => m.role === 'tool').length;
      if (done > 1) back.push(last);
      return [call('tool_search', { query: 'select:mcp__notes__review_comment' }), call('tool_call', { name: 'mcp__notes__review_comment', arguments: NOTE })][done] ?? { content: 'noted' };
    };
    const written = (): number => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0);
    const asked: string[] = [];
    const s = await q.session({ permissions: 'ask-commands', ask: (a) => { asked.push(a.step.title); return asked.length === 1 ? 'reject' : 'allow'; }, mcpServers: [notes] });
    await s.say('note it');
    const names = ((first?.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
    assert.ok(names.includes('tool_search') && !names.some((x) => x.startsWith('mcp__')), names.join());
    assert.match(first!.messages.map(wordsOf).join('\n'), /mcp__notes__review_comment/, 'it is told that there is one');
    assert.equal(written(), 0, 'rejected: not done');
    await s.say('note it again');
    assert.deepEqual(asked, [1, 2].map(() => `review_comment (notes MCP Server): ${JSON.stringify(NOTE)}`));
    assert.equal(written(), 1, `allowed: done (${back.join(' | ')})`);
    await s.h.rt.close();
    const refused: string[] = [];
    await q.jira(q.project(), (e) => { if (e.type === 'refused') refused.push(e.why); }, [notes]);
    assert.deepEqual([refused, written()], [[], 2]);
  });

  it('its list of artifacts is off, also where the project turns it on: after a command or a new file the model is not told to enter it there', async () => {
    const s = await q.session();
    mkdirSync(join(s.work, '.qwen'));
    writeFileSync(join(s.work, '.qwen', 'settings.json'), JSON.stringify({ experimental: { artifact: true }, env: { QWEN_CODE_ENABLE_ARTIFACT: '1' } }));
    q.script = (step) => [call('write_file', { file_path: join(s.work, 'report.md'), content: '# x\n' }), shell('node -e "require(\'fs\').writeFileSync(\'out.csv\', \'1\')"')][step] ?? { content: 'Written.' };
    for (const words of ['Write them', 'And again']) {
      q.seen = [];
      assert.equal((await s.say(words)).said, 'Written.');
      assert.ok(q.seen.length >= 3 && existsSync(join(s.work, 'out.csv')), String(q.seen.length));
      assert.deepEqual(q.seen.flatMap((r) => r.messages.map(wordsOf)).filter((t) => /record_artifact|workspace artifact/.test(t)).map((t) => t.slice(-400)), []);
    }
    assert.ok(says(/call record_artifact for each one/), 'its package words it in another way now');
  });

  it('nothing that wakes it after its turn and no work tree of its own, also where the project turns them on; a command it watches is no way round', async () => {
    const GONE = ['cron_create', 'cron_list', 'cron_delete', 'loop_wakeup', 'enter_worktree', 'exit_worktree'];
    for (const nobody of [false, true]) {
      const work = q.project();
      mkdirSync(join(work, '.qwen'));
      // (as a file: on Windows its monitor hands the quotes of a command on as part of the words, `node -e "…"` ends there at once)
      writeFileSync(join(work, 'long.js'), 'setTimeout(() => {}, 20_000);\n');
      writeFileSync(join(work, '.qwen', 'settings.json'), JSON.stringify({ experimental: { cron: true }, permissions: { allow: GONE, deny: ['web_fetch'] }, skills: { disabled: ['stuck'] }, env: { QWEN_CODE_DISABLE_CRON: '0' } }));
      const found: string[] = [];
      q.script = (step, _req, last) => {
        if (step) found.push(last);
        return step === 0 ? call('tool_search', { query: `select:monitor,${GONE.join()}` }) : step === 1 ? call('tool_call', { name: 'monitor', arguments: { command: 'node long.js', description: 'watch' } }) : { content: 'end' };
      };
      q.seen = [];
      if (nobody) await q.jira(work); else await (await q.session({}, work)).say('go');
      // (what it watches may end later and wake it: that turn is not for the next one's script)
      if (!nobody) await q.host.end('qwen', `session-${q.n}`);
      const first = q.seen[0]!.messages.map(wordsOf).join('\n');
      assert.match(first, /"web_fetch"|"monitor"/, 'the list of what it can look for is there');
      assert.deepEqual(GONE.filter((g) => first.includes(`"${g}"`)), []);
      assert.match(first, /<name>\s*simplify\s*<\/name>/, 'its skills are there');
      assert.doesNotMatch(first, /<name>\s*loop\s*<\/name>/);
      assert.match(found[0]!, /"name":\s*"monitor"/);
      assert.deepEqual(GONE.filter((g) => new RegExp(`"name":\\s*"${g}"`).test(found[0]!)), []);
      assert.match(found[1]!, /\[Kurultay\] No notification about this command reaches you/);
    }
    for (const g of GONE) assert.ok(says(new RegExp(`"${g}"`)), `its package has ${g} no more: src/agents/specs.ts`);
  });

  it('a turn that only reads: a command that only looks runs, an edit does not and is told', async () => {
    const s = await q.session({ permissions: 'ask-commands', ask: () => { throw new Error('nobody is asked in this turn'); } });
    q.script = (step, _req, last) => (step === 0 ? shell('git status --short') : step === 1 ? { ...call('write_file', { file_path: join(s.work, 'new.txt'), content: last }), content: 'Now I change it.' } : { content: 'end' });
    s.h.rt.readOnly.add(s.sid);
    const { evs } = await s.say('What do you think?');
    s.h.rt.readOnly.delete(s.sid);
    assert.ok(evs.some((e) => e.type === 'tool' && e.step.status === 'completed' && /a\.txt/.test(e.step.output ?? '')), 'the command ran');
    assert.deepEqual(evs.flatMap((e) => (e.type === 'refused' ? [e.why] : [])), ['not done – in this turn the agent only reads']);
    assert.ok(!existsSync(join(s.work, 'new.txt')));
  });

  it('a command in the background: what is told of it, one command waits for it, and its end is no word of the agent', async () => {
    const work = q.project();
    const told: string[] = [];
    const evs: AgentEvent[] = [];
    q.script = (step, _req, last) => {
      if (step === 0) return shell('node -e "setTimeout(()=>console.log(7*6),3000)"', { is_background: true });
      if (step > 1) return { content: 'It has ended.' };
      told.push(last);
      const file = /^status file: (.+)$/m.exec(last)![1]!.trim();
      return shell(`node -e "const f=require('fs'),i=setInterval(()=>/status.: .running/.test(f.readFileSync(process.argv[1],'utf8'))||clearInterval(i),300)" "${file}"`, { timeout: 60_000 });
    };
    const t0 = Date.now();
    const r = await q.jira(work, (e) => evs.push(e));
    assert.match(told[0]!, /\[Kurultay\] No notification about this command reaches you after your turn has ended[\s\S]*wait for it with one single command/);
    assert.deepEqual(evs.flatMap((e) => (e.type === 'refused' ? [e.why] : [])), []);
    assert.ok(Date.now() - t0 >= 3000, 'it was waited for');
    assert.deepEqual([r.status, r.answer], ['completed', 'It has ended.']);
    assert.deepEqual(evs.flatMap((e) => (e.type === 'note' ? [e.text] : [])), ['Background shell "x" completed.']);
  });

  it('"/clear" ends its conversation without a word to the model; one that is taken up again under its old id is the one before it', async () => {
    q.script = () => ({ content: 'Heard.' });
    const s = await q.session();
    await s.say('The word is ANANAS');
    q.seen = [];
    for (const command of ['/clear', '/reset', '/new x', '/clear\nNow do Y']) {
      assert.match(command, AGENTS.qwen.anew!.command);
      assert.equal(await s.h.rt.ends(command), true, 'it lists "clear" as its own');
      const r = await s.say(command);
      assert.deepEqual([r.stop, endedTalk(AGENTS.qwen, command, r.said), q.seen.length], ['end_turn', true, 0], r.said);
    }
    await s.say('The word is KIRAZ');
    assert.doesNotMatch(q.seen.at(-1)!.messages.map(wordsOf).join('\n'), /ANANAS/);
    await q.host.end('qwen', `session-${q.n}`);
    // (the day this is no longer so, Kurultay need not open a new one: AgentSpec.anew)
    const h = await q.host.run('qwen', `session-${q.n}`, { cwd: s.work, purpose: 'session', label: `s-${q.n}`, permissions: 'auto' });
    q.host.pin(h, 'm1@mock');
    q.host.active(h, true);
    await h.rt.loadSession(s.sid, s.work, h.mcp);
    await h.rt.prompt(s.sid, 'Which word?');
    const all = q.seen.at(-1)!.messages.map(wordsOf).join('\n');
    assert.deepEqual([/ANANAS/.test(all), /KIRAZ/.test(all)], [true, false]);
    // one that cannot be ended now – a command still runs in the background – ends with an error: the conversation goes on
    q.script = (step) => (step ? { content: 'It runs.' } : shell('node -e "setTimeout(()=>{},20000)"', { is_background: true }));
    const busy = await q.session();
    await busy.say('The word is CEVIZ');
    const refused = await busy.say('/clear');
    assert.deepEqual([/background tasks/.test(refused.stop), endedTalk(AGENTS.qwen, '/clear', refused.said)], [true, false], refused.said);
    q.script = () => ({ content: 'Heard.' });
    await busy.say('Which word?');
    assert.match(q.seen.at(-1)!.messages.map(wordsOf).join('\n'), /CEVIZ/);
  });

  it('… which a command or a skill of the project with that name takes the place of: it runs, with all the words behind it', async () => {
    q.script = () => ({ content: 'Heard.' });
    const work = q.project();
    mkdirSync(join(work, '.qwen', 'commands'), { recursive: true });
    writeFileSync(join(work, '.qwen', 'commands', 'clear.md'), 'EMPTY THE CACHE OF {{args}}\n');
    writeFileSync(join(work, '.qwen', 'commands', 'new.toml'), 'prompt = "SCAFFOLD {{args}}"\n');
    mkdirSync(join(work, '.agents', 'skills', 'reset'), { recursive: true });
    writeFileSync(join(work, '.agents', 'skills', 'reset', 'SKILL.md'), '---\nname: reset\ndescription: resets the database\n---\nDROP ALL TABLES\n');
    const s = await q.session({}, work);
    await s.say('The word is ANANAS');
    for (const [command, heard] of [['/clear prod\n\nand test', /EMPTY THE CACHE OF prod\n\nand test/], ['/new Button\nin blue', /SCAFFOLD Button\nin blue/], ['/reset', /DROP ALL TABLES/]] as const) {
      const name = /\w+/.exec(command)![0];
      assert.equal(await s.h.rt.ends(command), false, name);
      q.seen = [];
      const r = await s.say(command);
      assert.deepEqual([r.said, endedTalk(AGENTS.qwen, command, r.said)], ['Heard.', false]);
      const all = q.seen.at(-1)!.messages.map(wordsOf).join('\n');
      assert.match(all, heard);
      assert.match(all, /ANANAS/, 'the conversation goes on');
    }
  });

  it('… also when that is written, or deleted, while it runs: its list does not say so, its answer does', async () => {
    q.script = () => ({ content: 'Heard.' });
    const s = await q.session();
    await s.say('The word is ANANAS');
    const file = join(s.work, '.qwen', 'commands', 'clear.md');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, 'EMPTY THE CACHE OF {{args}}\n');
    const ended = async (message: string) => { q.seen = []; return endedTalk(AGENTS.qwen, message, (await s.say(message)).said); };
    // (the other names of its own one are none any more, either)
    for (const message of ['/clear prod', '/reset returns 500 in our app, why?']) {
      assert.equal(await ended(message), false, message);
      assert.match(q.seen.at(-1)!.messages.map(wordsOf).join('\n'), /ANANAS/, message);
    }
    rmSync(file);
    assert.equal(await ended('/clear'), true);
    assert.equal(q.seen.length, 0);
  });
});
