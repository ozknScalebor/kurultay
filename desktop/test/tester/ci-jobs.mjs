// The jobs of .github/workflows/three-agents.yml from ci.json: {max, runs: [{kind, agents, os, parts, what, only}]}, every combination
import { readFileSync } from 'node:fs';

const { max = 8, runs } = JSON.parse(readFileSync(new URL(`./${process.argv[2] ?? 'ci.json'}`, import.meta.url), 'utf8'));
const jobs = [];
for (const r of runs) {
  for (const agent of r.agents ?? ['opencode', 'qwen', 'claude']) for (const os of r.os ?? ['ubuntu']) for (const what of [r.what ?? ''].flat()) {
    if (r.part) jobs.push({ kind: r.kind, agent, os, what, only: r.only ?? '', part: r.part });
    else for (let p = 1; p <= (r.parts ?? 1); p++) jobs.push({ kind: r.kind, agent, os, what, only: r.only ?? '', part: `${p}/${r.parts ?? 1}` });
  }
}
console.log(`max=${max}\njobs=${JSON.stringify(jobs)}`);
