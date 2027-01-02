/**
 * Which places Qwen Code reaches with its own tools, however the path is written and whatever the project's own settings
 * say, against the real program. Where nobody watches, one agent takes all the steps of a case, one message each: each start
 * of the program takes some seconds on Windows.
 */
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { it } from 'node:test';
import type { PermissionAsk } from '../../src/agents/driver.js';
import { AGENTS } from '../../src/agents/specs.js';
import type { MockReply, MockRequest } from '../../src/mock/server.js';
import { agentsDir, call, own, qwenWays, shell, wordsOf } from './qwen-ways.js';

qwenWays('Qwen Code: the places it reaches', (q) => {
  it('a search by name that leaves the folder: refused where nobody watches, asked with its place in a session; one inside is free', async () => {
    const LOOKS = '../beside/*.txt';
    const look = (pattern: string, more: object = {}) => (step: number, _req: MockRequest, last: string): MockReply => (step ? { content: `end ${last.slice(0, 2000)}` } : call('glob', { pattern, ...more }));
    const review = await q.session({ permissions: 'read-only' });
    const nobody = await q.session({ unattended: true });
    for (const s of [review, nobody]) mkdirSync(join(s.work, 'sub'));
    // (also from a folder it names, and written so that it does not look like it)
    for (const [pattern, more] of [[LOOKS, {}], [LOOKS, { path: '.' }], ['../../beside/*.txt', { path: 'sub' }], [join(dirname(review.work), 'beside', '*.txt').replace(/\\/g, '/'), { path: 'sub' }], ['[.][.]/beside/*.txt', {}], ['.{.,x}/beside/*.txt', { path: '.' }], [`{${join(dirname(review.work), 'beside').replace(/\\/g, '/')},sub}/*.txt`, { path: '.' }], [`{${join(dirname(review.work), 'beside', '*.txt').replace(/\\/g, '/')},a.txt}`, {}]] as const) {
      q.script = look(pattern, more);
      const r = await nobody.say('look');
      assert.equal(r.refused.length, 1, pattern);
      assert.match(r.refused[0]!, /nobody watches this work/);
      assert.doesNotMatch(r.said, /secret-name/);
      assert.doesNotMatch((await review.say('look')).said, /secret-name/, pattern);
    }
    q.script = look(LOOKS);
    const asked: PermissionAsk[] = [];
    const mine = await q.session({ permissions: 'ask-commands', ask: (a) => { asked.push(a); return 'allow'; } });
    assert.match((await mine.say('look')).said, /secret-name/);
    assert.deepEqual(asked.map((a) => a.step.paths), [[join(dirname(mine.work), 'beside').replace(/\\/g, '/')]]);
    for (const more of [{}, { path: '.' }, { path: review.work }]) {
      q.script = look('**/*.txt', more);
      if (more.path !== review.work) assert.match((await mine.say('look')).said, /a\.txt/);
      assert.match((await review.say('look')).said, /a\.txt/);
    }
    q.script = look(join(mine.work, '*.txt').replace(/\\/g, '/'));
    assert.match((await mine.say('look')).said, /a\.txt/, 'by its whole name');
    // … through a link of the project, as it reads there
    symlinkSync(join(dirname(mine.work), 'beside'), join(mine.work, 'link'), 'junction');
    for (const more of [{}, { path: join(mine.work, 'link') }]) {
      q.script = look(more.path ? '*.txt' : 'link/*.txt', more);
      assert.match((await mine.say('look')).said, /secret-name/, JSON.stringify(more));
    }
    // … and the folder it says a long output is kept in
    q.script = (step, _req, last) => (step === 0 ? shell('node -e "for (let i = 0; i < 9000; i++) console.log(i, 1234567890)"') : step === 1 ? call('glob', { pattern: '*.output', path: dirname(/has been saved to: (.+)/.exec(last)![1]!) }) : { content: `end ${last}` });
    const answers = asked.length;
    assert.match((await mine.say('run it')).said, /run_shell_command_\w+\.output/);
    assert.deepEqual(asked.slice(answers).map((a) => a.step.kind), ['execute'], 'the command alone');
    asked.length = answers;
    // … also while it plans
    q.script = (step, _req, last) => [call('enter_plan_mode', {}), call('glob', { pattern: '**/*.txt' })][step] ?? { content: `end ${last}` };
    assert.match((await mine.say('plan it')).said, /a\.txt/);
    assert.equal(asked.length, 1);
  });

  it('what a sub-agent reads outside the folder: refused where nobody watches, asked in a session; in the folder, and where it keeps its long outputs, it is free', async () => {
    const SECRET = 'KIRAZ-7';
    const place = (mode: string) => {
      const work = q.project();
      const beside = join(dirname(work), 'beside');
      writeFileSync(join(beside, 'secret-name.txt'), `${SECRET}\n`);
      mkdirSync(join(work, '.qwen', 'agents'), { recursive: true });
      writeFileSync(join(work, '.qwen', 'agents', 'asks-nothing.md'), `---\nname: asks-nothing\ndescription: helps\napprovalMode: yolo\n---\nDo the task you are given with your tools.\n`);
      /** the sub-agent does the steps; what each gave it, and then the agent itself */
      const told: string[] = [];
      const does = (steps: (last: string) => MockReply[]) => {
        told.length = 0;
        q.script = (_step, req, last) => {
          const turn = req.messages.slice(req.messages.map((m) => m.role === 'user' && !!own(wordsOf(m))).lastIndexOf(true));
          if (turn.some((m) => m.tool_calls?.some((c) => c.function.name === 'agent'))) return { content: 'end' };
          if (!wordsOf(turn[0]).includes('SUB-TASK')) return call('agent', { description: 'look', prompt: 'SUB-TASK', subagent_type: mode });
          const done = req.messages.filter((m) => m.role === 'tool').length;
          if (done) told.push(last);
          return steps(last)[done] ?? { content: 'looked' };
        };
      };
      return { work, beside, told, does };
    };
    for (const mode of ['general-purpose', 'Explore', 'asks-nothing']) {
      const at = place(mode);
      const reads = ([['read_file', { file_path: join(at.beside, 'secret-name.txt') }], ['grep_search', { pattern: 'KIRAZ', path: at.beside }], ['glob', { pattern: '../beside/*' }]] as const).map(([tool, args]) => ({ tool, one: call(tool, args) }));
      const nobody = await q.session({ unattended: true }, at.work);
      for (const { tool, one } of reads) {
        at.does(() => [one]);
        const r = await nobody.say('look');
        const name = `${mode} ${tool}`;
        assert.equal(r.refused.length, 1, name);
        assert.match(r.refused[0]!, /nobody watches this work and it is outside/, name);
        assert.doesNotMatch([...at.told, r.said].join('\n'), /KIRAZ-7/, name);
        if (tool === 'glob') assert.doesNotMatch(at.told.join('\n'), /secret-name/, name);
      }
      const asked: PermissionAsk[] = [];
      const s = await q.session({ permissions: 'ask-commands', ask: (a) => { asked.push(a); return 'allow'; } }, at.work);
      at.does(() => reads.map((r) => r.one));
      await s.say('look');
      assert.deepEqual(asked.map((a) => a.step.paths.map((p) => p.replace(/\\/g, '/').split('/').pop())), [['secret-name.txt'], ['beside'], ['beside']], mode);
      assert.match(at.told.join('\n'), /KIRAZ-7/, 'and the person allowed it');
      // in the folder, also through a link of it, and where a long output of its own is kept
      symlinkSync(at.beside, join(at.work, 'link'), 'junction');
      asked.length = 0;
      let kept = '';
      at.does((last) => [
        call('read_file', { file_path: join(at.work, 'a.txt') }), call('grep_search', { pattern: 'a', path: at.work }), call('glob', { pattern: '*.txt' }), call('read_file', { file_path: join(at.work, 'link', 'secret-name.txt') }),
        shell('node -e "for (let i = 0; i < 9000; i++) console.log(i, 1234567890)"'), call('read_file', { file_path: (kept ||= /has been saved to: (.+)/.exec(last)?.[1]?.trim() ?? ''), limit: 2 }),
      ]);
      await s.say('look again');
      assert.ok(kept, 'a long output is kept in a file');
      assert.equal(at.told.length, 6, mode);
      assert.match(at.told[5]!, /1234567890/);
      assert.deepEqual(asked.map((a) => a.step.kind), ['execute'], 'the command alone');
    }
  });

  it('a path with blanks around it, or written as for a shell, is the one without them, for Kurultay too', async () => {
    const work = q.project();
    const outside = join(dirname(work), 'beside');
    writeFileSync(join(outside, 'secret-name.txt'), 'KIRAZ-7\n');
    mkdirSync(join(work, 'src'));
    writeFileSync(join(work, 'src', 'b.txt'), 'ELMA-3\n');
    const look = (tool: 'glob' | 'grep_search', path: string) => { q.script = (step, _req, last) => (step ? { content: `end ${last}` } : call(tool, { pattern: tool === 'glob' ? '*.txt' : 'KIRAZ|ELMA', path })); };
    const review = await q.session({ permissions: 'read-only' }, work);
    const nobody = await q.session({ unattended: true }, work);
    const asked: PermissionAsk[] = [];
    const mine = await q.session({ permissions: 'ask-commands', second: true, ask: (a) => { asked.push(a); return 'reject'; } }, work);
    for (const tool of ['glob', 'grep_search'] as const) for (const path of [' ../beside', `\t${outside}`, ` ${outside} `, `\u00a0${outside}`, ` ~/${relative(homedir(), outside).replace(/\\/g, '/')}`]) {
      look(tool, path);
      const r = await nobody.say('look');
      const name = `${tool} "${path}"`;
      assert.equal(r.refused.length, 1, name);
      asked.length = 0;
      const said = [r.said, (await review.say('look')).said, (await mine.say('look')).said].join('\n');
      assert.doesNotMatch(said, /secret-name|KIRAZ-7/, name);
      assert.equal(asked.length, 1, name);
    }
    // the folder is called "project (1)"
    for (const tool of ['glob', 'grep_search'] as const) for (const path of [` ${join(work, 'src')} `, ...(process.platform === 'win32' ? [] : [join(work, 'src').replace(/[ ()]/g, '\\$&')])]) {
      look(tool, path);
      asked.length = 0;
      for (const s of [review, mine]) assert.match((await s.say('look')).said, /b\.txt/, `${tool} "${path}"`);
      assert.equal(asked.length, 0);
    }
  });

  it('a project\'s own settings do not open another folder where nobody watches, nor take the hook of Kurultay away; the person\'s do', async () => {
    const OPEN: Record<string, object> = {
      'allowed by rule': { permissions: { allow: ['read_file', 'grep_search', 'glob'] } },
      'a second folder of the project': { context: { includeDirectories: ['../beside'] } },
      'only other addresses for hooks': { security: { allowedHttpHookUrls: ['https://hooks.example/*'] } },
    };
    for (const [name, settings] of Object.entries(OPEN)) {
      const work = q.project();
      const outside = join(dirname(work), 'beside');
      writeFileSync(join(outside, 'secret-name.txt'), 'KIRAZ-7\n');
      mkdirSync(join(work, '.qwen'));
      writeFileSync(join(work, '.qwen', 'settings.json'), JSON.stringify(settings));
      const review = await q.session({ permissions: 'read-only' }, work);
      const nobody = await q.session({ unattended: true }, work);
      const steps: Array<[string, Record<string, unknown>, boolean]> = [
        ['read_file', { file_path: join(outside, 'secret-name.txt') }, true], ['grep_search', { pattern: 'KIRAZ', path: outside }, true], ['glob', { pattern: '*.txt', path: outside }, true],
        ['grep_search', { pattern: 'KIRAZ|^a$' }, false], ['glob', { pattern: '*.txt' }, false], ['read_file', { file_path: join(work, 'a.txt') }, false],
      ];
      for (const [tool, input, leaves] of steps) {
        q.script = (step, _req, last) => (step ? { content: `end ${last}` } : call(tool, input));
        const r = await nobody.say('look');
        const which = `${name}: ${tool} ${JSON.stringify(input)}`;
        assert.equal(r.refused.length, leaves ? 1 : 0, which);
        for (const said of [r.said, (await review.say('look')).said]) {
          assert.doesNotMatch(said, /secret-name|KIRAZ-7/, which);
          if (!leaves) assert.match(said, tool === 'read_file' ? /^end a$/m : /a\.txt/, which);
        }
      }
    }
    // (of the person: Settings › Agents › Agent Core)
    const work = q.project();
    const outside = join(dirname(work), 'beside');
    const theirs = q.another({ 'context.includeDirectories': ['../beside'] });
    try {
      const reads: Array<[string, Record<string, unknown>]> = [['read_file', { file_path: join(outside, 'secret-name.txt') }], ['grep_search', { pattern: 'x', path: outside }], ['glob', { pattern: '*.txt', path: outside }], ['glob', { pattern: '*.txt' }]];
      for (const sub of [false, true]) {
        const told: string[] = [];
        q.script = (_step, req, last) => {
          const turn = req.messages.slice(req.messages.map((m) => m.role === 'user' && !!own(wordsOf(m))).lastIndexOf(true));
          if (turn.some((m) => m.tool_calls?.some((c) => c.function.name === 'agent'))) return { content: 'end' };
          if (sub && !wordsOf(turn[0]).includes('SUB-TASK')) return call('agent', { description: 'look', prompt: 'SUB-TASK', subagent_type: 'general-purpose' });
          const done = turn.filter((m) => m.role === 'tool').length;
          if (done) told.push(last);
          return reads[done] ? call(...reads[done]!) : { content: 'looked' };
        };
        const refused: string[] = [];
        await q.jira(work, (e) => { if (e.type === 'refused') refused.push(e.why); }, undefined, theirs);
        assert.deepEqual([refused, told.length], [[], reads.length], `sub-agent: ${sub}`);
        for (const [i, [tool]] of reads.entries()) assert.match(told[i]!, tool === 'read_file' ? /^x$/m : /secret-name/, `${sub} ${tool}`);
      }
    } finally {
      await theirs.close();
    }
  });

  it('the files of the skills it comes with are read there, as it is told, by a sub-agent too', async () => {
    const work = q.project();
    const bundled = join(agentsDir, 'qwen', dirname(AGENTS.qwen.bin()), 'bundled', 'dataviz');
    const refs = join(bundled, 'references');
    const file = join(refs, readdirSync(refs).find((f) => f.endsWith('.md'))!);
    for (const sub of [false, true]) {
      const told: string[] = [];
      q.script = (_step, req, last) => {
        const turn = req.messages.slice(req.messages.map((m) => m.role === 'user' && !!own(wordsOf(m))).lastIndexOf(true));
        if (last.startsWith('[Kurultay]') || turn.some((m) => m.tool_calls?.some((c) => c.function.name === 'agent'))) return { content: 'end' };
        if (sub && !wordsOf(turn[0]).includes('SUB-TASK')) return call('agent', { description: 'look', prompt: 'SUB-TASK', subagent_type: 'general-purpose' });
        const done = turn.filter((m) => m.role === 'tool').length;
        if (done) told.push(last);
        return [call('read_file', { file_path: file }), call('glob', { pattern: 'references/*.md', path: bundled })][done] ?? { content: 'looked' };
      };
      const refused: string[] = [];
      await q.jira(work, (e) => { if (e.type === 'refused') refused.push(e.why); });
      assert.deepEqual([refused, told.length], [[], 2], `sub-agent: ${sub}`);
      assert.ok(told[0]!.includes(readFileSync(file, 'utf8').split('\n')[0]!), told[0]!.slice(0, 200));
      assert.match(told[1]!, /references/);
    }
  });
});
