#!/usr/bin/env node
// On demand (GitHub Actions: "Build commands found by themselves", or `node scripts/build-detect-check.mjs`
// after `npm run build`): sample projects without any build command – C++ with CMake, Java with
// Maven, each also with a CI pipeline whose command needs a value from outside – must have their
// build found by Kurultay (the build system, the pipeline, the build files) and must build and
// pass their tests with it. Needs cmake + a C++ compiler, a JDK and Maven.
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => import(pathToFileURL(join(repo, 'dist', 'src', p)).href);
const { createApp } = await load('app.js');
const { resolvePipelineVars } = await load('analyze/pipeline-vars.js');
const { runShell } = await load('agent/tools.js');

const home = mkdtempSync(join(tmpdir(), 'k-detect-home-'));
process.env.KURULTAY_HOME = home;
const cfgFile = join(home, 'config.json');
writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'none', baseUrl: 'http://127.0.0.1:9/v1', models: ['none'] }], skills: { includeUser: false } }));
const win = process.platform === 'win32';

const only = process.argv[2] ? new RegExp(process.argv[2], 'i') : undefined;
const cases = [
  {
    name: 'C++ / CMake, nothing configured',
    from: 'samples/cpp-telemetri',
    drop: ['kurultay.config.json'],
    source: 'CMakeLists.txt',
    build: /^cmake -S \. -B build .*cmake --build build/,
    test: /^ctest --test-dir build/,
  },
  {
    name: 'C++ / CMake presets, a pipeline with --preset $PRESET',
    from: 'samples/cpp-telemetri',
    drop: ['kurultay.config.json'],
    files: {
      'CMakePresets.json': JSON.stringify({
        version: 3,
        configurePresets: [
          { name: 'ci-linux', binaryDir: '${sourceDir}/out/linux', cacheVariables: { CMAKE_BUILD_TYPE: 'Debug' }, condition: { type: 'equals', lhs: '${hostSystemName}', rhs: 'Linux' } },
          { name: 'ci-windows', binaryDir: '${sourceDir}/out/windows', condition: { type: 'equals', lhs: '${hostSystemName}', rhs: 'Windows' } },
          { name: 'ci-mac', binaryDir: '${sourceDir}/out/mac', condition: { type: 'equals', lhs: '${hostSystemName}', rhs: 'Darwin' } },
        ],
        buildPresets: ['linux', 'windows', 'mac'].map((o) => ({ name: `ci-${o}-build`, configurePreset: `ci-${o}`, configuration: 'Debug' })),
        testPresets: ['linux', 'windows', 'mac'].map((o) => ({ name: `ci-${o}-test`, configurePreset: `ci-${o}`, configuration: 'Debug', output: { outputOnFailure: true } })),
      }, null, 2),
      // the pipeline passes the preset from outside (a CI/CD variable)
      '.gitlab-ci.yml': 'build:\n  stage: build\n  script:\n    - cmake --preset $PRESET\n    - cmake --build --preset $PRESET-build\ntest:\n  stage: test\n  script:\n    - ctest --preset $PRESET-test\n',
    },
    pipeline: true,
    source: '.gitlab-ci.yml',
    build: win ? /^cmake --preset ci-windows && cmake --build --preset ci-windows-build$/ : /^cmake --preset ci-linux && cmake --build --preset ci-linux-build$/,
    test: win ? /^ctest --preset ci-windows-test$/ : /^ctest --preset ci-linux-test$/,
  },
  {
    name: 'C++ / CMake presets, nothing configured: the preset for this OS',
    from: 'samples/cpp-telemetri',
    drop: ['kurultay.config.json'],
    files: {
      'CMakePresets.json': JSON.stringify({
        version: 3,
        configurePresets: ['Linux', 'Windows', 'Darwin'].map((h) => ({ name: `dev-${h.toLowerCase()}`, binaryDir: `\${sourceDir}/out/${h.toLowerCase()}`, cacheVariables: { CMAKE_BUILD_TYPE: 'Debug' }, condition: { type: 'equals', lhs: '${hostSystemName}', rhs: h } })),
        buildPresets: ['linux', 'windows', 'darwin'].map((o) => ({ name: `dev-${o}-build`, configurePreset: `dev-${o}`, configuration: 'Debug' })),
        testPresets: ['linux', 'windows', 'darwin'].map((o) => ({ name: `dev-${o}-test`, configurePreset: `dev-${o}`, configuration: 'Debug' })),
      }, null, 2),
    },
    source: 'CMakePresets.json',
    build: win ? /^cmake --preset dev-windows && cmake --build --preset dev-windows-build$/ : /^cmake --preset dev-linux && cmake --build --preset dev-linux-build$/,
    test: win ? /^ctest --preset dev-windows-test/ : /^ctest --preset dev-linux-test/,
  },
  {
    name: 'Java / Maven, nothing configured',
    from: 'samples/java-maven',
    source: 'pom.xml',
    build: /^mvn -B -q -DskipTests package$/,
    test: /^mvn -B -q test$/,
  },
  {
    name: 'Java / Maven, a pipeline with -P%PLATFORM%',
    from: 'samples/java-maven',
    files: { '.gitlab-ci.yml': 'build:\n  script:\n    - mvn -B clean package -P%PLATFORM%\n' },
    pipeline: true,
    source: '.gitlab-ci.yml',
    build: win ? /^mvn -B clean package -Pwin64$/ : /^mvn -B clean package -Plinux64$/,
  },
];

let failed = 0;
for (const c of cases.filter((x) => !only || only.test(x.name))) {
  const root = join(mkdtempSync(join(tmpdir(), 'k-detect-')), 'p');
  cpSync(join(repo, c.from), root, { recursive: true, filter: (s) => !/[\\/](build|out|target)$/.test(s) });
  for (const f of c.drop ?? []) rmSync(join(root, f), { force: true });
  for (const [f, text] of Object.entries(c.files ?? {})) writeFileSync(join(root, f), text);
  const lines = [];
  const say = (l) => lines.push(`  ${l}`);
  try {
    let app = await createApp({ root, config: cfgFile, requireModels: false, learn: false });
    if (c.pipeline) {
      const r = await resolvePipelineVars({ root, stateDir: app.stateDir, config: app.config, log: (l) => say(`· ${l}`) });
      say(`values: ${JSON.stringify(Object.fromEntries(Object.entries(r?.vars ?? {}).map(([k, v]) => [k, `${v.value} (${v.from})`])))}`);
      app = await createApp({ root, config: cfgFile, requireModels: false, learn: false });
    }
    const v = app.config.verify;
    say(`from:  ${app.verifyFrom}`);
    say(`build: ${v.build}`);
    say(`test:  ${v.test}`);
    if (app.verifyFrom !== c.source) throw new Error(`expected the commands from ${c.source}`);
    if (!c.build.test(v.build ?? '')) throw new Error(`unexpected build command (wanted ${c.build})`);
    if (c.test && !c.test.test(v.test ?? '')) throw new Error(`unexpected test command (wanted ${c.test})`);
    for (const [step, cmd] of [['build', v.build], ['test', v.test]]) {
      if (!cmd) continue;
      const t0 = Date.now();
      const r = await runShell(cmd, root, 30 * 60_000);
      say(`${step}: exit ${r.code} in ${Math.round((Date.now() - t0) / 1000)} s`);
      if (r.code !== 0) {
        say(r.output.split('\n').slice(-40).join('\n  '));
        throw new Error(`${step} failed`);
      }
    }
    console.log(`✔ ${c.name}\n${lines.join('\n')}`);
  } catch (e) {
    failed++;
    console.log(`✖ ${c.name}: ${e instanceof Error ? e.message : String(e)}\n${lines.join('\n')}`);
  }
}
rmSync(home, { recursive: true, force: true });
const ran = cases.filter((x) => !only || only.test(x.name)).length;
console.log(failed ? `\n${failed} of ${ran} failed` : `\nall ${ran} passed`);
process.exit(failed ? 1 : 0);
