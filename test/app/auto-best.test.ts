import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * The picker's Auto names the model a new session takes: after the models are changed in Settings, or measured again by
 * a test of the models, it is ranked again at once – it named a model of the settings before for up to 30 s.
 */

describe('Auto\'s best model after the models change', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-app-best', ['m1', 'm2']);
    svc = kit.service();
  });
  after(async () => kit?.close());

  const best = async () => ((await svc.call('models.list')) as { best?: string }).best;

  it('the first model is the main one; another put first in Settings is Auto\'s best at once; one put first by hand is after a test of the models', async () => {
    assert.equal(await best(), 'm1');
    await svc.call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m2', 'm1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } });
    assert.equal(await best(), 'm2', 'ranked again when the settings are saved');
    // the configuration written by hand: the models' test ranks them again
    const file = join(kit.home, 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    for (const ep of cfg.endpoints ?? []) if (Array.isArray(ep.models)) ep.models = [...ep.models].reverse();
    if (Array.isArray(cfg.models)) cfg.models = [...cfg.models].reverse();
    writeFileSync(file, JSON.stringify(cfg));
    assert.equal(await best(), 'm2', 'kept a while');
    await svc.call('test.models', { kind: 'quick' });
    assert.equal(await best(), 'm1', 'ranked again after the test of the models');
  });
});
