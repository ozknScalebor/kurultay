import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { kurultayHome, stateDirFor } from '../../src/config.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, git, told, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import { eachRefusedOnce } from '../git-refused.js';

/**
 * Skills the agent writes when the person asks for them: they belong to Kurultay's skills (of the
 * project, or of every project), never to the project. The agent is told where they go and may write
 * there without asking; a skill it still writes in its own place of the project (OpenCode:
 * .opencode/skills, Qwen Code: .qwen/skills) is moved there whole – SKILL.md with its scripts.
 */

const steps = (log: WorkLogSnapshot) => log.stages.flatMap((s) => s.lines);
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : undefined);

describe('desktop sessions: skills the agent writes go to Kurultay\'s skills, whole', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-skills');
    svc = kit.service();
  });
  after(async () => kit?.close());

  /** the end of the turn – or a question, which these steps must not need */
  const settled = (id: string) => until(async () => {
    const s = await kit.session(svc, id);
    return s.ask || !s.running ? s : undefined;
  }, 120_000, 'the end of the turn');

  it('written into Kurultay\'s skills: not asked, not in the turn\'s changes; written in the agent\'s place of the project: moved whole, and said', async () => {
    const root = kit.project({ 'a.txt': 'a\n', '.opencode/opencode.json': '{}\n' });
    const own = join(stateDirFor(root), 'skills');
    const global = join(kurultayHome(), 'skills');
    kit.script = ({ step }) => [
      // where it is told to write them: Kurultay's skills of this project, and of every project
      write(join(own, 'direct', 'SKILL.md'), '---\nname: direct\ndescription: Direct\n---\n'),
      write(join(own, 'direct', 'scripts', 'run.sh'), 'echo run\n'),
      write(join(global, 'everywhere', 'SKILL.md'), '---\nname: everywhere\ndescription: E\n---\n'),
      // in its own place of the project all the same (what OpenCode did): a skill with its scripts and references
      write('.opencode/skills/build-and-test/SKILL.md', '---\nname: build-and-test\ndescription: Build and test\n---\nRun scripts/build.sh\n'),
      write('.opencode/skills/build-and-test/scripts/build.sh', 'mvn -q package\n'),
      write('.opencode/skills/build-and-test/references/layout.md', 'layout\n'),
      write('.qwen/skills/Kod Kuralları/SKILL.md', '---\ndescription: Rules\n---\nbody\n'),
      // and a change of the project itself
      write('a.txt', 'A\n'),
    ][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Look at the project and write skills for it', mode: 'task' })) as { id: string };
    const done: Session = await settled(id);
    // a question here fails the test – answered, so the session does not wait for it
    if (done.ask) await svc.call('sessions.reply', { id, answers: ['Reject'] });
    assert.equal(done.ask?.questions[0].question, undefined, 'writing into Kurultay\'s skills is not asked');
    assert.equal(done.status, 'done');
    // the agent was told where skills go
    assert.ok(kit.turns.at(-1)!.messages.some((m) => m.role === 'user' && String(m.content).startsWith(`${told(root)}Look at the project`)));
    assert.match(told(root), /## Skills you write\n[^\n]*never into the project/);
    // all of them in Kurultay's skills, with their files
    assert.equal(read(join(own, 'direct', 'scripts', 'run.sh')), 'echo run\n');
    assert.equal(read(join(global, 'everywhere', 'SKILL.md')), '---\nname: everywhere\ndescription: E\n---\n');
    assert.equal(read(join(own, 'build-and-test', 'scripts', 'build.sh')), 'mvn -q package\n');
    assert.equal(read(join(own, 'build-and-test', 'references', 'layout.md')), 'layout\n');
    assert.equal(read(join(own, 'build-and-test', 'SKILL.md')), '---\nname: build-and-test\ndescription: Build and test\n---\nRun scripts/build.sh\n');
    assert.match(read(join(own, 'kod-kurallari', 'SKILL.md'))!, /name: kod-kurallari/);
    // nothing of them in the project: the agent's places it made go, the one that was there stays
    assert.ok(!existsSync(join(root, '.opencode', 'skills')));
    assert.ok(!existsSync(join(root, '.qwen')));
    assert.equal(read(join(root, '.opencode', 'opencode.json')), '{}\n');
    assert.equal(git(root, 'status', '--porcelain', '--untracked-files=all').trim(), 'M a.txt');
    // the turn's changes are the project's own; the move is said
    const t = done.turns[0];
    assert.deepEqual(t.result!.files.map((f) => f.path), ['a.txt']);
    const moved = steps(t.log).find((l) => /skills the agent wrote into the project are in Kurultay's skills of this project now/.test(l.what));
    assert.ok(moved, steps(t.log).map((l) => l.what).join(' | '));
    assert.match(moved!.what, /^2 skills the agent wrote into the project are in Kurultay's skills of this project now \(Skills › Project\) – moved whole, with their files$/);
    assert.deepEqual(moved!.logs, ['.qwen/skills/Kod Kuralları → kod-kurallari', '.opencode/skills/build-and-test → build-and-test']);
    // the Skills screen has them
    const listed = (await svc.call('skills.list', { scope: 'project', project: root })) as { skills?: Array<{ name: string }> } | Array<{ name: string }>;
    const names = (Array.isArray(listed) ? listed : listed.skills ?? []).map((s) => s.name);
    for (const n of ['direct', 'build-and-test', 'kod-kurallari']) assert.ok(names.includes(n), `${n} in ${names.join(', ')}`);
  });

  it('a skill of the repository that comes in during the turn (a pull, a checkout) stays in the project – also when git is refused the config at first', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const file = '.opencode/skills/team/SKILL.md';
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), '---\nname: team\ndescription: Team\n---\n');
    git(root, 'checkout', '-q', '-b', 'team');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'feat: a skill');
    git(root, 'checkout', '-q', '-');
    assert.ok(!existsSync(join(root, file)));
    kit.script = ({ step }) => {
      if (step === 1) git(root, 'checkout', '-q', 'team', '--', '.opencode');
      return [write('a.txt', 'A\n'), write('b.txt', 'B\n')][step];
    };
    const { r: done } = await eachRefusedOnce(async () => settled(((await svc.call('sessions.start', { project: root, text: 'Bring the skills of the team', mode: 'task' })) as { id: string }).id));
    assert.equal(done.status, 'done');
    assert.ok(existsSync(join(root, file)), 'still in the project');
    assert.ok(!existsSync(join(stateDirFor(root), 'skills', 'team')), 'not taken for one the agent wrote');
  });

  it('a write elsewhere outside the project is still asked', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const elsewhere = join(kurultayHome(), '..', 'k-desktop-skills-elsewhere', 'SKILL.md');
    kit.script = ({ step, user }) => (/^Write a skill somewhere else/m.test(user) && !step ? { toolCall: { name: 'write_file', args: { path: elsewhere, content: 'x', stopOnReject: true } } } : undefined);
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Write a skill somewhere else', mode: 'task' })) as { id: string };
    const s = await settled(id);
    assert.ok(s.ask, 'asked');
    await svc.call('sessions.reply', { id, answers: ['Reject'] });
    await kit.ended(svc, id);
    assert.ok(!existsSync(elsewhere));
  });
});
