// A reporter for node --test: one line of JSON for each test (file, name, ok, why not, how long)
export default async function* lines(source) {
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const e = data.details?.error;
    if (data.details?.type === 'suite' || e?.failureType === 'subtestsFailed') continue;
    const why = e ? String(e.cause?.message ?? e.cause ?? e.message ?? e).replace(/\x1b\[\d+m/g, '') : undefined;
    const at = e ? String(e.cause?.stack ?? '').split('\n').find((l) => /test[\\/].*\.(js|mjs|ts):\d+/.test(l) && !/node:internal/.test(l)) : undefined;
    yield `${JSON.stringify({ file: String(data.file ?? '').replace(/\\/g, '/').replace(/^.*?\/(dist\/test|desktop\/test)\//, ''), name: data.name, ok: type === 'test:pass', ...(data.skip !== undefined ? { skip: String(data.skip || 'yes') } : {}), ms: Math.round(data.details?.duration_ms ?? 0), ...(why ? { why: why.slice(0, 1800), at: at?.trim() } : {}) })}\n`;
  }
}
