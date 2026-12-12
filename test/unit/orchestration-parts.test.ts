import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { type MockServerHandle } from '../../src/mock/server.js';
import { detectVerifyCommands } from '../../src/analyze/verify.js';
import { tmpProject } from '../helpers.js';

const servers: MockServerHandle[] = [];
after(async () => {
  await Promise.all(servers.map((s) => s.close()));
});

describe('verification', () => {

  it('detects build systems for kurultay init', () => {
    const cases: Array<[Record<string, string>, RegExp, RegExp | null]> = [
      [{ 'CMakeLists.txt': 'enable_testing()\nadd_test(NAME t COMMAND t)' }, /cmake --build/, /ctest/],
      [{ 'CMakeLists.txt': 'project(x)' }, /cmake --build/, null],
      [{ 'meson.build': '' }, /meson compile/, /meson test/],
      [{ 'pom.xml': '', 'src/test/A.java': '' }, /mvn -B -q -DskipTests package/, /mvn -B -q test/],
      [{ 'pom.xml': '' }, /mvn -B/, null],
      [{ gradlew: '', 'build.gradle': '' }, /\.\/gradlew -q assemble|gradlew -q assemble/, /test/],
      [{ 'build.gradle.kts': '' }, /gradle -q assemble/, /test/],
      [{ 'app.sln': '' }, /dotnet build "app.sln" -c Release/, /dotnet test/],
      [{ 'Cargo.toml': '' }, /cargo build/, /cargo test/],
      [{ 'go.mod': '' }, /go build/, /go test/],
      [{ 'package.json': '{"scripts":{"build":"tsc","test":"node --test","lint":"eslint ."}}' }, /npm run build/, /npm test/],
      [{ 'pyproject.toml': '' }, /^$/, /pytest/],
      [{ Makefile: 'all:\n\ntest:\n\techo\n' }, /make -j/, /make test/],
      [{ Makefile: 'all:\n\ncheck:\n\techo\n' }, /make -j/, /make check/],
      [{ 'README.md': '' }, /^$/, null],
    ];
    for (const [files, build, test] of cases) {
      const v = detectVerifyCommands(tmpProject(files));
      assert.match(v.build ?? '', build, JSON.stringify(files));
      if (test) assert.match(v.test ?? '', test, JSON.stringify(files));
      else assert.equal(v.test, '');
    }
    assert.equal(detectVerifyCommands(tmpProject({ 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\""}}' })).test, '');
  });
});

