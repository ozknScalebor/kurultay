// The network as the browser has it, for Kurultay's core (models, Jira, GitLab API): requests go
// through Chromium's network stack, so the Windows proxy settings (also PAC and the proxy's
// sign-in) and the certificates of the Windows store – the company certificate – apply as in the
// browser. Node's own fetch knows neither. KURULTAY_NODE_FETCH=1 keeps Node's fetch; a port
// Chromium refuses to open (ERR_UNSAFE_PORT) goes through Node's fetch too, which then trusts the
// system store as well.
import tls from 'node:tls';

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
    try {
      return await net.fetch(input instanceof URL ? input.href : input, init);
    } catch (e) {
      if (/ERR_UNSAFE_PORT/.test(e instanceof Error ? e.message : String(e))) return nodeFetch(input, init);
      throw e;
    }
  };
  return 'browser';
}
