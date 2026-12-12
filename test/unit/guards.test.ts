import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyReplacement, normalizeUnicode } from '../../src/probe/edits.js';
import { classifyHttp, parseRetryAfter } from '../../src/llm/client.js';

describe('robust edits', () => {
  it('preserves CRLF line endings', () => {
    const out = applyReplacement('a\r\nb\r\nc\r\n', 'b\nc', 'B\nC');
    assert.equal(out, 'a\r\nB\r\nC\r\n');
    assert.equal(applyReplacement('x\r\ny\r\n', 'y\r\n', 'z\r\n'), 'x\r\nz\r\n');
    assert.equal(applyReplacement('x\ny\n', 'y\r\n', 'z\r\n'), 'x\nz\n');
  });

  it('matches through smart quotes, dashes and NBSP', () => {
    assert.equal(normalizeUnicode('“hi” — it’s ok…'), '"hi" - it\'s ok...');
    const file = 'const s = "a - b";\nlog(\'it\'s\');\n';
    const out = applyReplacement(file, 'const s = “a – b”;', 'const s = "a + b";');
    assert.equal(out, 'const s = "a + b";\nlog(\'it\'s\');\n');
  });
});

describe('Retry-After handling', () => {
  it('parses seconds and HTTP dates', () => {
    assert.equal(parseRetryAfter(null), undefined);
    assert.equal(parseRetryAfter('2'), 2000);
    assert.equal(parseRetryAfter(' 0.5 '), 500);
    const now = Date.parse('2026-01-01T00:00:00Z');
    assert.equal(parseRetryAfter('Thu, 01 Jan 2026 00:00:30 GMT', now), 30_000);
    assert.equal(parseRetryAfter('Wed, 31 Dec 2025 00:00:00 GMT', now), 0);
    assert.equal(parseRetryAfter('soon'), undefined);
  });

  it('attaches the wait to rate-limit and overloaded errors', () => {
    const rl = classifyHttp(429, 'slow down', 'm', '3');
    assert.equal(rl.kind, 'rate_limit');
    assert.equal(rl.retryAfterMs, 3000);
    const busy = classifyHttp(503, 'busy', 'm', '1');
    assert.equal(busy.kind, 'server');
    assert.equal(busy.retryAfterMs, 1000);
    assert.equal(classifyHttp(503, 'busy', 'm').retryAfterMs, undefined);
  });
});

