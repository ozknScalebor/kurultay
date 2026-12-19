import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { NEW_SKILL, saveSkill, withTitle } from '../../src/desktop/skills.js';
import { tmpProject } from '../helpers.js';

/** A skill's title (`# <name>`, the first line after its frontmatter) follows its name; a title the person wrote stays. */
describe('skills: the title follows the name', () => {
  it('the new skill\'s title, or the one of a name it had, becomes the new name – with CRLF, spaces around it, no frontmatter', () => {
    assert.equal(withTitle(NEW_SKILL('new-skill', 'd'), 'test', ['new-skill']), '---\nname: new-skill\ndescription: d\n---\n# test\n\n1. First step.\n2. Second step.\n');
    assert.equal(withTitle('---\r\nname: a\r\n---\r\n\r\n#  old-one  \r\nbody', 'b', ['old-one']), '---\r\nname: a\r\n---\r\n\r\n# b\r\nbody');
    assert.equal(withTitle('# a\nbody', 'b', ['a']), '# b\nbody');
  });

  it('stays: a title the person wrote, one that is not the first line, a second heading, the name already', () => {
    const mine = '---\nname: a\n---\n# How to write drivers\n';
    assert.equal(withTitle(mine, 'b', ['a', 'new-skill']), mine);
    const later = '---\nname: a\n---\nIntro.\n# a\n';
    assert.equal(withTitle(later, 'b', ['a']), later);
    const sub = '---\nname: a\n---\n## a\n';
    assert.equal(withTitle(sub, 'b', ['a']), sub, 'a second-level heading is not the title');
    assert.equal(withTitle('# b\n', 'b', ['b']), '# b\n');
    assert.equal(withTitle('# x\n', 'b', [undefined, '']), '# x\n');
  });

  it('saved: a new skill named in the box gets its name in the frontmatter and the title; renamed, both follow; a title of its own stays', () => {
    const dir = tmpProject({}, { prefix: 'k-skill-title-' });
    const base = { dir, tag: 'general' as const, enabled: true, always: false, keywords: [] };
    const read = (n: string) => readFileSync(join(dir, n, 'SKILL.md'), 'utf8');
    saveSkill({ ...base, name: 'test', body: NEW_SKILL('new-skill', 'When to use it.') });
    assert.match(read('test'), /^---\nname: test\n(.|\n)*---\n# test\n\n1\. First step\./);
    assert.doesNotMatch(read('test'), /new-skill/);
    saveSkill({ ...base, name: 'renamed', previous: 'test', body: read('test') });
    assert.match(read('renamed'), /\nname: renamed\n(.|\n)*\n# renamed\n/);
    saveSkill({ ...base, name: 'third', previous: 'renamed', body: read('renamed').replace('# renamed', '# My rules') });
    assert.match(read('third'), /\nname: third\n(.|\n)*\n# My rules\n/);
  });
});
