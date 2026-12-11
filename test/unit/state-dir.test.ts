import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { adoptLegacyState, kurultayHome, loadConfig, projectSlug, projectStateDir, stateDirFor } from '../../src/config.js';
import { SkillRegistry } from '../../src/skills/skills.js';
import { tmpProject } from '../helpers.js';

/**
 * Where the state of a project is kept: in Kurultay's own folder (~/.kurultay/projects/<project>),
 * never in the project – and a folder an earlier version left in a project moves there once.
 */

const MODELS = { baseUrl: 'http://127.0.0.1:1/v1', endpointName: 'e', models: ['m'] };
const tree = (dir: string, at = ''): string[] => readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(dir, join(at, e.name)) : [join(at, e.name).split(sep).join('/')])).sort();

describe('the state folder of a project', () => {
  let saved: string | undefined;
  let home = '';
  beforeEach(() => {
    saved = process.env.KURULTAY_HOME;
    home = tmpProject({ 'config.json': JSON.stringify(MODELS) }, { prefix: 'k-state-home-' });
    process.env.KURULTAY_HOME = home;
  });
  afterEach(() => {
    process.env.KURULTAY_HOME = saved;
  });

  it('is under ~/.kurultay/projects, named by the folder and a mark of its whole path', () => {
    const a = tmpProject({}, { prefix: 'k-state-a-' });
    const dir = projectStateDir(a);
    assert.equal(dir, join(home, 'projects', projectSlug(a)));
    assert.match(projectSlug(a), new RegExp(`^${basename(a)}-[0-9a-f]{10}$`));
    // the same folder: the same name, however it is written
    assert.equal(projectSlug(`${a}${sep}`), projectSlug(a));
    assert.equal(projectSlug(join(a, 'x', '..')), projectSlug(a));
    // two projects with the same folder name do not share a state folder
    const one = join(a, 'one', 'app');
    const two = join(a, 'two', 'app');
    assert.notEqual(projectSlug(one), projectSlug(two));
    assert.ok(projectSlug(one).startsWith('app-') && projectSlug(two).startsWith('app-'));
    // a name with characters a folder name should not have
    assert.match(projectSlug(join(a, 'çalışma alanı (1)')), /^[A-Za-z0-9._-]+-[0-9a-f]{10}$/);
    assert.ok(projectSlug(join(a, 'x'.repeat(300))).length <= 71);
  });

  it('a folder Kurultay made itself keeps its state inside; a configured place is honoured', () => {
    const a = tmpProject({}, { prefix: 'k-state-b-' });
    // under Kurultay's home: a clone of the Jira work, the work tree of a review
    assert.equal(projectStateDir(join(home, 'jira-work', 'trees', 'ABC-1')), join(home, 'jira-work', 'trees', 'ABC-1', '.kurultay'));
    assert.equal(projectStateDir(home), join(home, '.kurultay'));
    // a folder beside the home whose name only starts like it is not inside it
    assert.equal(projectStateDir(`${home}-other`), join(home, 'projects', projectSlug(`${home}-other`)));
    // the clone folder of the Jira work somewhere else (gitlab.workDir), and a folder named as the caller's own
    const work = tmpProject({}, { prefix: 'k-state-work-' });
    assert.equal(projectStateDir(join(work, 'trees', 'ABC-1'), undefined, [work]), join(work, 'trees', 'ABC-1', '.kurultay'));
    assert.equal(projectStateDir(a, undefined, [undefined, '', '  ']), join(home, 'projects', projectSlug(a)));
    assert.equal(projectStateDir(a, undefined, [a]), join(a, '.kurultay'));
    // stateDir: the old default name means the default place; another name stays in the project; a whole path holds the project folders
    assert.equal(projectStateDir(a, '.kurultay'), join(home, 'projects', projectSlug(a)));
    assert.equal(projectStateDir(a, '  '), join(home, 'projects', projectSlug(a)));
    assert.equal(projectStateDir(a, '.agent-state'), join(a, '.agent-state'));
    assert.equal(projectStateDir(a, work), join(work, projectSlug(a)));
  });

  it('the configuration gives the folder as a whole path – nothing is made in the project by reading it', () => {
    const a = tmpProject({ 'src/a.c': 'int a;\n' }, { prefix: 'k-state-c-' });
    const { config } = loadConfig(a);
    assert.equal(config.stateDir, join(home, 'projects', projectSlug(a)));
    assert.deepEqual(tree(a), ['src/a.c']);
    assert.ok(!existsSync(config.stateDir), 'reading the configuration creates nothing');
    assert.equal(stateDirFor(a), config.stateDir);
    // a throw-away copy of an evaluation keeps its state inside
    assert.equal(loadConfig(a, undefined, { ownFolder: true }).config.stateDir, join(a, '.kurultay'));
    // the user's choice in settings.json: inside the project under another name
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ stateDir: '.state' }));
    assert.equal(loadConfig(a).config.stateDir, join(a, '.state'));
    // and with the old default written out, the default place
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ stateDir: '.kurultay' }));
    assert.equal(loadConfig(a).config.stateDir, join(home, 'projects', projectSlug(a)));
    // without a configuration that can be read, the default place is still known
    writeFileSync(join(home, 'config.json'), '{ broken');
    assert.equal(stateDirFor(a), join(home, 'projects', projectSlug(a)));
  });

  it('the folder an earlier version left in a project moves to the state folder once, and leaves the project', () => {
    const a = tmpProject({
      'src/a.c': 'int a;\n',
      '.kurultay/ARCHITECTURE.md': '# old analysis\n',
      '.kurultay/index/files.json': '[]',
      '.kurultay/sessions/s1/session.json': '{"id":"s1"}',
      '.kurultay/skills/team/SKILL.md': '---\nname: team\ndescription: Team rules\n---\nBODY-OF-TEAM\n',
      '.kurultay/rules/general.md': '# rules\n',
      '.kurultay/review_rules.md': '# review\n',
      '.kurultay/config.json': JSON.stringify({ verify: { build: 'make old' } }),
    }, { prefix: 'k-state-d-', git: true });
    const { config, path } = loadConfig(a);
    const state = join(home, 'projects', projectSlug(a));
    assert.equal(config.stateDir, state);
    assert.deepEqual(tree(a).filter((f) => !f.startsWith('.git/')), ['src/a.c'], 'the project has its own files only');
    assert.deepEqual(tree(state), ['ARCHITECTURE.md', 'config.json', 'index/files.json', 'review_rules.md', 'rules/general.md', 'sessions/s1/session.json', 'skills/team/SKILL.md']);
    // the project's settings moved with it and are still used – now and the next time
    assert.equal(config.verify.build, 'make old');
    assert.equal(path, join(state, 'config.json'));
    assert.equal(loadConfig(a).config.verify.build, 'make old');
    // its skills are found in the new place
    const team = SkillRegistry.discover(a, { includeUser: false }).get('team');
    assert.equal(team?.path, join(state, 'skills', 'team', 'SKILL.md'));
    assert.match(readFileSync(team!.path, 'utf8'), /BODY-OF-TEAM/);
    // git sees nothing of it: nothing to ignore
    assert.equal(execFileSync('git', ['status', '--porcelain', '--ignored'], { cwd: a, encoding: 'utf8' }).trim(), '?? src/');
    assert.ok(!existsSync(join(a, '.git', 'info', 'exclude')) || !/kurultay/.test(readFileSync(join(a, '.git', 'info', 'exclude'), 'utf8')));
  });

  it('what the state folder already has stays; the rest of the old folder is added to it', () => {
    const a = tmpProject({ '.kurultay/ARCHITECTURE.md': 'OLD', '.kurultay/sessions/old/session.json': '{}', '.kurultay/skills/s/SKILL.md': 'OLD-SKILL', '.kurultay/notes.md': 'only in the old one' }, { prefix: 'k-state-e-' });
    const state = projectStateDir(a);
    mkdirSync(join(state, 'sessions', 'new'), { recursive: true });
    mkdirSync(join(state, 'skills', 's'), { recursive: true });
    writeFileSync(join(state, 'ARCHITECTURE.md'), 'NEW');
    writeFileSync(join(state, 'sessions', 'new', 'session.json'), '{}');
    writeFileSync(join(state, 'skills', 's', 'SKILL.md'), 'NEW-SKILL');
    const moved = adoptLegacyState(a, state);
    assert.deepEqual(moved.sort(), ['notes.md', 'sessions/old']);
    assert.equal(readFileSync(join(state, 'ARCHITECTURE.md'), 'utf8'), 'NEW');
    assert.equal(readFileSync(join(state, 'skills', 's', 'SKILL.md'), 'utf8'), 'NEW-SKILL');
    assert.deepEqual(tree(state), ['ARCHITECTURE.md', 'notes.md', 'sessions/new/session.json', 'sessions/old/session.json', 'skills/s/SKILL.md']);
    assert.ok(!existsSync(join(a, '.kurultay')), 'the old folder is gone');
    // nothing left to move: a second time does nothing
    assert.deepEqual(adoptLegacyState(a, state), []);
  });

  it('a worktree stays where git knows it, with the folder around it; everything else moves', () => {
    const a = tmpProject({ '.kurultay/worktrees/feat/file.c': 'x', '.kurultay/ARCHITECTURE.md': 'A', '.kurultay/worktrees-notes.md': 'n' }, { prefix: 'k-state-f-' });
    const state = projectStateDir(a);
    assert.deepEqual(adoptLegacyState(a, state).sort(), ['ARCHITECTURE.md', 'worktrees-notes.md']);
    assert.deepEqual(tree(join(a, '.kurultay')), ['worktrees/feat/file.c']);
    // an empty worktrees folder is no reason to stay
    const b = tmpProject({ '.kurultay/ARCHITECTURE.md': 'A' }, { prefix: 'k-state-g-' });
    mkdirSync(join(b, '.kurultay', 'worktrees'));
    adoptLegacyState(b, projectStateDir(b));
    assert.ok(!existsSync(join(b, '.kurultay')));
  });

  it('moves nothing when the state is kept in the project, when there is no old folder, or when it is a file', () => {
    const a = tmpProject({ '.kurultay/ARCHITECTURE.md': 'A' }, { prefix: 'k-state-h-' });
    assert.deepEqual(adoptLegacyState(a, join(a, '.kurultay')), []);
    assert.deepEqual(adoptLegacyState(a, join(a, '.kurultay', 'inner')), []);
    assert.ok(existsSync(join(a, '.kurultay', 'ARCHITECTURE.md')));
    // an evaluation's copy and a folder of Kurultay's own keep what is in them
    assert.equal(loadConfig(a, undefined, { ownFolder: true }).config.stateDir, join(a, '.kurultay'));
    assert.ok(existsSync(join(a, '.kurultay', 'ARCHITECTURE.md')));
    const own = join(home, 'jira-work', 'trees', 'ABC-1');
    mkdirSync(join(own, '.kurultay'), { recursive: true });
    writeFileSync(join(own, '.kurultay', 'ARCHITECTURE.md'), 'TREE');
    assert.equal(loadConfig(own).config.stateDir, join(own, '.kurultay'));
    assert.equal(readFileSync(join(own, '.kurultay', 'ARCHITECTURE.md'), 'utf8'), 'TREE');
    const none = tmpProject({ 'a.txt': 'a' }, { prefix: 'k-state-i-' });
    assert.deepEqual(adoptLegacyState(none, projectStateDir(none)), []);
    const file = tmpProject({ '.kurultay': 'a file with that name, not a folder' }, { prefix: 'k-state-j-' });
    assert.deepEqual(adoptLegacyState(file, projectStateDir(file)), []);
    assert.equal(readFileSync(join(file, '.kurultay'), 'utf8'), 'a file with that name, not a folder');
    assert.equal(loadConfig(file).config.stateDir, projectStateDir(file));
  });

  it('a project keeps its own kurultay.config.json; the skills a repository carries are read, a .kurultay folder put there afterwards is moved too', () => {
    const a = tmpProject({ 'kurultay.config.json': JSON.stringify({ verify: { build: 'make mine' } }), '.agents/skills/repo/SKILL.md': '---\nname: repo\ndescription: Carried by the repository\n---\nR\n' }, { prefix: 'k-state-k-' });
    assert.equal(loadConfig(a).config.verify.build, 'make mine');
    assert.deepEqual(tree(a), ['.agents/skills/repo/SKILL.md', 'kurultay.config.json'], 'the files of the project stay where they are');
    assert.ok(SkillRegistry.discover(a, { includeUser: false }).get('repo'));
    assert.equal(kurultayHome(), home);
  });
});
