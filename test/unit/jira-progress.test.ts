import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatJiraLine, plainLine, type JiraLineKind } from '../../src/integrations/jira-progress.js';

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

describe('Jira progress lines', () => {
  it('draws a heading per issue, labels, steps and symbols – long text goes on in the next line', () => {
    const head = strip(formatJiraLine('YNAVYS-3883\tSilah Muhimmat > Atesleme Bilgileri ekranindaki SARP-35 bilgileri tablosunda islevsel imha uygulandi', 'issue', 60));
    assert.match(head, /^\n── YNAVYS-3883 ─+\nSilah Muhimmat > Atesleme Bilgileri ekranindaki SARP-35\nbilgileri tablosunda islevsel imha uygulandi$/);
    assert.match(strip(formatJiraLine('1 issue to do: A-1 (new)', 'pass', 60)), /^\n── Jira ─+\n {2}1 issue to do: A-1 \(new\)$/);
    assert.equal(strip(formatJiraLine('branch\tkurultay/A-1 → dev (new)', 'info', 60)), '  branch   kurultay/A-1 → dev (new)');
    assert.equal(strip(formatJiraLine('0:45\tstep 3 · reading Foo.java', 'step', 60)), '   0:45  step 3 · reading Foo.java');
    const warn = strip(formatJiraLine('no model answered for 120 minutes – paused; the next issue goes on, this one continues later', 'warn', 60));
    assert.deepEqual(warn.split('\n'), ['  ⚠ no model answered for 120 minutes – paused; the next', '    issue goes on, this one continues later']);
    for (const [k, sym] of [['ok', '✓'], ['fail', '✗'], ['change', '↻']] as Array<[JiraLineKind, string]>) assert.ok(strip(formatJiraLine('x', k, 60)).startsWith(`  ${sym} x`));
    assert.equal(formatJiraLine('as is', 'plain'), 'as is');
    // the log file: no colours, a marker per kind
    assert.equal(plainLine('A-1\tsummary', 'issue'), '== A-1  summary');
    assert.equal(plainLine('careful', 'warn'), '! careful');
    assert.equal(plainLine('broke', 'fail'), 'x broke');
    assert.equal(plainLine('repo\turl', 'info'), 'repo  url');
  });

});
