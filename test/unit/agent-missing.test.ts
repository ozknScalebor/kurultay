import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { missingAgentText } from '../../src/agents/driver.js';
import { runnableAgent } from '../../src/agents/host.js';
import { AGENTS } from '../../src/agents/specs.js';
import { tmpProject } from '../helpers.js';

describe('an agent whose program is gone from this computer (an antivirus took it after the app was unpacked)', () => {
  const saved = { dir: process.env.KURULTAY_AGENTS_DIR, test: process.env.KURULTAY_TEST_AGENT };
  let dir = '';
  const put = (id: 'opencode' | 'qwen') => {
    const f = join(dir, id, AGENTS[id].bin());
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, '');
  };
  before(() => {
    delete process.env.KURULTAY_TEST_AGENT;
    dir = tmpProject({}, { prefix: 'k-agents-' });
    process.env.KURULTAY_AGENTS_DIR = dir;
  });
  after(() => {
    if (saved.dir === undefined) delete process.env.KURULTAY_AGENTS_DIR;
    else process.env.KURULTAY_AGENTS_DIR = saved.dir;
    if (saved.test !== undefined) process.env.KURULTAY_TEST_AGENT = saved.test;
  });
  it('the work goes on with the other bundled agent, and says why the chosen one could not run (was: the turn failed with "not installed")', () => {
    put('qwen');
    const r = runnableAgent('opencode');
    assert.equal(r.agent, 'qwen');
    assert.match(r.missing ?? '', /^OpenCode is missing on this computer \(.+\)\. It is in Kurultay's package, so something removed it after the app was unpacked – usually an antivirus\./);
  });
  it('the chosen one there: it runs; none there: it stays, with the reason', () => {
    put('opencode');
    assert.deepEqual(runnableAgent('opencode'), { agent: 'opencode' });
    assert.deepEqual(runnableAgent('qwen'), { agent: 'qwen' });
  });
  it('outside the app (a checkout without the agents): how to install them', () => {
    assert.match(missingAgentText('OpenCode', '/src/kurultay/vendor/agents/opencode/bin/opencode', false), /not installed .*fetch-agents/);
    assert.match(missingAgentText('OpenCode', 'C:\\Users\\x\\AppData\\Local\\Temp\\3NU\\resources\\app\\core\\vendor\\agents\\opencode\\opencode.exe'), /antivirus/);
  });
});
