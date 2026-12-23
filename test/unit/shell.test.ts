import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runShell } from '../../src/util/shell.js';
import { tmpProject } from '../helpers.js';

/** The shell commands of the eval and the build checks: a stop or a time limit ends them with what they started. */
describe('runShell: time limit and stop', () => {
  const slow = process.platform === 'win32' ? 'ping -n 30 127.0.0.1 >nul' : 'sleep 30';

  it('a command over its time limit is ended and says so', async () => {
    const t0 = Date.now();
    const r = await runShell(slow, tmpProject({}), 300);
    assert.equal(r.timedOut, true);
    assert.ok(Date.now() - t0 < 15_000, 'ended long before it would have finished');
  });

  it('a stop ends the command', async () => {
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 200);
    const r = await runShell(slow, tmpProject({}), 60_000, ctl.signal);
    assert.equal(r.timedOut, false);
    assert.notEqual(r.code, 0);
  });

  it('a command whose folder is gone says that it could not start', async () => {
    const r = await runShell(slow, join(tmpProject({}), 'gone'), 10_000);
    assert.equal(r.code, -1);
    assert.match(r.output, /could not start the command/);
  });

  it('the environment given is the one the command sees', async () => {
    const r = await runShell(process.platform === 'win32' ? 'echo %KURULTAY_X%' : 'echo "$KURULTAY_X"', tmpProject({}), 10_000, undefined, { env: { ...process.env, KURULTAY_X: 'from-env' } });
    assert.equal(r.code, 0);
    assert.match(r.output, /from-env/);
  });
});
