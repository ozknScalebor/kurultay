import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { tmpProject } from '../helpers.js';
import { TEST_AGENT } from '../desktop-agent.js';

/**
 * A short name for a model (Settings › Models): config.json keeps it on the model's entry as
 * {"id", "alias"}, the screen reads it back, the status gives it to the sidebar and the model
 * menus, and the server is still asked by the model's own name.
 */

const home = tmpProject({}, { prefix: 'k-desktop-alias-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

type View = { access: { models: string[]; aliases?: Record<string, string> }; configPath: string };
type Status = { models: Array<{ name: string; alias?: string; ok?: boolean }> };

describe('desktop service: model short names', () => {
  let mock: MockServerHandle;
  let svc: DesktopService;
  const asked: string[] = [];
  before(async () => {
    mock = await startMockServer([
      { id: 'qwen3-coder-480b-a35b-instruct-fp8', quality: 'good', tools: true, ctx: 65_536, handler: () => (asked.push('long'), undefined) },
      { id: 'small', quality: 'good', tools: true, ctx: 65_536 },
    ]);
    svc = new DesktopService({});
  });
  after(async () => {
    await svc?.dispose();
    await mock?.close();
  });

  const LONG = 'qwen3-coder-480b-a35b-instruct-fp8';
  const save = (models: string[], aliases?: Record<string, string>) =>
    svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models, ...(aliases ? { aliases } : {}), helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } }) as Promise<{ view: View }>;

  it('is written on the model entry, read back by the screen and given by the status', async () => {
    const saved = await save([LONG, 'small'], { [LONG]: '  Qwen 480B ', small: '' });
    const raw = JSON.parse(readFileSync(saved.view.configPath, 'utf8'));
    assert.deepEqual(raw.models, [{ id: LONG, alias: 'Qwen 480B' }, 'small'], 'trimmed; a model without one stays a plain name');
    assert.deepEqual(saved.view.access.models, [LONG, 'small']);
    assert.deepEqual(saved.view.access.aliases, { [LONG]: 'Qwen 480B' });
    const got = (await svc.call('settings.get')) as View;
    assert.deepEqual(got.access.aliases, { [LONG]: 'Qwen 480B' });
    const st = (await svc.call('status.get')) as Status;
    assert.deepEqual(st.models.map((m) => [m.name, m.alias]), [[LONG, 'Qwen 480B'], ['small', undefined]]);
    assert.ok(!('alias' in st.models[1]), 'no empty alias for a model without one');
  });

  it('the server is still asked by the model name', async () => {
    asked.length = 0;
    const r = (await svc.call('test.models', { kind: 'quick' })) as { rows: Array<{ name: string; reachable: boolean }> };
    assert.deepEqual(r.rows.map((x) => [x.name, x.reachable]), [[LONG, true], ['small', true]]);
    assert.ok(asked.length > 0, 'the long model was asked under its own name');
  });

  it('other settings of the model entry stay; taking the alias away leaves them', async () => {
    const path = ((await svc.call('settings.get')) as View).configPath;
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    raw.models = [{ id: LONG, alias: 'Qwen 480B', maxConcurrency: 3 }, 'small'];
    writeFileSync(path, JSON.stringify(raw, null, 2));
    let saved = await save([LONG, 'small'], { [LONG]: 'Q480', small: 'S' });
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).models, [{ id: LONG, alias: 'Q480', maxConcurrency: 3 }, { id: 'small', alias: 'S' }]);
    saved = await save([LONG, 'small'], {});
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).models, [{ id: LONG, maxConcurrency: 3 }, 'small'], 'the alias goes, the rest stays');
    assert.deepEqual(saved.view.access.aliases, {});
  });

  it('a blank alias written by hand is no alias', async () => {
    const path = ((await svc.call('settings.get')) as View).configPath;
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    raw.models = [{ id: LONG, alias: 'Q', maxConcurrency: 3 }, { id: 'small', alias: '   ' }];
    writeFileSync(path, JSON.stringify(raw, null, 2));
    assert.deepEqual(((await svc.call('settings.get')) as View).access.aliases, { [LONG]: 'Q' });
    const st = (await svc.call('status.get')) as Status;
    assert.ok(!('alias' in st.models[1]));
    raw.models = [{ id: LONG, maxConcurrency: 3 }, 'small'];
    writeFileSync(path, JSON.stringify(raw, null, 2));
  });

  it('a save without aliases (an earlier screen) keeps the entries as they are', async () => {
    const path = ((await svc.call('settings.get')) as View).configPath;
    await save([LONG, 'small'], { [LONG]: 'Q' });
    await save([LONG, 'small']);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).models, [{ id: LONG, alias: 'Q', maxConcurrency: 3 }, 'small']);
  });
});
