import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { allowed, choicesFor, contextOf, detectBuildSystem, findFiles, pickChoice } from '../../src/analyze/build-files.js';
import { resolvePipelineVars } from '../../src/analyze/pipeline-vars.js';
import { createApp } from '../../src/app.js';
import { tmpProject } from '../helpers.js';

const pickFor = (root: string, name: string, cmd: string, platform: NodeJS.Platform = 'linux') => {
  const ctx = contextOf(name, [cmd]);
  assert.ok(ctx, `${name} in ${cmd}`);
  const c = choicesFor(root, ctx, platform);
  return { ctx, c, v: c && pickChoice(c) };
};

describe('build files: what they say about a build command\'s variables', () => {
  it('finds where the variable goes, in every CI syntax', () => {
    const k = (cmd: string, n = 'X') => contextOf(n, [cmd]);
    assert.equal(k('mvn package -P%X%')?.kind, 'maven-profile');
    assert.deepEqual(k('mvn package -Drev=${X}'), { kind: 'maven-property', name: 'rev', command: 'mvn package -Drev=${X}' });
    assert.equal(k('./gradlew build -Pflavor=$X')?.name, 'flavor');
    assert.equal(k('cmake --preset $X')?.kind, 'cmake-preset');
    assert.equal(k('cmake -S . -B b -DCMAKE_BUILD_TYPE=$(X)')?.kind, 'build-type');
    assert.equal(k('cmake --build b --config $env:X')?.kind, 'build-type');
    assert.deepEqual(k('cmake -S . -B b -DUSE_GPU:BOOL=$X')?.name, 'USE_GPU');
    assert.equal(k('ctest -C ${{ inputs.X }}')?.kind, 'build-type');
    assert.equal(k('make -j4 $X')?.kind, 'make-target');
    assert.equal(k('meson setup b -Dbackend=$X')?.kind, 'meson-option');
    assert.equal(k('meson setup b --buildtype=$X')?.kind, 'build-type');
    assert.equal(k('dotnet build -c $X')?.kind, 'dotnet-configuration');
    assert.equal(k('msbuild app.sln /p:Configuration=$X')?.kind, 'dotnet-configuration');
    assert.equal(k('msbuild app.sln /p:Platform=$X')?.kind, 'dotnet-platform');
    assert.equal(k('msbuild app.sln /p:LangVersion=$X')?.name, 'LangVersion');
    assert.equal(k('npm run $X')?.kind, 'npm-script');
    assert.equal(k('yarn $X')?.kind, 'npm-script');
    assert.equal(k('cargo build --profile $X')?.kind, 'cargo-profile');
    assert.equal(k('cargo build --features $X')?.kind, 'cargo-features');
    assert.equal(k('tox -e $X')?.kind, 'tox-env');
    assert.equal(k('echo $X'), undefined);
    assert.equal(k('mvn package -P$Y'), undefined);
  });

  it('CMake: presets (by OS condition, by name, release), cache variables, options, build types', () => {
    const presets = JSON.stringify({
      version: 3,
      configurePresets: [
        { name: 'base', hidden: true },
        { name: 'msvc-release', condition: { type: 'equals', lhs: '${hostSystemName}', rhs: 'Windows' }, cacheVariables: { BOARD: 'pc' } },
        { name: 'gcc-release', condition: { type: 'equals', lhs: '${hostSystemName}', rhs: 'Linux' }, cacheVariables: { BOARD: { type: 'STRING', value: 'pi' } } },
      ],
      buildPresets: [{ name: 'build-rel' }],
    });
    const root = tmpProject({
      'CMakePresets.json': presets,
      'CMakeLists.txt': 'option(USE_GPU "gpu" OFF)\nset(LOG_LEVEL "info" CACHE STRING "level")\nset_property(CACHE LOG_LEVEL PROPERTY STRINGS debug info warn)\nset(CMAKE_BUILD_TYPE RelWithDebInfo)\n',
    });
    assert.equal(pickFor(root, 'P', 'cmake --preset $P', 'win32').v, 'msvc-release');
    assert.equal(pickFor(root, 'P', 'cmake --preset $P', 'linux').v, 'gcc-release');
    assert.deepEqual(pickFor(root, 'P', 'cmake --preset $P').c?.values, ['msvc-release', 'gcc-release'], 'hidden presets are not offered');
    assert.equal(pickFor(root, 'P', 'cmake --build --preset $P').v, 'build-rel');
    assert.deepEqual([pickFor(root, 'G', 'cmake -B b -DUSE_GPU=$G').v, pickFor(root, 'G', 'cmake -B b -DUSE_GPU=$G').c?.values], ['OFF', ['ON', 'OFF']]);
    assert.deepEqual(pickFor(root, 'L', 'cmake -B b -DLOG_LEVEL=$L').c?.values, ['debug', 'info', 'warn']);
    assert.equal(pickFor(root, 'L', 'cmake -B b -DLOG_LEVEL=$L').v, 'info');
    assert.deepEqual(pickFor(root, 'B', 'cmake -B b -DBOARD=$B').c?.values, ['pc', 'pi'], 'from the presets');
    assert.equal(pickFor(root, 'T', 'cmake -B b -DCMAKE_BUILD_TYPE=$T').v, 'RelWithDebInfo', 'the project\'s own build type');
    assert.equal(pickFor(tmpProject({ 'CMakeLists.txt': 'project(x)' }), 'T', 'cmake -B b -DCMAKE_BUILD_TYPE=$T').v, 'Release', 'else Release');
    // several presets for this OS and none named for it: a model chooses among them
    const many = tmpProject({ 'CMakePresets.json': JSON.stringify({ configurePresets: [{ name: 'a' }, { name: 'b' }] }) });
    assert.equal(pickFor(many, 'P', 'cmake --preset $P').v, undefined);
  });

  it('Make, Meson, .NET, MSBuild, Gradle, npm, Cargo, tox', () => {
    const root = tmpProject({
      Makefile: '.PHONY: all\nCC ?= gcc\nall: app\napp: main.o\n\t$(CC) -o app main.o\n%.o: %.c\n\t$(CC) -c $<\ntest:\n\t./app --test\n',
      'meson_options.txt': "option('backend', type : 'combo', choices : ['sdl', 'x11'], value : 'sdl')\noption('docs', type : 'boolean', value : false)\n",
      'app.sln': 'GlobalSection(SolutionConfigurationPlatforms) = preSolution\n\t\tDebug|x64 = Debug|x64\n\t\tRelease|x64 = Release|x64\n\t\tRelease|ARM64 = Release|ARM64\n\tEndGlobalSection\n',
      'src/app.csproj': '<Project><PropertyGroup><LangVersion>12</LangVersion></PropertyGroup></Project>',
      'gradle.properties': 'flavor=prod\norg.gradle.jvmargs=-Xmx2g\n',
      'package.json': JSON.stringify({ scripts: { lint: 'eslint .', build: 'tsc', test: 'node --test' } }),
      'Cargo.toml': '[package]\nname = "x"\n[features]\ndefault = []\ngpu = []\n[profile.ci]\ninherits = "release"\n',
      'tox.ini': '[tox]\nenvlist = py311, lint\n',
    });
    assert.deepEqual([pickFor(root, 'T', 'make $T').v, pickFor(root, 'T', 'make $T').c?.values], ['all', ['all', 'app', 'test']]);
    assert.deepEqual([pickFor(root, 'B', 'meson setup b -Dbackend=$B').v, pickFor(root, 'B', 'meson setup b -Dbackend=$B').c?.values], ['sdl', ['sdl', 'x11']]);
    assert.deepEqual(pickFor(root, 'D', 'meson setup b -Ddocs=$D').c?.values, ['true', 'false']);
    assert.equal(pickFor(root, 'T', 'meson setup b --buildtype=$T').v, 'release');
    assert.equal(pickFor(root, 'C', 'dotnet build -c $C').v, 'Release');
    assert.deepEqual(pickFor(root, 'C', 'dotnet build -c $C').c?.values, ['Debug', 'Release']);
    assert.equal(pickFor(root, 'P', 'msbuild app.sln /p:Platform=$P').v, 'x64');
    assert.equal(pickFor(root, 'V', 'msbuild app.sln -p:LangVersion=$V').v, '12');
    assert.equal(pickFor(root, 'F', './gradlew assemble -Pflavor=$F').v, 'prod');
    assert.equal(pickFor(root, 'S', 'npm run $S').v, 'build');
    assert.deepEqual(pickFor(root, 'R', 'cargo build --profile $R').c?.values, ['release', 'dev', 'ci']);
    assert.equal(pickFor(root, 'R', 'cargo build --profile $R').v, 'release');
    assert.equal(pickFor(root, 'F', 'cargo build --features $F').v, 'default');
    assert.equal(pickFor(root, 'E', 'tox -e $E').v, 'py311');
    // nothing in the build files: undefined
    const empty = tmpProject({ 'a.txt': '' });
    for (const [n, c] of [['P', 'mvn -P$P'], ['F', 'gradle build -Pf=$F'], ['T', 'make $T'], ['S', 'npm run $S'], ['R', 'cargo build --profile $R'], ['E', 'tox -e $E'], ['O', 'meson setup b -Dx=$O'], ['V', 'msbuild a.sln -p:V=$V'], ['P', 'msbuild a.sln /p:Platform=$P'], ['M', 'mvn -Dx=$M'], ['G', 'cmake -DG=$G'], ['P', 'cmake --preset $P']]) {
      assert.equal(choicesFor(empty, contextOf(n, [c])!), undefined, c);
    }
    assert.equal(allowed({ values: [], default: 'x', from: '', context: '' }, 'x'), true);
    assert.equal(allowed({ values: ['a'], from: '', context: '' }, 'b'), false);
    assert.ok(findFiles(root, /\.csproj$/).includes('src/app.csproj'));
  });

  it('the analysis takes them, and a model chooses among the offered values only', async () => {
    const cfgFile = join(tmpProject({ 'c.json': JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1', models: ['m'] }], skills: { includeUser: false } }) }), 'c.json');
    const root = tmpProject({
      '.gitlab-ci.yml': 'build:\n  script:\n    - cmake --preset $PRESET\n    - cmake --build build --config %CFG%\n    - ctest --test-dir build -C %CFG%\n',
      'CMakePresets.json': JSON.stringify({ configurePresets: [{ name: 'one' }, { name: 'two' }] }),
    });
    const config = (await createApp({ root, config: cfgFile, requireModels: false, learn: false })).config;
    const router = { size: 1, chat: async () => ({ content: 'PRESET=two', model: 'm' }) } as never;
    const r = await resolvePipelineVars({ root, stateDir: join(root, '.kurultay'), config, router, platform: 'linux' });
    assert.deepEqual(Object.fromEntries(Object.entries(r!.vars).map(([k, v]) => [k, [v.value, v.how]])), { PRESET: ['two', 'model'], CFG: ['Release', 'build'] });
    assert.deepEqual(r!.missing, []);
    const again = await createApp({ root, config: cfgFile, requireModels: false, learn: false });
    assert.equal(again.config.verify.build, 'cmake --preset two && cmake --build build --config Release');
    assert.equal(again.config.verify.test, 'ctest --test-dir build -C Release');
    // a value the project does not offer is not taken
    const root2 = tmpProject({ '.gitlab-ci.yml': 'b:\n  script:\n    - cmake --preset $PRESET\n', 'CMakePresets.json': JSON.stringify({ configurePresets: [{ name: 'one' }, { name: 'two' }] }) });
    const r2 = await resolvePipelineVars({ root: root2, stateDir: join(root2, '.kurultay'), config: (await createApp({ root: root2, config: cfgFile, requireModels: false, learn: false })).config, router: { size: 1, chat: async () => ({ content: 'PRESET=three', model: 'm' }) } as never, platform: 'linux' });
    assert.deepEqual(r2!.missing, ['PRESET']);
  });

  it('the build system itself: CMake presets for this OS, mvnw, gradlew, Make check', () => {
    const presets = JSON.stringify({
      configurePresets: [
        { name: 'l', condition: { type: 'equals', lhs: '${hostSystemName}', rhs: 'Linux' } },
        { name: 'w', condition: { type: 'equals', lhs: '${hostSystemName}', rhs: 'Windows' } },
      ],
      buildPresets: [{ name: 'l-b', configurePreset: 'l' }, { name: 'w-b', configurePreset: 'w' }],
      testPresets: [{ name: 'l-t', configurePreset: 'l' }],
    });
    const root = tmpProject({ 'CMakeLists.txt': 'enable_testing()\nadd_test(NAME a COMMAND a)', 'CMakePresets.json': presets });
    assert.deepEqual(detectBuildSystem(root, 'linux'), { build: 'cmake --preset l && cmake --build --preset l-b', test: 'ctest --preset l-t --output-on-failure', source: 'CMakePresets.json' });
    assert.deepEqual(detectBuildSystem(root, 'win32'), { build: 'cmake --preset w && cmake --build --preset w-b', test: '', source: 'CMakePresets.json' });
    // presets without a build preset: the plain build
    const noBuild = tmpProject({ 'CMakeLists.txt': 'project(x)', 'CMakePresets.json': JSON.stringify({ configurePresets: [{ name: 'only' }] }) });
    assert.equal(detectBuildSystem(noBuild, 'linux')?.source, 'CMakeLists.txt');
    assert.deepEqual(detectBuildSystem(tmpProject({ 'pom.xml': '', mvnw: '', 'src/test/x/A.java': '' }), 'win32'), { build: 'mvnw -B -q -DskipTests package', test: 'mvnw -B -q test', source: 'pom.xml' });
    assert.equal(detectBuildSystem(tmpProject({ 'settings.gradle': '', gradlew: '' }), 'linux')?.build, './gradlew -q assemble');
    assert.equal(detectBuildSystem(tmpProject({ 'package.json': '{' }), 'linux'), undefined);
    assert.equal(detectBuildSystem(tmpProject({ 'tox.ini': '' }), 'linux')?.test, 'python -m pytest -q');
  });
});

