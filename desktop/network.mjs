// The network as the browser has it, for Kurultay's core (models, Jira, GitLab API): requests go
// through Chromium's network stack, so the Windows proxy settings (also PAC and the proxy's
// sign-in) and the certificates of the Windows store – the company certificate – apply as in the
// browser. Node's own fetch knows neither. KURULTAY_NODE_FETCH=1 keeps Node's fetch; a port
// Chromium refuses to open (ERR_UNSAFE_PORT) goes through Node's fetch too, which then trusts the
// system store as well.
// On Windows 11 Chromium takes a random port for each connection, and now and then Windows has none to give at that
// moment ("connect" fails with WSAENOBUFS, ERR_NO_BUFFER_SPACE: 8 of 565,000 requests on GitHub's machines, and each
// second try went through; Chromium 156 does not try again itself, later ones do). Nothing was sent: it is asked again
// here, a write, too.
import tls from 'node:tls';

/** how often a request that got no port is asked again */
const PORT_TRIES = 3;

/** Returns "browser" or "node": which fetch Kurultay's requests use. */
export function browserNetwork(net) {
  try {
    tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])]);
  } catch {
    /* older runtime: NODE_EXTRA_CA_CERTS still works */
  }
  if (process.env.KURULTAY_NODE_FETCH === '1' || !net?.fetch) return 'node';
  const nodeFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    for (let n = 0; ; n++) {
      try {
        return await net.fetch(input instanceof URL ? input.href : input, init);
      } catch (e) {
        const said = e instanceof Error ? e.message : String(e);
        if (/ERR_UNSAFE_PORT/.test(said)) return nodeFetch(input, init);
        if (!/ERR_NO_BUFFER_SPACE|ERR_ADDRESS_IN_USE/.test(said) || n >= PORT_TRIES || init?.signal?.aborted) throw e;
      }
    }
  };
  return 'browser';
}
