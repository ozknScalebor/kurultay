import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { SKILL_TEMPLATE, SkillRegistry, skillTag, stageGuidance } from '../../src/skills/skills.js';
import { fmBool, fmList, fmString, parseFrontmatter } from '../../src/util/frontmatter.js';
import { tmpProject } from '../helpers.js';

const skill = (fm: string, body = 'Steps') => `---\n${fm}\n---\n${body}\n`;

describe('front-matter parser', () => {
  it('handles scalars, quotes, lists, block scalars and nested maps', () => {
    const { data, body, present } = parseFrontmatter(
      [
        '﻿---',
        'name: pdf-tools',
        'description: "Extract \\"text\\" from PDFs"',
        "single: 'it''s'",
        'count: 42',
        'ratio: 1.5',
        'on: yes',
        'off: no',
        'nothing: ~',
        'empty:',
        'inline: [a, "b, c", 3]',
        'emptylist: []',
        'block:',
        '  - x',
        '  - "y"',
        '  -',
        'folded: >',
        '  one',
        '  two',
        'literal: |',
        '  line 1',
        '    line 2',
        'metadata:',
        '  author: me',
        '  version: 2',
        '# a comment',
        'not a key line',
        'trailing: value # comment',
        '---',
        'BODY',
      ].join('\r\n'),
    );
    assert.equal(present, true);
    assert.equal(body, 'BODY');
    assert.equal(data.name, 'pdf-tools');
    assert.equal(data.description, 'Extract "text" from PDFs');
    assert.equal(data.single, "it's");
    assert.equal(data.count, 42);
    assert.equal(data.ratio, 1.5);
    assert.equal(data.on, true);
    assert.equal(data.off, false);
    assert.equal(data.nothing, null);
    assert.deepEqual(data.empty, []);
    assert.deepEqual(data.inline, ['a', 'b, c', 3]);
    assert.deepEqual(data.emptylist, []);
    assert.deepEqual(data.block, ['x', 'y', '']);
    assert.equal(data.folded, 'one two');
    assert.equal(data.literal, 'line 1\n  line 2');
    assert.deepEqual(data.metadata, { author: 'me', version: 2 });
    assert.equal(data.trailing, 'value');
    assert.deepEqual(parseFrontmatter('no front matter'), { data: {}, body: 'no front matter', present: false });
    // (nothing in it: what stands between two lines further down is no front matter)
    for (const nothing of ['---\n---\n', '---\n\n---\n', '---  \r\n---\r\n']) assert.deepEqual(parseFrontmatter(`${nothing}# Title\n\nkey: a rule\n\n---\n\nmore`), { data: {}, body: '# Title\n\nkey: a rule\n\n---\n\nmore', present: true }, JSON.stringify(nothing));
    // (a note behind a quoted text is none of it; one that stands in the quotes is)
    assert.deepEqual(parseFrontmatter(`---\na: "src/**" # the code\nb: 'it''s' # x\nc: "a # b"\nd:\n  - "src/*.ts"   # c\n---\n`).data, { a: 'src/**', b: "it's", c: 'a # b', d: ['src/*.ts'] });
  });

  it('a file with Windows line ends reads as the same text: the body goes on without them', () => {
    const unix = '---\nname: a\ndescription: >\n  two\n  lines\nlanguages: [cpp]\n---\n# Title\n\nRule one.\n```\ncode\n```\n';
    const win = '\uFEFF' + unix.replace(/\n/g, '\r\n');
    assert.deepEqual(parseFrontmatter(win), parseFrontmatter(unix));
    assert.equal(parseFrontmatter(win).body, '# Title\n\nRule one.\n```\ncode\n```\n');
    assert.deepEqual(parseFrontmatter('no front matter\r\nsecond line\r\n'), { data: {}, body: 'no front matter\nsecond line\n', present: false });
    // a lone carriage return inside a line is the text's own
    assert.equal(parseFrontmatter('a\rb').body, 'a\rb');
  });

  it('coerces values with fmString / fmList / fmBool', () => {
    assert.equal(fmString(undefined), undefined);
    assert.equal(fmString(null), undefined);
    assert.equal(fmString(['a', 'b']), 'a, b');
    assert.equal(fmString({ a: 1 }), undefined);
    assert.equal(fmString(3), '3');
    assert.deepEqual(fmList(undefined), []);
    assert.deepEqual(fmList(''), []);
    assert.deepEqual(fmList({ a: 1 }), []);
    assert.deepEqual(fmList([' a ', '', 'b']), ['a', 'b']);
    assert.deepEqual(fmList('"src/**", lib/*.c'), ['src/**', 'lib/*.c']);
    assert.equal(fmBool(true), true);
    assert.equal(fmBool('Yes'), true);
    assert.equal(fmBool('off'), false);
    assert.equal(fmBool('maybe'), undefined);
    assert.equal(fmBool(1), undefined);
  });
});

describe('SkillRegistry discovery', () => {
  it('finds folder and legacy skills in every supported root, with diagnostics', () => {
    const home = tmpProject({
      '.agents/skills/user-only/SKILL.md': skill('name: user-only\ndescription: from home'),
      '.claude/skills/shared/SKILL.md': skill('name: shared\ndescription: home copy'),
    });
    const root = tmpProject({
      '.kurultay/skills/driver/SKILL.md': skill('name: driver\ndescription: Add a new driver\nkeywords: [sürücü, driver]\npaths: ["src/drivers/**"]\nargument-hint: <name>\nallowed-tools: read_file edit_file'),
      '.kurultay/skills/driver/references/api.md': '# API',
      '.kurultay/skills/driver/scripts/gen.sh': 'echo hi',
      '.kurultay/skills/legacy.md': skill('description: an old single-file skill'),
      '.kurultay/skills/README.md': '# not a skill',
      '.kurultay/skills/notes.md': 'plain markdown without description',
      '.claude/skills/shared/SKILL.md': skill('name: shared\ndescription: project copy'),
      '.codex/skills/group/nested-one/SKILL.md': skill('name: nested-one\ndescription: nested two levels'),
      '.qwen/skills/no-desc/SKILL.md': skill('name: no-desc', ''),
      '.goose/skills/body-only/SKILL.md': skill('name: body-only', 'The first line becomes the description'),
      '.opencode/skills/Bad_Name/SKILL.md': skill(`name: Bad_Name\ndescription: ${'x'.repeat(1100)}`, 'w '.repeat(20000)),
      '.github/skills/mismatch/SKILL.md': skill('name: other-name\ndescription: folder name differs'),
      'skills/off/SKILL.md': skill('name: off\ndescription: disabled in front matter\nenabled: false'),
      'skills/secret/SKILL.md': skill('name: secret\ndescription: explicit only\ndisable-model-invocation: true'),
      'skills/always-on/SKILL.md': skill('name: always-on\ndescription: her zaman\nalways: true'),
      'skills/node_modules/x/SKILL.md': skill('name: ignored\ndescription: ignored'),
      'extra/one.md': skill('name: extra-one\ndescription: config path file'),
      'extra-dir/two/SKILL.md': skill('name: extra-two\ndescription: config path dir'),
    });
    const reg = SkillRegistry.discover(root, { home, extraPaths: ['extra/one.md', 'extra-dir', 'missing-dir'], disabled: ['USER-ONLY'] });
    const names = reg.skills.map((s) => s.name).sort();
    assert.deepEqual(names, ['Bad_Name', 'always-on', 'body-only', 'driver', 'extra-one', 'extra-two', 'legacy', 'nested-one', 'other-name', 'secret', 'shared']);
    const driver = reg.get('driver')!;
    assert.equal(driver.format, 'folder');
    assert.equal(driver.source, 'project skills');
    assert.deepEqual(driver.files, ['references/api.md', 'scripts/gen.sh']);
    assert.deepEqual(driver.keywords, ['sürücü', 'driver']);
    assert.deepEqual(driver.paths, ['src/drivers/**']);
    assert.equal(driver.argumentHint, '<name>');
    assert.deepEqual(driver.allowedTools, ['read_file', 'edit_file']);
    assert.equal(reg.get('legacy')!.format, 'file');
    assert.equal(reg.get('shared')!.description, 'project copy', 'project wins over home');
    assert.equal(reg.get('body-only')!.description, 'The first line becomes the description');
    assert.equal(reg.get('extra-one')!.scope, 'config');
    assert.equal(reg.get('$driver'), driver);
    assert.equal(reg.get('/driver'), driver);
    assert.equal(reg.get('skill:DRIVER'), driver);
    const msgs = reg.diagnostics.map((d) => `${d.level}:${d.message}`).join('\n');
    assert.match(msgs, /error:description is required/);
    assert.match(msgs, /lowercase letters/);
    assert.match(msgs, /longer than 1024 characters/);
    assert.match(msgs, /under 5000/);
    assert.match(msgs, /must match the folder name/);
    assert.match(msgs, /name "shared" is taken/);
    assert.match(msgs, /skill path not found/);
    assert.ok(!reg.visible().some((s) => s.name === 'secret'));
    assert.equal(SkillRegistry.empty().size, 0);
    // user skills can be turned off; a home that IS the project is not scanned twice
    assert.ok(!SkillRegistry.discover(root, { home, includeUser: false }).get('user-only'));
    assert.ok(SkillRegistry.discover(root, { home }).get('user-only'));
    const self = SkillRegistry.discover(home, { home });
    assert.equal(self.size, 2);
    assert.equal(self.diagnostics.length, 0, 'home used as project is scanned once');
  });

  it('de-duplicates symlinked skills and follows symlinked folders', (t) => {
    const root = tmpProject({ 'shared-skills/linked/SKILL.md': skill('name: linked\ndescription: via symlink') });
    mkdirSync(join(root, '.agents', 'skills'), { recursive: true });
    mkdirSync(join(root, '.claude', 'skills'), { recursive: true });
    try {
      symlinkSync(join(root, 'shared-skills', 'linked'), join(root, '.agents', 'skills', 'linked'), 'dir');
      symlinkSync(join(root, 'shared-skills', 'linked'), join(root, '.claude', 'skills', 'linked'), 'dir');
      symlinkSync(join(root, 'nowhere'), join(root, '.claude', 'skills', 'dangling'), 'dir');
    } catch {
      t.skip('symlinks not permitted');
      return;
    }
    const reg = SkillRegistry.discover(root, { includeUser: false });
    assert.equal(reg.skills.filter((s) => s.name === 'linked').length, 1);
    assert.ok(!reg.diagnostics.some((d) => /is taken/.test(d.message)), 'same physical file is not a collision');
  });
});

describe('skill selection and rendering', () => {
  const root = tmpProject({
    '.kurultay/skills/driver/SKILL.md': skill('name: driver\ndescription: Procedure for adding a new hardware driver\nkeywords: [sürücü]\npaths: ["src/drivers/**"]\nargument-hint: <name>', 'Driver $ARGUMENTS: {{ args }} steps'),
    '.kurultay/skills/driver/references/api.md': '# API rules',
    '.kurultay/skills/logging/SKILL.md': skill('name: logging\ndescription: Log format rules'),
    '.kurultay/skills/always-on/SKILL.md': skill('name: always-on\ndescription: general rules\nalways: true'),
    '.kurultay/skills/secret/SKILL.md': skill('name: secret\ndescription: secret <job> & "special"\ndisable-model-invocation: true'),
    '.kurultay/skills/c-only/SKILL.md': skill('name: c-only\ndescription: C files only\nalways: true\npaths: ["**/*.c"]'),
  });
  const reg = SkillRegistry.discover(root, { includeUser: false });

  it('matches paths, $mentions and keyword triggers', () => {
    const driver = reg.get('driver')!;
    assert.equal(SkillRegistry.matchesFiles(driver, ['src/drivers/uart.c']), true);
    assert.equal(SkillRegistry.matchesFiles(driver, ['src/app.c']), false);
    assert.equal(SkillRegistry.matchesFiles(reg.get('logging')!, []), true);
    assert.deepEqual(reg.mentioned('use $logging and ($driver) and $missing, $logging again').map((s) => s.name), ['logging', 'driver']);
    assert.deepEqual(reg.triggered('Yeni SÜRÜCÜ yaz').map((s) => s.name), ['driver']);
    assert.deepEqual(reg.triggered('yüksürücü'), [], 'keywords match at word starts only');
    assert.ok(reg.score(driver, 'I want to add a new hardware driver') >= 0.25);
    assert.equal(reg.score(driver, ''), 0);
  });

  it('renders the catalogue, bodies with arguments and supporting files', () => {
    const cat = reg.catalogue({ files: ['src/app.js'], exclude: ['always-on'], recommended: ['logging'] });
    assert.match(cat, /<available_skills>/);
    assert.match(cat, /<skill><name>logging<\/name><description>Log format rules<\/description><\/skill>/);
    assert.match(cat, /Recommended for this task: logging/);
    assert.ok(!cat.includes('driver'), 'path-conditional skill hidden for unrelated files');
    assert.ok(!cat.includes('secret'));
    assert.ok(!cat.includes('always-on'));
    assert.match(reg.catalogue(), /<arguments>&lt;name&gt;<\/arguments>/);
    assert.equal(SkillRegistry.empty().catalogue(), '');
    const body = reg.render(reg.get('driver')!, 'uart');
    assert.match(body, /^<skill name="driver" source="project skills">/);
    assert.match(body, /Driver uart: uart steps/);
    assert.match(body, /- references\/api\.md/);
    assert.ok(!body.includes('keywords:'), 'front matter stripped');
    assert.match(reg.readFile(reg.get('driver')!, 'references/api.md'), /API rules/);
    assert.throws(() => reg.readFile(reg.get('driver')!, '../logging/SKILL.md'), /outside the skill folder/);
    assert.throws(() => reg.readFile(reg.get('driver')!, 'references/none.md'), /no such skill file: .*references\/api\.md/);
    assert.throws(() => reg.readFile(reg.get('logging')!, 'x.md'), /Available: -/);
    const tpl = SKILL_TEMPLATE('new-job', 'Description of the new job');
    assert.match(tpl, /^---\nname: new-job\ndescription: Description of the new job\n/);
    assert.equal(parseFrontmatter(tpl).data.name, 'new-job');
  });

});

describe('skill files on disk', () => {
  it('reads CRLF SKILL.md files', () => {
    const root = tmpProject({});
    mkdirSync(join(root, '.agents', 'skills', 'crlf'), { recursive: true });
    writeFileSync(join(root, '.agents', 'skills', 'crlf', 'SKILL.md'), '---\r\nname: crlf\r\ndescription: windows line endings\r\n---\r\nBody\r\n');
    const reg = SkillRegistry.discover(root, { includeUser: false });
    assert.equal(reg.get('crlf')?.description, 'windows line endings');
    assert.match(reg.render(reg.get('crlf')!), /Body/);
  });
});

describe('skill tags: each skill at its step', () => {
  const root = tmpProject({
    '.agents/skills/style/SKILL.md': skill('name: style\ndescription: Code style\ntag: coding', 'Use tabs.'),
    '.agents/skills/mvn/SKILL.md': skill('name: mvn\ndescription: Maven offline\ntags: [build]', 'Use the mirror.'),
    '.agents/skills/tests/SKILL.md': skill('name: tests\ndescription: How to test\ntag: test', 'Run unit tests only.'),
    '.agents/skills/review/SKILL.md': skill('name: review\ndescription: Review list\ntag: review\nkeywords: [uart]', 'Check locks.'),
    '.agents/skills/plain/SKILL.md': skill('name: plain\ndescription: Plain\nkeywords: [uart]', 'Old style.'),
    '.agents/skills/weird/SKILL.md': skill('name: weird\ndescription: Unknown tag\ntag: dance', 'x'),
  });
  const reg = SkillRegistry.discover(root, { includeUser: false });

  it('reads the tag (aliases too); an unknown or missing one is general', () => {
    assert.deepEqual(Object.fromEntries(reg.visible().map((s) => [s.name, s.tag])), { mvn: 'build', plain: 'general', review: 'review', style: 'coding', tests: 'testing', weird: 'general' });
    assert.equal(skillTag('Commit'), 'deliver');
    assert.equal(skillTag(undefined), 'general');
  });

  it('the text of a step\'s skills, for its prompt', () => {
    const g = stageGuidance(reg, ['review']);
    assert.match(g, /^# SKILLS FOR THIS STEP/);
    assert.match(g, /## review\nCheck locks\./);
    assert.doesNotMatch(g, /name: review/, 'without the frontmatter');
    assert.equal(stageGuidance(reg, ['deliver']), '');
  });
});
