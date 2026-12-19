import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ctl, fake, issue, lines, repoUrl, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { fromServer, onServer, say, write } from './jira-scenario-kit.js';


/**
 * After the agent's last answer, the commit, the push and the merge request go on at once: they do not wait for the
 * agent's process to end (one that does not end by itself was given 1.5 s before it is killed, and the issue waited).
 */

useJiraKit();

describe('an Auto issue does not wait for its agent to end', () => {
  it('the agent\'s process never ends: the merge request is opened anyway', async () => {
    fake.issues.push(issue('ABC-93', 'Add a flag', 'Write flags/f.js.'));
    ctl.script = (user, step) => (/ABC-93: Add a flag/.test(user) ? [write('flags/f.js', 'export const F = true;\n')][step] ?? say('flags/f.js is written.') : undefined);
    const host = await (svc as unknown as { agentHost(): Promise<{ end: (...a: unknown[]) => Promise<void> }> }).agentHost();
    const real = host.end;
    host.end = () => new Promise<void>(() => {});
    try {
      await svc.call('jira.run', { key: 'ABC-93', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
      const v = await until(async () => {
        const x = await view('ABC-93');
        return x.row.state !== 'running' ? x : undefined;
      }, 20_000, 'the end of ABC-93 while its agent has not ended');
      assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
      const branch = fake.mrs.find((m) => /ABC-93/.test(m.source_branch))!.source_branch;
      assert.deepEqual(onServer(branch, 'main').files, ['flags/f.js']);
    } finally {
      host.end = real;
    }
  });
});
