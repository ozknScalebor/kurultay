import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { stateOf, tmpProject } from '../helpers.js';
import { agentGuidance, COMPUTER_NOTE, ENCODING_NOTE, GUIDANCE_HEAD, HELPER_NOTE, LANGUAGE_NOTE } from '../../src/agents/guidance.js';
import { kurultayHome } from '../../src/config.js';

/** a skill folder with its SKILL.md */
function skill(root: string, name: string, front: Record<string, string | boolean | string[]>, body: string): string {
  const fm = Object.entries({ name, ...front })
    .map(([k, v]) => (Array.isArray(v) ? `${k}: [${v.join(', ')}]` : `${k}: ${v}`))
    .join('\n');
  const file = join(root, name, 'SKILL.md');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `---\n${fm}\n---\n${body}\n`);
  return file;
}

describe('agents: what a new session is told about the project (skills, rules, commands)', () => {
  let home: string;
  let oldHome: string | undefined;
  const made: string[] = [];
  beforeEach(() => {
    // the user's own folders (~/.agents/skills …) of the test
    oldHome = process.env.HOME;
    home = mkdtempSync(join(tmpdir(), 'k-user-'));
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    made.push(home);
  });
  afterEach(() => {
    process.env.HOME = oldHome;
    process.env.USERPROFILE = oldHome;
    rmSync(join(kurultayHome(), 'skills'), { recursive: true, force: true });
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('every kind of skill reaches the agent: always ones in full, the others by name with their file; review, hidden and disabled ones do not', () => {
    const root = tmpProject({ 'a.txt': 'x\n' });
    made.push(root);
    const state = stateOf(root);
    const imported = mkdtempSync(join(tmpdir(), 'k-imported-'));
    made.push(imported);
    // the Skills screen: global (Kurultay's home), this project's (Kurultay's folder for it)
    skill(join(kurultayHome(), 'skills'), 'global-always', { description: 'Global rules', always: true }, 'GLOBAL-ALWAYS-BODY');
    const globalOther = skill(join(kurultayHome(), 'skills'), 'global-other', { description: 'A global skill' }, 'GLOBAL-OTHER-BODY');
    skill(join(state, 'skills'), 'project-always', { description: 'Project rules', always: true, tag: 'coding' }, 'PROJECT-ALWAYS-BODY');
    const keyword = skill(join(state, 'skills'), 'project-keyword', { description: 'For the database', keywords: ['sql', 'migration'], paths: ['db/**'] }, 'KEYWORD-BODY');
    const deliver = skill(join(state, 'skills'), 'commit-names', { description: 'How commits are named', tag: 'deliver' }, 'DELIVER-BODY');
    // a folder added in the settings (skills.paths), the user's own folder, and what the repository carries
    const extra = skill(imported, 'team-style', { description: 'The team style' }, 'TEAM-BODY');
    const user = skill(join(home, '.agents', 'skills'), 'my-habits', { description: 'My habits' }, 'USER-BODY');
    const repo = skill(join(root, '.agents', 'skills'), 'repo-build', { description: 'How this repository builds' }, 'REPO-BODY');
    const repoClaude = skill(join(root, '.claude', 'skills'), 'repo-claude', { description: 'From the .claude folder', always: true }, 'REPO-CLAUDE-BODY');
    // not for a session: a review skill (reviews choose them), a hidden one, a disabled one
    skill(join(state, 'skills'), 'review-cpp', { description: 'Reviews C++', tag: 'review' }, 'REVIEW-BODY');
    skill(join(state, 'skills'), 'secret', { description: 'Not for the model', 'disable-model-invocation': true }, 'HIDDEN-BODY');
    skill(join(state, 'skills'), 'switched-off', { description: 'Disabled' }, 'DISABLED-BODY');

    const g = agentGuidance(root, state, { extraPaths: [imported], disabled: ['switched-off'], includeUser: true, platform: 'linux' });
    const t = g.text;
    assert.match(t, /^\[Kurultay\] Instructions for this project/);
    for (const [name, body] of [['global-always', 'GLOBAL-ALWAYS-BODY'], ['project-always', 'PROJECT-ALWAYS-BODY'], ['repo-claude', 'REPO-CLAUDE-BODY']]) assert.match(t, new RegExp(`## Skill: ${name}\\n${body}`), `${name} in full`);
    assert.deepEqual(g.skills.sort(), ['global-always', 'project-always', 'repo-claude']);
    const listed = (name: string, desc: string, file: string) => assert.ok(t.includes(`- ${name}: ${desc}`) && t.includes(`(${file})`), `${name} by name with its file:\n${t}`);
    listed('global-other', 'A global skill', globalOther);
    listed('project-keyword', 'For the database [words: sql, migration; files: db/**]', keyword);
    listed('commit-names', 'How commits are named', deliver);
    listed('team-style', 'The team style', extra);
    listed('my-habits', 'My habits', user);
    listed('repo-build', 'How this repository builds', repo);
    void repoClaude;
    for (const body of ['GLOBAL-OTHER-BODY', 'KEYWORD-BODY', 'DELIVER-BODY', 'TEAM-BODY', 'USER-BODY', 'REPO-BODY']) assert.ok(!t.includes(body), `${body}: only the name, the agent reads the file`);
    for (const gone of ['review-cpp', 'REVIEW-BODY', 'secret', 'HIDDEN-BODY', 'switched-off', 'DISABLED-BODY']) assert.ok(!t.includes(gone), `${gone} is not given`);
    // the agent may read the skills' folders without asking
    for (const dir of [join(kurultayHome(), 'skills'), join(state, 'skills'), join(imported, 'team-style'), join(home, '.agents', 'skills', 'my-habits')]) assert.ok(g.readRoots.includes(dir), dir);
    // the user's own folders only when Settings › Agents says so
    assert.ok(!agentGuidance(root, state, { extraPaths: [imported], includeUser: false, platform: 'linux' }).text.includes('my-habits'));
  });

  it('rules (not the review ones) in full, the build commands; the computer and the language of the answers always – on Windows with a note about Unix tools', () => {
    const root = tmpProject({ 'a.txt': 'x\n' });
    made.push(root);
    const state = stateOf(root);
    // nothing written in Kurultay: still the computer the commands run on (the agents did not all take it into account)
    assert.equal(agentGuidance(root, state, { includeUser: false, platform: 'linux' }).text, `${GUIDANCE_HEAD}\n\n## This computer runs Linux\nCommands run in a Unix shell.\n\n${LANGUAGE_NOTE}\n\n${ENCODING_NOTE}\n\n${HELPER_NOTE}\n\n${COMPUTER_NOTE}`);
    assert.match(COMPUTER_NOTE, /do not fetch anything from the internet[\s\S]*~\/\.m2[\s\S]*say what it is and go on/);
    assert.match(HELPER_NOTE, /delete it before you end your turn[\s\S]*leave the project as it was/);
    assert.match(LANGUAGE_NOTE, /^## Language\nAnswer in the language the person writes in/);
    assert.match(ENCODING_NOTE, /Windows-1254[\s\S]*Kurultay puts the file's encoding and its letters back after each edit\. Never write letters you cannot see/);
    assert.match(agentGuidance(root, state, { includeUser: false, platform: 'darwin' }).text, /## This computer runs macOS\nCommands run in a Unix shell on macOS: the tools are the BSD ones/);
    // an agent that runs its commands in its own bash, with the Unix tools: not told they are missing
    assert.match(agentGuidance(root, state, { includeUser: false, platform: 'win32', unixShell: true }).text, /## This computer runs Windows\nCommands run in your own bash, which has the Unix tools built in/);
    const win = agentGuidance(root, state, { includeUser: false, platform: 'win32' }).text;
    assert.match(win, /## This computer runs Windows\nCommands run on Windows: Unix tools such as tail/);
    mkdirSync(join(state, 'rules'), { recursive: true });
    writeFileSync(join(state, 'rules', 'naming.md'), 'Use camelCase.\n');
    writeFileSync(join(state, 'rules', 'review_rules.md'), 'REVIEW-RULE\n');
    writeFileSync(join(state, 'rules', 'empty.md'), '  \n');
    const t = agentGuidance(root, state, { includeUser: false, platform: 'linux', commands: { build: 'make', test: ' make test ', lint: '' } }).text;
    assert.match(t, /## Build and tests of this project\n.*\n- Build: `make`\n- Tests: `make test`$/m);
    assert.ok(!t.includes('Lint'));
    assert.match(t, /## Rule: naming\nUse camelCase\./);
    assert.ok(!t.includes('REVIEW-RULE') && !t.includes('Rule: empty'));
    assert.ok(!t.includes('runs Windows'), 'no Windows note on Linux');
  });

  it('a long set is cut at its size: what does not fit is left out whole', () => {
    const root = tmpProject({ 'a.txt': 'x\n' });
    made.push(root);
    const state = stateOf(root);
    for (let i = 0; i < 4; i++) skill(join(state, 'skills'), `big-${i}`, { description: `Big ${i}`, always: true }, `BIG-${i} ${'x'.repeat(5000)}`);
    const t = agentGuidance(root, state, { includeUser: false, platform: 'linux' }).text;
    assert.ok(t.length <= 12_000, String(t.length));
    assert.ok(t.includes('BIG-0') && t.includes('BIG-1') && !t.includes('BIG-3'));
  });
});
