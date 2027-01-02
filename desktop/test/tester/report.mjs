// The report: what was tested, what was found, where the time went. Markdown for reading (report.md) and a
// page with a timeline per prompt (report.html); both from trace.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analysePrompt } from './tester.mjs';

const s = (ms) => (ms === undefined ? '–' : ms >= 10_000 ? `${(ms / 1000).toFixed(0)} s` : `${(ms / 1000).toFixed(1)} s`);
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)} %` : '–');
const esc = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const cell = (x) => String(x ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function writeReport(out, meta = {}) {
  const trace = JSON.parse(readFileSync(join(out, 'trace.json'), 'utf8'));
  const prompts = trace.prompts.filter((p) => p.t1).map((p) => analysePrompt(p, trace));
  const md = [];
  const total = (trace.ended ?? Date.now()) - trace.started;
  const passed = trace.scenarios.filter((x) => x.status === 'passed').length;
  const checksBad = trace.checks.filter((c) => !c.ok);
  md.push(`# Kurultay uçtan uca test raporu`, '');
  md.push(`${new Date(trace.started).toISOString().replace('T', ' ').slice(0, 19)} UTC · sürüm ${meta.version ?? '?'} · toplam ${s(total)} · ${trace.scenarios.length} senaryo, ${trace.steps.length} adım, ${trace.checks.length} kontrol, ${prompts.length} prompt`, '');
  md.push(`**Sonuç:** ${passed}/${trace.scenarios.length} senaryo sorunsuz · ${checksBad.length} kontrol başarısız · ${trace.findings.filter((f) => f.kind === 'slow').length} yavaş adım · ${trace.findings.filter((f) => f.kind === 'waste').length} verimsizlik · ${trace.longtasks.filter((l) => l.ms >= 200).length} pencere donması (≥200 ms)`, '');
  const aborted = trace.llm.filter((r) => r.aborted);
  if (aborted.length) md.push(`Yarıda kesilen model istekleri: ${aborted.length} (toplam ${s(aborted.reduce((n, r) => n + r.end - r.t, 0))} üretim çöpe gitti).`, '');
  md.push(`Ajan: ${meta.agent ?? 'test agent'} · model gecikmesi (sahte): ${meta.latencyMs ?? '?'} ms/istek`, '');

  md.push('## Senaryolar', '', '| Senaryo | Durum | Süre | Adım | Kontrol |', '|---|---|---|---|---|');
  for (const sc of trace.scenarios) {
    const ch = trace.checks.filter((c) => c.scenario === sc.name);
    md.push(`| ${cell(sc.name)} | ${sc.status === 'passed' ? '✅' : sc.status === 'issues' ? '⚠️ sorunlu' : '❌ durdu'} | ${s(sc.end - sc.start)} | ${sc.steps.length} | ${ch.filter((c) => c.ok).length}/${ch.length} |`);
  }
  md.push('');

  const bugs = trace.findings.filter((f) => f.kind === 'bug');
  const failed = trace.scenarios.filter((x) => x.status === 'failed');
  if (bugs.length || failed.length) {
    md.push('## Bulunan sorunlar', '');
    for (const sc of failed) md.push(`- ❌ **${sc.name}** durdu: ${cell(sc.error)}${sc.shot ? ` ([ekran](shots/${sc.shot}))` : ''}`);
    for (const b of bugs) md.push(`- ⚠️ ${cell(b.text)}`);
    md.push('');
  }
  // the same request to a server again and again while one prompt runs: polling that could be spared
  const repeats = [];
  for (const a of prompts) {
    const p = trace.prompts.find((x) => x.name === a.name && x.scenario === a.scenario);
    const by = {};
    for (const r of trace.world.filter((x) => x.t >= p.t0 && x.t <= p.t1 && x.method === 'GET')) by[`${r.src} GET ${r.path.split('?')[0]}`] = (by[`${r.src} GET ${r.path.split('?')[0]}`] ?? 0) + 1;
    for (const [k, n] of Object.entries(by)) if (n >= 6 && n / Math.max(a.totalMs / 1000, 1) >= 1) repeats.push({ prompt: `${a.scenario} › ${a.name}`, k, n, perS: n / Math.max(a.totalMs / 1000, 1) });
  }
  const waste = trace.findings.filter((f) => f.kind === 'waste' || f.kind === 'note');
  if (waste.length || repeats.length) {
    md.push('## Verimsizlikler', '');
    for (const f of waste) md.push(`- ${f.kind === 'waste' ? '♻️' : 'ℹ️'} ${cell(f.text)}`);
    for (const r of repeats.sort((x, y) => y.perS - x.perS).slice(0, 10)) md.push(`- 🔁 ${cell(r.prompt)}: \`${r.k}\` ${r.n} kez (${r.perS.toFixed(1)}/s) – aynı cevap için sunucuya tekrar tekrar gidiliyor`);
    md.push('');
  }
  const slow = trace.findings.filter((f) => f.kind === 'slow');
  if (slow.length) {
    md.push('## Beklenenden yavaş adımlar', '');
    for (const f of slow) md.push(`- 🐢 ${cell(f.text)}`);
    md.push('');
  }

  md.push('## Prompt süreleri: zaman nereye gitti', '');
  md.push('*Model*: sahte modelin cevap verdiği süre (gerçek bir LLM\'de bu pay büyür). *Kişi*: ajanın kişinin cevabını beklediği süre. *Uygulama*: geri kalan her şey – Kurultay, ajan süreci, git, ekran. *İlk model isteği*: gönderden ajanın modele ilk sorusuna kadar. *Ekran tepkisi*: gönderden ekranın "çalışıyor" demesine kadar. *Model sonrası*: modelin son cevabından ekranın bittiğini göstermesine kadar.', '');
  md.push('| Senaryo › prompt | Toplam | Model | Kişi | Uygulama | Uyg. payı | İlk model isteği | Ekran tepkisi | Model sonrası | LLM istek | En büyük istek | Model | Çağrı (window→core) |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const a of prompts) md.push(`| ${cell(a.scenario)} › ${cell(a.name)} | ${s(a.totalMs)} | ${s(a.modelMs)} | ${s(a.personMs)} | ${s(a.appMs)} | ${pct(a.appMs, a.totalMs - a.personMs)} | ${s(a.firstModelMs)} | ${s(a.uiAckMs)} | ${s(a.afterModelMs)} | ${a.llmRequests} | ${a.promptKb ?? '–'} KB | ${a.models.join(', ') || '–'} | ${a.calls} |`);
  md.push('');

  const allGaps = prompts.flatMap((a) => a.gaps.map((g) => ({ ...g, prompt: `${a.scenario} › ${a.name}` }))).sort((x, y) => y.ms - x.ms);
  if (allGaps.length) {
    md.push('## Boşa geçen zaman adayları', '', 'Model çalışmıyor, kişi beklenmiyor ama iş de bitmemiş: 400 ms\'den uzun boşluklar, en uzunları. "Önce" boşluktan hemen önceki olay, "sırada" boşluk boyunca olanlar.', '');
    md.push('| Prompt | Başlangıç | Süre | Önce | Sırada |', '|---|---|---|---|---|');
    for (const g of allGaps.slice(0, 25)) md.push(`| ${cell(g.prompt)} | +${s(g.from)} | **${s(g.ms)}** | ${cell(g.after)} | ${cell(g.during.join(', ') || '— (hiçbir şey)')} |`);
    md.push('');
  }

  // the window's calls to the core over the whole run: polling shows up here
  const calls = {};
  for (const c of trace.calls) {
    const k = (calls[c.method] ??= { n: 0, ms: 0, max: 0, fail: 0 });
    k.n++;
    k.ms += c.end - c.t;
    k.max = Math.max(k.max, c.end - c.t);
    if (!c.ok) k.fail++;
  }
  const minutes = total / 60_000;
  md.push('## Pencereden çekirdeğe çağrılar (tüm koşu)', '', `Toplam ${trace.calls.length} çağrı, dakikada ${Math.round(trace.calls.length / Math.max(minutes, 0.01))}.`, '', '| Çağrı | Adet | /dk | Ort. | En uzun | Hata |', '|---|---|---|---|---|---|');
  for (const [m, k] of Object.entries(calls).sort((a, b) => b[1].n - a[1].n).slice(0, 20)) md.push(`| ${m} | ${k.n} | ${(k.n / Math.max(minutes, 0.01)).toFixed(1)} | ${Math.round(k.ms / k.n)} ms | ${k.max} ms | ${k.fail || ''} |`);
  md.push('');

  const llmBy = {};
  for (const r of trace.llm) {
    const k = (llmBy[r.purpose] ??= { n: 0, ms: 0, chars: 0, fail: 0 });
    k.n++;
    k.ms += (r.end ?? r.t) - r.t;
    k.chars += r.promptChars ?? 0;
    if (r.status !== 200) k.fail++;
  }
  md.push('## Model istekleri (tüm koşu)', '', '| Amaç | Adet | Toplam süre | Ort. istek boyu | Başarısız |', '|---|---|---|---|---|');
  for (const [p, k] of Object.entries(llmBy).sort((a, b) => b[1].n - a[1].n)) md.push(`| ${p} | ${k.n} | ${s(k.ms)} | ${Math.round(k.chars / k.n / 1000)} KB | ${k.fail || ''} |`);
  md.push('');

  const svc = {};
  for (const r of trace.world) {
    const k = (svc[r.src] ??= { n: 0, fail: 0, paths: {} });
    k.n++;
    if (r.status >= 400) k.fail++;
    const p = `${r.method} ${r.path.split('?')[0].replace(/\/\d+/g, '/:n')}`;
    k.paths[p] = (k.paths[p] ?? 0) + 1;
  }
  md.push('## Sahte sunuculara gelen istekler', '', '| Sunucu | Adet | 4xx/5xx | En sık |', '|---|---|---|---|');
  for (const [k, v] of Object.entries(svc)) md.push(`| ${k} | ${v.n} | ${v.fail} | ${cell(Object.entries(v.paths).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([p, n]) => `${p} ×${n}`).join(', '))} |`);
  md.push('');

  const lt = trace.longtasks.filter((l) => l.ms >= 100);
  if (lt.length) {
    md.push('## Pencere donmaları (long task ≥ 100 ms)', '', `${lt.length} adet; en uzun ${Math.max(...lt.map((l) => l.ms))} ms, toplam ${s(lt.reduce((n, l) => n + l.ms, 0))}.`, '');
    const near = (l) => trace.steps.filter((x) => x.start <= l.t && (x.end ?? x.start) >= l.t).map((x) => `${x.scenario} › ${x.name}`).pop() ?? '';
    for (const l of lt.sort((a, b) => b.ms - a.ms).slice(0, 10)) md.push(`- ${l.ms} ms – ${cell(near(l))}`);
    md.push('');
  }
  const errToasts = trace.toasts.filter((x) => x.error);
  if (trace.errors.length || errToasts.length) {
    md.push('## Hata mesajları', '');
    for (const e of trace.errors.slice(0, 20)) md.push(`- sayfa: ${cell(e.text)}`);
    for (const e of errToasts.slice(0, 20)) md.push(`- toast: ${cell(e.text)}`);
    md.push('');
  }
  if (trace.resources.length) {
    md.push('## Bellek (Electron süreçleri, RSS)', '', '| Zaman | RSS toplam | Süreç |', '|---|---|---|');
    for (const r of trace.resources) md.push(`| +${s(r.t - trace.started)} | ${Math.round(r.rssKb / 1024)} MB | ${r.n} |`);
    md.push('');
  }

  md.push('## Her prompt\'un aşamaları', '');
  for (const a of prompts) {
    md.push(`### ${a.scenario} › ${a.name} (${s(a.totalMs)})`, '');
    md.push('| +zaman | kim | ne |', '|---|---|---|');
    for (const e of a.stages.slice(0, 120)) md.push(`| +${(e.at / 1000).toFixed(2)} s | ${e.who} | ${cell(e.what)}${e.n ? ` ×${e.n}` : ''} |`);
    if (a.stages.length > 120) md.push(`| | | … ${a.stages.length - 120} satır daha (trace.json) |`);
    md.push('');
  }

  md.push('## Tüm kontroller', '');
  for (const sc of trace.scenarios) {
    md.push(`**${sc.name}** – ${sc.goal}`, '');
    for (const c of trace.checks.filter((x) => x.scenario === sc.name)) md.push(`- ${c.ok ? '✅' : '❌'} ${cell(c.what)}${!c.ok && c.detail ? ` – ${cell(c.detail).slice(0, 300)}` : ''}`);
    md.push('', '<details><summary>adımlar</summary>', '', '| adım | tür | süre |', '|---|---|---|');
    for (const st of sc.steps) md.push(`| ${st.ok ? '' : '❌ '}${cell(st.name)}${st.shot ? ` ([ekran](shots/${st.shot}))` : ''} | ${st.kind} | ${s(st.ms)} |`);
    md.push('', '</details>', '');
  }
  writeFileSync(join(out, 'report.md'), md.join('\n'));
  writeFileSync(join(out, 'report.html'), html(trace, prompts, meta));
  return { prompts, passed, scenarios: trace.scenarios.length, badChecks: checksBad.length, findings: trace.findings };
}

/** a page: the summary and, per prompt, its lanes (person, screen, core calls, model, servers) on one time axis */
function html(trace, prompts) {
  const lanes = ['person', 'screen', 'call', 'model', 'jira', 'gitlab', 'confluence', 'azure'];
  const color = { person: '#c084fc', screen: '#60a5fa', call: '#94a3b8', model: '#f59e0b', jira: '#34d399', gitlab: '#fb7185', confluence: '#22d3ee', azure: '#818cf8' };
  const blocks = prompts.map((a) => {
    const p = trace.prompts.find((x) => x.name === a.name && x.scenario === a.scenario);
    const W = 1100;
    const span = Math.max(1, p.t1 - p.t0);
    const x = (t) => Math.max(0, Math.min(W, ((t - p.t0) / span) * W));
    const rects = [];
    const row = (lane) => 24 + lanes.indexOf(lane) * 22;
    for (const r of trace.llm.filter((y) => y.t >= p.t0 && y.t <= p.t1)) rects.push(`<rect x="${x(r.t) + 110}" y="${row('model')}" width="${Math.max(2, x(r.end ?? r.t) - x(r.t))}" height="16" fill="${color.model}"><title>${esc(`${r.purpose} ${r.model} ${(r.end ?? r.t) - r.t} ms`)}</title></rect>`);
    for (const r of trace.world.filter((y) => y.t >= p.t0 && y.t <= p.t1 && lanes.includes(y.src))) rects.push(`<rect x="${x(r.t) + 110}" y="${row(r.src)}" width="${Math.max(2, x(r.end) - x(r.t))}" height="16" fill="${color[r.src]}"><title>${esc(`${r.method} ${r.path} ${r.status}`)}</title></rect>`);
    for (const c of trace.calls.filter((y) => y.t >= p.t0 && y.t <= p.t1)) rects.push(`<rect x="${x(c.t) + 110}" y="${row('call')}" width="${Math.max(1, x(c.end) - x(c.t))}" height="16" fill="${color.call}" opacity=".7"><title>${esc(`${c.method} ${c.end - c.t} ms`)}</title></rect>`);
    for (const u of trace.ui.filter((y) => y.t >= p.t0 && y.t <= p.t1)) rects.push(`<rect x="${x(u.t) + 110}" y="${row('screen')}" width="2" height="16" fill="${u.activity || u.stop ? color.screen : '#1e3a8a'}"><title>${esc(`${u.activity || (u.stop ? 'Stop' : 'idle')} ${u.turns}/${u.steps} ${u.asks}`)}</title></rect>`);
    for (const [s0, s1] of p.personWaits ?? []) rects.push(`<rect x="${x(s0) + 110}" y="${row('person')}" width="${Math.max(2, x(s1) - x(s0))}" height="16" fill="${color.person}"><title>the person answers</title></rect>`);
    for (const g of a.gaps) rects.push(`<rect x="${x(p.t0 + g.from) + 110}" y="18" width="${Math.max(2, (g.ms / span) * W)}" height="${lanes.length * 22 + 6}" fill="#ef4444" opacity=".12"><title>${esc(`gap ${g.ms} ms after ${g.after}`)}</title></rect>`);
    const labels = lanes.map((l) => `<text x="0" y="${row(l) + 12}" fill="#cbd5e1" font-size="11">${l}</text>`).join('');
    const ticks = Array.from({ length: 11 }, (_, i) => `<text x="${110 + (i * W) / 10}" y="12" fill="#64748b" font-size="10">${((span * i) / 10 / 1000).toFixed(1)}s</text>`).join('');
    return `<section><h3>${esc(a.scenario)} › ${esc(a.name)} – ${(a.totalMs / 1000).toFixed(1)} s (model ${(a.modelMs / 1000).toFixed(1)} s, uygulama ${(a.appMs / 1000).toFixed(1)} s, kişi ${(a.personMs / 1000).toFixed(1)} s)</h3><svg width="${W + 120}" height="${lanes.length * 22 + 34}">${ticks}${labels}${rects.join('')}</svg></section>`;
  });
  return `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>Kurultay test raporu</title><style>body{background:#0f172a;color:#e2e8f0;font:14px system-ui;margin:24px}h3{font-size:14px;margin:20px 0 6px}section{border-top:1px solid #1e293b}</style></head><body><h1>Kurultay test raporu – zaman çizelgeleri</h1><p>Kırmızı gölge: model çalışmıyor, kişi beklenmiyor (boşluk). Ayrıntılar report.md içinde.</p>${blocks.join('')}</body></html>`;
}
