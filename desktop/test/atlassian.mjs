/**
 * A write Jira and Confluence refuse as a forged one: it comes from a browser, by its name, and does not say from which
 * page. The app's requests go through Chromium, which says its name with each of them: on a real Jira Cloud no comment
 * ever got to an issue (v0.6.7), while every stand-in took it.
 */
export function forged(req, res) {
  if (/^(GET|HEAD)$/.test(req.method ?? 'GET') || req.headers.origin || !/^Mozilla\//.test(req.headers['user-agent'] ?? '')) return false;
  req.resume();
  res.writeHead(403, { 'content-type': 'text/html' }).end('XSRF check failed');
  return true;
}
