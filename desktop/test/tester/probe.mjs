// What the tester sees of the app while it works, all on one clock (Date.now of this machine):
//   - the window: a recorder in the page writes down every change of what a person sees (the screen, the
//     heading, Stop / Send, the agent's question, the steps of the last turn, toasts, dialogs, the marks of
//     the side bar) and the page's long tasks (a frozen window);
//   - the app's change events (window.kurultay.onChange) – what the core tells the window;
//   - every call of the window to the core, timed in the main process (ipcMain 'call').

/** installed in the page; idempotent (a reload installs it again) */
export const PAGE_RECORDER = () => {
  if (window.__tester) return;
  const T = (window.__tester = { ui: [], changes: [], longtasks: [], toasts: [], last: '' });
  const vis = (el) => !!el && el.getClientRects().length > 0 && window.getComputedStyle(el).visibility !== 'hidden';
  const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const byName = (re) => [...document.querySelectorAll('button')].filter((b) => vis(b) && re.test((b.getAttribute('aria-label') ?? b.textContent ?? '').trim()));
  const snap = () => {
    const lastTurn = [...document.querySelectorAll('.turns .turn, .conv .turn')].pop();
    const send = byName(/^Send$/)[0];
    const msg = document.querySelector('[aria-label="Message"]');
    const asks = document.querySelector('[role="group"][aria-label="The agent asks"]');
    const dialogs = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter(vis).map((d) => d.getAttribute('aria-label') ?? txt(d.querySelector('h2,h3,header')).slice(0, 40));
    return {
      screen: location.hash.replace(/\/[^/]{16,}$/, '/…'),
      head: txt(document.querySelector('main h1, main h2, main .pagehead h1, main .sessionhead')).slice(0, 60),
      stop: byName(/^Stop/).length > 0,
      activity: (() => { const a = document.querySelector('[role="status"][aria-label="What the agent does now"]'); return a && vis(a) ? txt(a).replace(/Stop$/, '').replace(/…?\s*(\d+:)?\d+s?$/, '').trim().slice(0, 60) || 'on' : ''; })(),
      send: send ? (send.disabled ? 'off' : 'on') : '-',
      box: msg ? (msg.disabled ? 'off' : 'on') : '-',
      asks: asks && vis(asks) ? txt(asks).slice(0, 80) : '',
      turns: document.querySelectorAll('.turns .turn, .conv .turn').length,
      steps: lastTurn ? lastTurn.querySelectorAll('.fstep').length : 0,
      stepSum: txt(lastTurn?.querySelector('.fstage .sth .sum')).slice(0, 30),
      running: lastTurn ? !!lastTurn.querySelector('.caret, .spin, [data-running="true"], .fstage .sth .mk.run') : false,
      pending: document.querySelectorAll('.pending, [data-pending]').length,
      result: txt(lastTurn?.querySelector('.result, .outcome, .changed')).slice(0, 80),
      dialogs: dialogs.join(' | '),
      marks: [...document.querySelectorAll('.side .smark')].map((m) => m.className.replace('smark', '').trim()).join(','),
    };
  };
  let queued = false;
  const record = () => {
    queued = false;
    const s = snap();
    const k = JSON.stringify(s);
    if (k === T.last) return;
    T.last = k;
    T.ui.push({ t: Date.now(), ...s });
    if (T.ui.length > 20000) T.ui.splice(0, 5000);
  };
  new window.MutationObserver((ms) => {
    for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList?.contains('toast')) T.toasts.push({ t: Date.now(), text: txt(n), error: n.classList.contains('err') || n.classList.contains('error') });
    if (!queued) {
      queued = true;
      window.requestAnimationFrame(record);
      setTimeout(() => queued && record(), 120);
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true, attributeFilter: ['disabled', 'class', 'aria-expanded', 'aria-pressed', 'hidden'] });
  window.addEventListener('hashchange', record);
  try {
    new window.PerformanceObserver((l) => {
      for (const e of l.getEntries()) T.longtasks.push({ t: Math.round(window.performance.timeOrigin + e.startTime), ms: Math.round(e.duration) });
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    /* no long task timing here */
  }
  window.kurultay.onChange((c) => T.changes.push({ t: Date.now(), topic: c.topic, id: c.id }));
  record();
};

/** takes what the page recorded since the last drain */
export async function drainPage(w) {
  return w.evaluate(() => {
    const T = window.__tester;
    if (!T) return { ui: [], changes: [], longtasks: [], toasts: [] };
    const out = { ui: T.ui, changes: T.changes, longtasks: T.longtasks, toasts: T.toasts };
    T.ui = [];
    T.changes = [];
    T.longtasks = [];
    T.toasts = [];
    return out;
  }).catch(() => ({ ui: [], changes: [], longtasks: [], toasts: [] }));
}

/** the window's calls to the core, timed in the main process */
export async function wrapCalls(app) {
  return app.evaluate(({ ipcMain }) => {
    if (globalThis.__testerCalls) return 'already';
    globalThis.__testerCalls = [];
    const handlers = ipcMain._invokeHandlers;
    const h = handlers?.get?.('call');
    if (!h) return 'no handler map';
    const wrapped = async (e, method, params) => {
      // the tester's own looks at the core (marked __tester) are not the app's calls
      if (params && params.__tester) {
        const { __tester, ...rest } = params;
        void __tester;
        return h(e, method, rest);
      }
      const t = Date.now();
      const r = await h(e, method, params);
      const brief = method === 'sessions.send' || method === 'goals.add' || method === 'jira.run' ? JSON.stringify(params ?? {}).slice(0, 160) : undefined;
      globalThis.__testerCalls.push({ t, end: Date.now(), method, ok: r?.ok !== false, error: r?.ok === false ? r.error : undefined, brief });
      return r;
    };
    handlers.set('call', wrapped);
    return 'wrapped';
  });
}
export async function drainCalls(app) {
  return app.evaluate(() => {
    const c = globalThis.__testerCalls ?? [];
    globalThis.__testerCalls = [];
    return c;
  }).catch(() => []);
}
