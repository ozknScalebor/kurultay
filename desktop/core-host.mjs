// Kurultay's core in a process of its own (an Electron utility process). Indexing a repository,
// reading and writing files, analysing and running git all happen here, so however long a step
// takes, the window stays responsive. The main process forwards the window's calls and gets
// the changes back as messages.
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserNetwork } from './network.mjs';

// a promise that fails with nobody to hear it is written down – Node would end the process with it, and the window
// would lose its core in the middle of the work
process.on('unhandledRejection', (e) => console.error('Kurultay core: a step failed unheard:', e instanceof Error ? e.stack ?? e.message : e));

const here = dirname(fileURLToPath(import.meta.url));
const port = process.parentPort;
const { net } = createRequire(import.meta.url)('electron');
const network = browserNetwork(net);

const core = await import(pathToFileURL(join(here, 'core', 'dist', 'src', 'desktop', 'service.js')).href);
// the git server is read in the background every 5 min: the mark at the foot says whether it answers
// (--again: the core stopped by itself and the window is open still)
const service = new core.DesktopService({ gitLookMs: 5 * 60_000, windowOpen: process.argv.includes('--again') });
service.on('change', (c) => port.postMessage({ type: 'change', c }));
service.on('notify', (n) => port.postMessage({ type: 'notify', n }));

port.on('message', async (e) => {
  const m = e.data ?? {};
  if (m.type === 'call') {
    try {
      const value = m.method === 'host.info' ? { network, process: 'utility', pid: process.pid } : await service.call(String(m.method), m.params && typeof m.params === 'object' ? m.params : {});
      port.postMessage({ type: 'reply', id: m.id, ok: true, value });
    } catch (err) {
      port.postMessage({ type: 'reply', id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  } else if (m.type === 'resumeWatch') {
    // Jira, GitLab and the models are tested by themselves when the app opens – first: the models'
    // test starts at once, and the Jira queue and watch wait for it
    if (process.env.KURULTAY_NO_STARTUP_CHECKS !== '1') void service.startupChecks();
    service.resumeWatch();
  }
  else if (m.type === 'dispose') {
    await service.dispose().catch(() => undefined);
    port.postMessage({ type: 'disposed' });
  }
});

port.postMessage({ type: 'ready' });
