import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { detectPipelineVerify, variablesIn, verifyFromPipeline } from '../../src/analyze/pipeline.js';
import { detectVerifyCommands } from '../../src/analyze/verify.js';
import { parseYaml } from '../../src/analyze/yaml.js';
import { createApp } from '../../src/app.js';
import { EventBus } from '../../src/util/events.js';
import { tmpProject } from '../helpers.js';

const GITLAB = `
variables:
  MAVEN_CLI_OPTS: "--batch-mode -s ci_settings.xml"   # the CI settings
stages: [build, test, deploy]
.mvn: &mvn
  image: maven:3.8-openjdk-11
  before_script:
    - echo start
build:
  <<: *mvn
  stage: build
  script:
    - cd gui
    - mvn $MAVEN_CLI_OPTS -DskipTests package
unit-tests:
  extends: .mvn
  stage: test
  script: |
    cd gui
    mvn $MAVEN_CLI_OPTS test \\
      -Dtest=All
    echo done
deploy:
  stage: deploy
  script:
  - mvn deploy
docker:
  stage: build
  script:
    - docker build -t app .
`;

describe('YAML reader (pipeline files)', () => {
  it('reads maps, lists, scalars, block texts, flow lists, anchors, merges and comments', () => {
    const doc = parseYaml(`
# a comment
---
name: "quoted: # not a comment"
other: 'it''s'
num: 12
yes: true
none: ~
empty:
list: [a, 'b, c', [d]]
lit: |
  line one
    indented
  line three
fold: >-
  folded
  text
keep: |+
  kept

base: &b
  x: 1
  y: 2
merged:
  <<: *b
  y: 3
alias: *b
tagged: !reference [.x, script]
"key with space": v
seq:
- one
-   two
- k: v
  k2: v2
nested:
  - - inner
plain: first
  continued
`) as Record<string, unknown>;
    assert.equal(doc.name, 'quoted: # not a comment');
    assert.equal(doc.other, "it's");
    assert.equal(doc.num, 12);
    assert.equal(doc.yes, true);
    assert.equal(doc.none, null);
    assert.equal(doc.empty, null);
    assert.deepEqual(doc.list, ['a', 'b, c', ['d']]);
    assert.equal(doc.lit, 'line one\n  indented\nline three\n');
    assert.equal(doc.fold, 'folded text');
    assert.equal(doc.keep, 'kept');
    assert.deepEqual(doc.merged, { x: 1, y: 3 });
    assert.deepEqual(doc.alias, { x: 1, y: 2 });
    assert.deepEqual(doc.tagged, ['.x', 'script']);
    assert.equal(doc['key with space'], 'v');
    assert.deepEqual(doc.seq, ['one', 'two', { k: 'v', k2: 'v2' }]);
    assert.deepEqual(doc.nested, [['inner']]);
    assert.equal(doc.plain, 'first continued');
    assert.equal(parseYaml(''), null);
    assert.deepEqual(parseYaml('- a\n- b'), ['a', 'b']);
  });
  it('reads flow maps (a GitHub matrix entry)', () => {
    assert.deepEqual(parseYaml('m:\n  - { flags: -DASAN=ON, name: "a, b", n: 2 }\n  - {}\n'), { m: [{ flags: '-DASAN=ON', name: 'a, b', n: 2 }, {}] });
  });
});

describe('Build and test commands from the CI pipeline', () => {
  it('a variable the machine has ($PATH, $HOME …) is not a pipeline input; cmd.exe gets it as %NAME%', () => {
    const ci = 'build:\n  script:\n    - mvn clean package -Pyna -Dtools=$PATH\n    - mvn -s $SETTINGS_FILE verify\n';
    const linux = verifyFromPipeline(ci, '.gitlab-ci.yml', 'linux')!;
    assert.equal(linux.build, 'mvn clean package -Pyna -Dtools=$PATH');
    assert.deepEqual(linux.missing, ['SETTINGS_FILE'], 'only what the pipeline itself must give');
    assert.equal(verifyFromPipeline(ci, '.gitlab-ci.yml', 'win32')!.build, 'mvn clean package -Pyna -Dtools=%PATH%');
  });

  it('GitLab: variables filled in, cd kept, deploy and container jobs left out', () => {
    assert.deepEqual(verifyFromPipeline(GITLAB, '.gitlab-ci.yml', 'linux'), {
      build: 'cd gui && mvn --batch-mode -s ci_settings.xml -DskipTests package',
      test: 'cd gui && mvn --batch-mode -s ci_settings.xml test -Dtest=All',
      source: '.gitlab-ci.yml',
    });
  });

  it('GitHub workflows, Azure Pipelines (Maven/Gradle tasks), Bitbucket, Drone', () => {
    const gh = `
on: [push]
env:
  BUILD_TYPE: Release
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: sudo apt-get install -y ninja-build
      - name: Configure
        run: cmake -S . -B build -DCMAKE_BUILD_TYPE=\${{env.BUILD_TYPE}}
      - name: Build
        run: cmake --build build --config \${{ env.BUILD_TYPE }}
      - name: Test
        working-directory: build
        run: ctest -C $BUILD_TYPE
      - name: Publish
        run: gh release upload v1 build/app
  docs:
    steps:
      - run: make html
`;
    assert.deepEqual(verifyFromPipeline(gh, 'ci.yml', 'linux'), { build: 'cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build --config Release', test: 'cd build && ctest -C Release', source: 'ci.yml' });
    const az = `
variables:
  pom: app/pom.xml
steps:
- task: Maven@3
  inputs:
    mavenPomFile: 'app/pom.xml'
    goals: 'verify'
- task: Gradle@2
  inputs:
    tasks: 'assemble'
- script: ./gradlew compileJava -Pv=$(Build.BuildId)
  displayName: a value every pipeline run has
`;
    assert.deepEqual(verifyFromPipeline(az, 'azure-pipelines.yml', 'win32'), { build: 'gradlew assemble && gradlew compileJava -Pv=0', test: 'mvn -f app/pom.xml verify', source: 'azure-pipelines.yml' });
    const bb = 'pipelines:\n  default:\n    - step:\n        name: Build and test\n        script:\n          - npm ci\n          - npm run build\n          - npm test\n          - npm publish\n';
    assert.deepEqual(verifyFromPipeline(bb, 'bitbucket-pipelines.yml', 'linux'), { build: 'npm run build', test: 'npm test', source: 'bitbucket-pipelines.yml' });
    const drone = 'kind: pipeline\nsteps:\n- name: test\n  commands:\n  - go build ./...\n  - go test ./...\n';
    assert.deepEqual(verifyFromPipeline(drone, '.drone.yml', 'linux'), { build: 'go build ./...', test: 'go test ./...', source: '.drone.yml' });
    // nothing usable
    assert.equal(verifyFromPipeline('deploy:\n  script:\n    - ./deploy.sh\n', 'x.yml'), undefined);
    assert.equal(verifyFromPipeline('stages: [a]\n', 'x.yml'), undefined);
  });

  it('the project is checked with the pipeline when verify is empty; kurultay init writes them; fromPipeline: false turns it off', async () => {
    const root = tmpProject({ '.github/workflows/ci.yml': 'jobs:\n  b:\n    steps:\n      - run: make\n      - run: make test\n', 'pom.xml': '<project/>' });
    assert.deepEqual(detectPipelineVerify(root), { build: 'make', test: 'make test', source: '.github/workflows/ci.yml' });
    assert.equal(detectPipelineVerify(tmpProject({ 'a.txt': '' })), undefined);
    // kurultay init: the pipeline beats the guess from pom.xml
    assert.deepEqual({ b: detectVerifyCommands(root).build, t: detectVerifyCommands(root).test }, { b: 'make', t: 'make test' });
    const cfg = (extra: Record<string, unknown> = {}) => JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1', models: ['m'] }], ...extra });
    const bus = new EventBus();
    const app = await createApp({ root, config: join(tmpProject({ 'c.json': cfg() }), 'c.json'), bus, requireModels: false, learn: false });
    assert.equal(app.verifyFrom, '.github/workflows/ci.yml');
    assert.deepEqual([app.config.verify.build, app.config.verify.test], ['make', 'make test']);
    assert.ok(bus.history.some((e) => e.type === 'log.info' && /build\/test commands from \.github\/workflows\/ci\.yml: build `make` · test `make test`/.test(e.message ?? '')));
    // configured commands win; fromPipeline: false keeps them empty
    const own = await createApp({ root, config: join(tmpProject({ 'c.json': cfg({ verify: { test: 'ctest' } }) }), 'c.json'), requireModels: false, learn: false });
    assert.deepEqual([own.config.verify.build ?? '', own.config.verify.test, own.verifyFrom], ['', 'ctest', undefined]);
    // fromPipeline: false – the build system (pom.xml) still gives them; fromBuildSystem: false too – none
    const off = await createApp({ root, config: join(tmpProject({ 'c.json': cfg({ verify: { fromPipeline: false } }) }), 'c.json'), requireModels: false, learn: false });
    assert.deepEqual([off.verifyFrom, off.config.verify.build], ['pom.xml', 'mvn -B -q -DskipTests package']);
    const none = await createApp({ root, config: join(tmpProject({ 'c.json': cfg({ verify: { fromPipeline: false, fromBuildSystem: false } }) }), 'c.json'), requireModels: false, learn: false });
    assert.equal(none.verifyFrom, undefined);
  });

  it('several GitHub jobs and files: the one for this host, not a cross build; its matrix; folders reached once', () => {
    // one file: a cross build for a microcontroller, a macOS job, a Linux job with a matrix and a docs job
    const wf = `
jobs:
  build-cross:
    runs-on: ubuntu-latest
    steps:
      - run: cmake -B build -DCMAKE_TOOLCHAIN_FILE=arm-none-eabi.cmake && cmake --build build
  build-macos:
    runs-on: macos-latest
    steps:
      - run: cmake -B build && cmake --build build
  build-linux:
    runs-on: \${{ matrix.os }}
    strategy:
      matrix:
        os: [windows-latest, ubuntu-latest]
        config:
          - { flags: -DASAN=ON, name: asan }
          - { flags: -DTSAN=ON, name: tsan }
    steps:
      - name: Configure
        run: |
          mkdir -p build
          cd build
          cmake .. \${{ matrix.config.flags }}
      - name: Build and test
        run: |
          cd build
          cmake --build .
          make
          ctest --output-on-failure
  docs:
    runs-on: ubuntu-latest
    steps:
      - run: make html
`;
    assert.deepEqual(verifyFromPipeline(wf, 'ci.yml', 'linux'), { build: 'mkdir -p build && cd build && cmake .. -DASAN=ON && cmake --build . && make', test: 'mkdir -p build && cd build && ctest --output-on-failure', source: 'ci.yml' });
    assert.match(verifyFromPipeline(wf, 'ci.yml', 'win32')!.build, /^\(if not exist build mkdir build\) && cd build && cmake \.\. -DASAN=ON/);
    // a value of a context the pipeline does not give is asked for, not left in the command
    assert.deepEqual(verifyFromPipeline('jobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make ${{ steps.cfg.outputs.target }}\n', 'x.yml', 'linux')?.missing, ['steps.cfg.outputs.target']);
    // several files: the one for this host wins over the one that comes first by name
    const root = tmpProject({
      '.github/workflows/CI-freertos.yml': 'jobs:\n  f:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cmake -S test/freertos -B b -DCMAKE_TOOLCHAIN_FILE=arm.cmake && cmake --build b\n      - run: ctest --test-dir b\n',
      '.github/workflows/CI-unix.yml': 'jobs:\n  build-linux:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cmake -B build && cmake --build build\n      - run: ctest --test-dir build\n',
      '.github/workflows/CI-win.yml': 'jobs:\n  build-windows:\n    runs-on: windows-latest\n    steps:\n      - run: cmake -B build -A x64 && cmake --build build\n      - run: ctest --test-dir build -C Debug\n',
    });
    assert.equal(detectPipelineVerify(root, 'linux')?.source, '.github/workflows/CI-unix.yml');
    assert.equal(detectPipelineVerify(root, 'win32')?.source, '.github/workflows/CI-win.yml');
  });

  it('a pipeline whose commands do not build here falls back to the build system', async () => {
    const root = tmpProject({ '.github/workflows/ci.yml': 'jobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make -C build all\n', 'CMakeLists.txt': 'project(x)\nenable_testing()\n' });
    const cfg = JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1', models: ['m'] }] });
    const bus = new EventBus();
    const app = await createApp({ root, config: join(tmpProject({ 'c.json': cfg }), 'c.json'), bus, requireModels: false, learn: false });
    assert.equal(app.config.verify.build, 'make -C build all');
    assert.deepEqual(app.config.verify.alternatives, [{ build: 'cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4', test: 'ctest --test-dir build -C Debug --output-on-failure', source: 'CMakeLists.txt' }]);
    assert.ok(bus.history.some((e) => /when its build fails: CMakeLists\.txt's/.test(e.message ?? '')));
  });

  it('GitHub jobs: subshell cd, autotools configure, a folder next to the checkout, script variables, configure is a build step', () => {
    const auto = 'jobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n          ./autogen.sh\n          mkdir build\n          (cd build && ../configure)\n      - run: make -C build -j4\n';
    assert.deepEqual(verifyFromPipeline(auto, 'ci.yml', 'linux'), { build: './autogen.sh && mkdir -p build && cd build && ../configure && cd .. && make -C build -j4', test: '', source: 'ci.yml' });
    // distcheck packs a release and builds it again: the same tests run in the build folder (check)
    const dist = auto.replace('make -C build -j4', 'make -C build distcheck');
    assert.deepEqual(verifyFromPipeline(dist, 'ci.yml', 'linux'), { build: './autogen.sh && mkdir -p build && cd build && ../configure', test: 'make -C build check', source: 'ci.yml' });
    // ${{ runner.workspace }}/build is outside the checkout there: a folder inside it here, $GITHUB_WORKSPACE relative to it
    const ws = 'jobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cmake -E make_directory ${{runner.workspace}}/build\n      - name: Build and test\n        working-directory: ${{runner.workspace}}/build\n        run: |\n          threads=`nproc`\n          cmake $GITHUB_WORKSPACE\n          cmake --build . --parallel $threads\n      - working-directory: ${{runner.workspace}}/build\n        run: ctest\n';
    assert.deepEqual(verifyFromPipeline(ws, 'ci.yml', 'linux'), { build: 'mkdir -p build && cd build && cmake .. && threads=`nproc` && cmake --build . --parallel $threads', test: 'mkdir -p build && cd build && ctest', source: 'ci.yml' });
    // an expression with braces inside (format('{0}')) is a value it does not have
    const fmt = `jobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cmake \${{format('-G "{0}"', matrix.gen)}} -S . -B build\n      - run: cmake --build build\n`;
    const v = verifyFromPipeline(fmt, 'ci.yml', 'linux');
    assert.equal(v?.build, 'cmake --build build');
    assert.equal(v?.waiting?.length, 1);
  });

  it('a pipeline with a step still waiting for a value: the build system goes first', async () => {
    const root = tmpProject({ '.github/workflows/ci.yml': `jobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cmake \${{ format('{0}', matrix.gen) }} -S . -B build\n      - run: cmake --build build\n`, 'CMakeLists.txt': 'project(x)\nenable_testing()\n' });
    const cfg = JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1', models: ['m'] }] });
    const app = await createApp({ root, config: join(tmpProject({ 'c.json': cfg }), 'c.json'), bus: new EventBus(), requireModels: false, learn: false });
    assert.equal(app.config.verify.build, 'cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4');
  });

  it('GitLab includes: local files (also with a pattern and nested), their variables; other projects and URLs are skipped; pipelineFile', () => {
    const root = tmpProject({
      '.gitlab-ci.yml': "include:\n  - local: '/ci/build.yml'\n  - 'ci/tests/*.yml'\n  - project: other/templates\n    file: maven.yml\n  - remote: https://example.com/x.yml\nvariables:\n  OPTS: -B\nstages: [build, test]\n",
      'ci/build.yml': 'include: ci/common.yml\nvariables:\n  OPTS: -X\n  MODULE: gui\nbuild:\n  stage: build\n  script:\n    - mvn $OPTS -f $MODULE/pom.xml compile\n',
      'ci/common.yml': 'include: .gitlab-ci.yml\nlint:\n  script: [mvn checkstyle:check]\n',
      'ci/tests/unit.yml': 'unit:\n  stage: test\n  script:\n    - mvn $OPTS test\n',
      'ci/tests/notes.txt': 'not yaml',
      'pipelines/main.yml': 'job:\n  script:\n    - make\n    - make check\n',
    });
    // the main file's variable wins over the included one
    assert.deepEqual(detectPipelineVerify(root, 'linux'), { build: 'mvn -B -f gui/pom.xml compile', test: 'mvn -B test', source: '.gitlab-ci.yml' });
    // a file under another name, as the project's CI/CD settings may name it
    assert.deepEqual(detectPipelineVerify(root, 'linux', 'pipelines/main.yml'), { build: 'make', test: 'make check', source: 'pipelines/main.yml' });
    assert.equal(detectPipelineVerify(root, 'linux', 'pipelines/none.yml'), undefined);
    // .gitlab/ and ci/ folders are looked at too
    const other = tmpProject({ '.gitlab/ci/pipeline.yml': 'test:\n  script:\n    - ./gradlew test\n' });
    assert.deepEqual(detectPipelineVerify(other, 'win32'), { build: '', test: 'gradlew test', source: '.gitlab/ci/pipeline.yml' });
  });

  it('variables the pipeline does not set: reported, filled from known values, ${X:-default}, GitLab inputs', () => {
    const yml = 'spec:\n  inputs:\n    level:\n      default: O2\n---\nbuild:\n  script:\n    - cmake -S . -B build -DCMAKE_BUILD_TYPE=$BUILD_TYPE -DOPT=$[[ inputs.level ]]\n    - make -C build TARGET=${BOARD:-sim}\n    - $MAKE_TOOL test\n    - echo $NOT_A_BUILD\n';
    const open = verifyFromPipeline(yml, '.gitlab-ci.yml', 'linux');
    assert.deepEqual(open, { build: 'make -C build TARGET=sim', test: '', source: '.gitlab-ci.yml', missing: ['BUILD_TYPE', 'MAKE_TOOL'], waiting: ['cmake -S . -B build -DCMAKE_BUILD_TYPE=$BUILD_TYPE -DOPT=O2', '$MAKE_TOOL test'] });
    assert.deepEqual(verifyFromPipeline(yml, '.gitlab-ci.yml', 'linux', { BUILD_TYPE: 'Release', MAKE_TOOL: 'make', BOARD: 'stm32' }), { build: 'cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DOPT=O2 && make -C build TARGET=stm32', test: 'make test', source: '.gitlab-ci.yml' });
    assert.deepEqual(variablesIn('a $X ${Y} $(Z) ${{ env.W }} $[[ inputs.v ]] ${D:-1}'), ['X', 'Y', 'Z', 'W', 'v', 'D']);
    // Windows batch and PowerShell variables are variables too: never run with %PLATFORM% unfilled
    const win = 'build:\n  script:\n    - mvn clean package -P%PLATFORM%\n    - mvn test -Dx=$env:OPT\n';
    assert.deepEqual(verifyFromPipeline(win, '.gitlab-ci.yml', 'win32')?.missing, ['PLATFORM', 'OPT']);
    assert.equal(verifyFromPipeline(win, '.gitlab-ci.yml', 'win32', { PLATFORM: 'win64', OPT: '1' })?.build, 'mvn clean package -Pwin64');
    // an empty value (given when the pipeline starts) is not a value; Azure parameters and list variables
    assert.deepEqual(verifyFromPipeline('variables:\n  PLATFORM: ""\nb:\n  script:\n    - make $PLATFORM\n', 'x.yml', 'linux')?.missing, ['PLATFORM']);
    const az = 'parameters:\n- name: platform\n  default: linux64\nvariables:\n- name: JOBS\n  value: -j4\nsteps:\n- script: make ${{ parameters.platform }} $(JOBS)\n';
    assert.equal(verifyFromPipeline(az, 'azure-pipelines.yml', 'linux')?.build, 'make linux64 -j4');
    // only open variables: the file still counts (the analysis looks for them)
    assert.deepEqual(detectPipelineVerify(tmpProject({ '.gitlab-ci.yml': 'b:\n  script:\n    - make $T\n' }), 'linux'), { build: '', test: '', source: '.gitlab-ci.yml', missing: ['T'], waiting: ['make $T'] });
  });

  it('a skill can give the build/test commands: it wins over the pipeline, the configuration wins over it', async () => {
    const root = tmpProject({
      '.gitlab-ci.yml': 'b:\n  script:\n    - make $T\n',
      '.kurultay/skills/build/SKILL.md': '---\nname: build\ndescription: How this project is built\nbuild: cmake -S . -B out && cmake --build out\ntest: ctest --test-dir out\n---\nBuild with CMake.\n',
    });
    const cfg = (extra: Record<string, unknown> = {}) => join(tmpProject({ 'c.json': JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1', models: ['m'] }], skills: { includeUser: false }, ...extra }) }), 'c.json');
    const bus = new EventBus();
    const app = await createApp({ root, config: cfg(), bus, requireModels: false, learn: false });
    assert.deepEqual([app.config.verify.build, app.config.verify.test, app.verifyFrom], ['cmake -S . -B out && cmake --build out', 'ctest --test-dir out', 'skill build']);
    assert.ok(bus.history.some((e) => /build\/test commands from the skill build/.test(e.message ?? '')));
    assert.equal(app.config.verify.alternatives, undefined, 'no pipeline command can run yet');
    // a pipeline with commands: they are tried when the skill's build fails
    writeFileSync(join(root, '.gitlab-ci.yml'), 'b:\n  script:\n    - make all\n    - make check\n');
    const both = await createApp({ root, config: cfg(), bus, requireModels: false, learn: false });
    assert.deepEqual(both.config.verify.alternatives, [{ build: 'make all', test: 'make check', source: '.gitlab-ci.yml' }]);
    assert.ok(bus.history.some((e) => /when its build fails: \.gitlab-ci\.yml's \(build `make all` · test `make check`\)/.test(e.message ?? '')));
    const own = await createApp({ root, config: cfg({ verify: { build: 'make' } }), requireModels: false, learn: false });
    assert.deepEqual([own.config.verify.build, own.verifyFrom], ['make', undefined]);
  });
});

describe('GitHub workflows: expressions and matrices', () => {
  it('fallbacks in expressions, a matrix include for this host, a folder next to the checkout; broken YAML gives nothing', () => {
    const wf = [
      'jobs:',
      '  build:',
      '    runs-on: ${{ matrix.os }}',
      '    strategy:',
      '      matrix:',
      '        include:',
      '          - os: ubuntu-latest',
      '            cc: gcc',
      '          - os: windows-latest',
      '            cc: cl',
      '            extra: x',
      '    steps:',
      "      - run: cmake -S . -B ${{ runner.workspace }}/out -DEX=${{ matrix.examples || 'ON' }} -DCC=${{ matrix.cc }}",
      '      - run: cmake --build ${{ runner.workspace }}/out',
      '      - run: ctest --test-dir ${{ runner.workspace }}/out',
    ].join('\n');
    const linux = verifyFromPipeline(wf, 'ci.yml', 'linux')!;
    assert.match(linux.build!, /-DEX=ON -DCC=gcc/);
    assert.match(linux.build!, /cmake -S \. -B \.\/out /, 'a folder next to the checkout is one inside the project here');
    assert.match(linux.test!, /^ctest --test-dir \.\/out$/);
    assert.match(verifyFromPipeline(wf, 'ci.yml', 'win32')!.build!, /-DCC=cl/);
    assert.equal(verifyFromPipeline('jobs: [unclosed', 'ci.yml', 'linux'), undefined);
    const env = 'env:\n  EX: OFF\njobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cmake -S . -B b -DEX=${{ env.EX || \'ON\' }} && cmake --build b\n';
    assert.match(verifyFromPipeline(env, 'ci.yml', 'linux')!.build!, /-DEX=OFF/);
  });
});
