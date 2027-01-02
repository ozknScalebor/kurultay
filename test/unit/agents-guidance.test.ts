import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { stateOf, tmpProject } from '../helpers.js';
import { agentGuidance, tellSkills, turnSkills, turnSkillsText, WORK_STEPS, COMPUTER_NOTE, ENCODING_NOTE, GUIDANCE_HEAD, HELPER_NOTE, LANGUAGE_NOTE, skillsNote } from '../../src/agents/guidance.js';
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

  it('the skills a message asks for: named with $, its words, its name (Turkish suffixes too), the step it asks for – not always, review or hidden ones unless named; a Jira issue gets the step skills in full', () => {
    const root = tmpProject({ 'a.txt': 'x\n' });
    made.push(root);
    const state = stateOf(root);
    const sk = join(state, 'skills');
    skill(sk, 'mimari-ozet', { description: 'Architecture overview', tag: 'analysis' }, 'ANALYSIS-BODY');
    skill(sk, 'test-yazimi', { description: 'How tests are written', tag: 'testing' }, 'TESTING-BODY');
    skill(sk, 'db-rules', { description: 'Database rules', keywords: ['veritabanı', 'sql'] }, 'DB-BODY');
    skill(sk, 'release-notes', { description: 'Release notes' }, 'NOTES-BODY');
    skill(sk, 'house', { description: 'Always', always: true }, 'ALWAYS-BODY');
    skill(sk, 'review-cpp', { description: 'Reviews C++', tag: 'review' }, 'REVIEW-BODY');
    skill(sk, 'secret', { description: 'Hidden', 'disable-model-invocation': true }, 'HIDDEN-BODY');
    const pick = (text: string) => turnSkills(text, root, state).map((x) => `${x.skill.name}:${x.why}`);
    assert.deepEqual(pick('Projeyi analiz et'), ['mimari-ozet:the step']);
    assert.deepEqual(pick('Analyse the architecture please'), ['mimari-ozet:the step']);
    assert.deepEqual(pick('İNCELE'), ['mimari-ozet:the step'], 'a capital İ');
    assert.deepEqual(pick('mimariyi anlat'), ['mimari-ozet:its name']);
    assert.deepEqual(pick('Veritabanını güncelle'), ['db-rules:its words']);
    assert.deepEqual(pick('testleri çalıştır'), ['test-yazimi:the step']);
    assert.deepEqual(pick('run the tests'), ['test-yazimi:the step']);
    assert.deepEqual(pick('$secret ve $review-cpp ve $house'), ['secret:named', 'review-cpp:named', 'house:named']);
    assert.deepEqual(pick('Merhaba, nasılsın?'), []);
    assert.deepEqual(pick('review this'), [], 'a review skill only when named');
    const text = turnSkillsText(turnSkills('analiz', root, state));
    assert.equal(text, '[Kurultay] Skills for this message – the user wrote them for this kind of work; follow them:\n\n## Skill: mimari-ozet\nANALYSIS-BODY');
    assert.equal(turnSkillsText([]), '');
    // a conversation that has one already: only its name again; the log says why each one
    const given: string[] = [];
    assert.deepEqual(tellSkills([], given), { text: '', log: '' });
    assert.deepEqual(tellSkills(turnSkills('analiz', root, state), given), { text, log: 'skill for this message: mimari-ozet (analysis)' });
    const more = tellSkills(turnSkills('analiz, $secret', root, state), given);
    assert.match(more.text, /## Skill: secret\nHIDDEN-BODY\n\n\[Kurultay\] Follow the skill mimari-ozet given earlier/);
    assert.ok(!more.text.includes('ANALYSIS-BODY'));
    assert.deepEqual(given, ['mimari-ozet', 'secret']);
    // a Jira issue goes through every step: the tagged skills in full, the general ones by name
    const jira = agentGuidance(root, state, { steps: WORK_STEPS });
    assert.match(jira.text, /## Skill: mimari-ozet\nANALYSIS-BODY/);
    assert.match(jira.text, /## Skill: test-yazimi\nTESTING-BODY/);
    assert.ok(!jira.text.includes('DB-BODY') && !jira.text.includes('REVIEW-BODY'));
    assert.deepEqual(jira.skills.sort(), ['house', 'mimari-ozet', 'test-yazimi']);
    // a session's first message: the tagged ones by name only – the turn gives them when asked for
    assert.ok(!agentGuidance(root, state).text.includes('ANALYSIS-BODY'));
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
    assert.match(agentGuidance(root, state, { includeUser: false, platform: 'win32', unixShell: true }).text, /## This computer runs Windows\nCommands run in your own bash, which has the Unix tools built in[^\n]*Paths use backslashes: in a command write them in quotes \("C:\\dir\\file"\) or with "\/"\./);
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

  it('a session that may write skills is told where they go: Kurultay\'s skills of the project or of every project, never the project – other runs are not', () => {
    const root = tmpProject({ 'a.txt': 'x\n' });
    made.push(root);
    const state = stateOf(root);
    const plain = agentGuidance(root, state, { includeUser: false, platform: 'linux' }).text;
    const t = agentGuidance(root, state, { includeUser: false, platform: 'linux', writesSkills: join(state, 'skills') }).text;
    assert.equal(t, `${plain}\n\n${skillsNote(join(state, 'skills'), join(kurultayHome(), 'skills'))}`);
    assert.ok(!plain.includes('## Skills you write'));
    assert.match(t, /## Skills you write\nWhen you are asked to write or change a skill, write it into Kurultay's skills – never into the project \(\.opencode, \.qwen/);
    assert.ok(t.includes(`The skills of this project are in ${join(state, 'skills')}; a skill for every project goes into ${join(kurultayHome(), 'skills')}.`));
    assert.match(t, /its other files \(scripts\/, references\/, assets\/\) go beside SKILL\.md in that folder/);
  });

  it('a long set is cut at its size: a skill that does not fit is not given in part nor left out without a word – it is named with its file, and the others are still listed', () => {
    const root = tmpProject({ 'a.txt': 'x\n' });
    made.push(root);
    const state = stateOf(root);
    for (let i = 0; i < 4; i++) skill(join(state, 'skills'), `big-${i}`, { description: `Big ${i}`, always: true }, `BIG-${i} ${'x'.repeat(5000)}`);
    for (let i = 0; i < 9; i++) skill(join(state, 'skills'), `other-${i}`, { description: `Other ${i} ${'y'.repeat(400)}` }, 'OTHER');
    const g = agentGuidance(root, state, { includeUser: false, platform: 'linux' });
    const t = g.text;
    assert.ok(t.length <= 16_000, String(t.length));
    assert.ok(g.skills.length > 0 && g.skills.length < 4, g.skills.join());
    for (let i = 0; i < 4; i++) {
      const inFull = g.skills.includes(`big-${i}`);
      assert.equal(t.includes(`BIG-${i} x`), inFull, `big-${i} is said to be given only when it is`);
      assert.equal(t.includes(`- big-${i}: Big ${i} (${join(state, 'skills', `big-${i}`, 'SKILL.md')})`), !inFull, `big-${i} by its file`);
    }
    assert.match(t, /too long to be given here – read each file before you start/);
    // (no room for the whole list: the descriptions are cut short, no skill is missing)
    for (let i = 0; i < 9; i++) assert.match(t, new RegExp(`- other-${i}: Other ${i} y{60,80}… \\(`));
  });
});
