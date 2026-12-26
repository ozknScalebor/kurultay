/** Which pictures of a request go to a model whose server refuses some: the search by itself, without a server. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PictureMemory, PictureSearch } from '../../src/llm/picture-search.js';

/** a run and a server that takes a request with these pictures, or not: what each request was sent with (one letter for a picture) */
function run(takes: (pictures: string) => boolean, most = 999) {
  const memory = new PictureMemory();
  const step = (all: string): string[] => {
    const s = new PictureSearch(memory, [...all]);
    const sent: string[] = [];
    for (;;) {
      const goes = s.pick(most).map((x, i) => (x === true ? all[i] : '')).join('');
      sent.push(goes);
      if (!goes) return sent;
      if (takes(goes)) {
        s.took();
        return sent;
      }
      assert.ok(sent.length < 50, sent.join(' '));
      s.refused('no');
    }
  };
  return { step, work: (all: string): string[] => { memory.again(); return step(all); } };
}

const letters = (n: number, from = 97): string => Array.from({ length: n }, (_x, i) => String.fromCharCode(from + i)).join('');

describe('the pictures of a request that a server refuses', () => {
  it('whichever of them it cannot read, and however many it takes at once: all the others go after a few messages, a request is refused a few times at most, and later messages twice or three times', () => {
    for (const n of [1, 2, 3, 5, 8]) {
      const all = letters(n);
      for (let bad = 0; bad < 2 ** n; bad++) {
        const isBad = (x: string): boolean => !!(bad & (1 << (x.charCodeAt(0) - 97)));
        const good = [...all].filter((x) => !isBad(x)).join('');
        for (const most of [999, 3, 1]) {
          for (const perWork of [1, 3]) {
            const t = run((l) => ![...l].some(isBad), most);
            const asked: string[][] = [];
            for (let w = 0; w < n + 2; w++) for (let i = 0; i < perWork; i++) asked.push(i ? t.step(all) : t.work(all));
            const what = `${n} pictures, not ${[...all].filter(isBad).join('')}, ${most} at once, ${perWork} in a work: ${asked.map((x) => x.join(' ')).join(' | ')}`;
            assert.ok(asked.every((x) => x.length <= 10), what);
            assert.equal(asked.at(-1)!.at(-1), good.slice(-most), what);
            assert.ok(asked.at(-perWork)!.length <= 4, what);
          }
        }
      }
    }
  });

  it('one more with each message: the good ones go at once, those before them too', () => {
    for (let bad = 0; bad < 2 ** 7; bad++) {
      const isBad = (x: string): boolean => !!(bad & (1 << (x.charCodeAt(0) - 97)));
      const t = run((l) => ![...l].some(isBad));
      for (let i = 1; i <= 7; i++) {
        const all = letters(i);
        const sent = t.work(all);
        assert.equal(sent.at(-1), [...all].filter((x) => !isBad(x)).join(''), sent.join(' '));
        assert.ok(sent.length <= 4, sent.join(' '));
      }
    }
  });

  it('very many new ones: each request brings it further', () => {
    const all = letters(120, 0x100);
    const t = run((l) => ![...l].some((x) => x.charCodeAt(0) % 40 === 7));
    const asked = Array.from({ length: 10 }, () => t.step(all));
    assert.ok(asked.every((x) => x.length <= 10), asked.map((x) => x.length).join());
    assert.equal(asked.at(-1)!.at(-1)!.length, 117);
  });

  it('its server refuses one it took before, in words that say nothing of pictures: the others go on at once', () => {
    let p = true;
    const t = run((l) => p || !l.includes('p'));
    assert.deepEqual(t.work('abp'), ['abp']);
    p = false;
    assert.deepEqual(t.work('abp'), ['abp', 'ab']);
    assert.deepEqual(t.work('abpc'), ['abpc', 'abc']);
    p = true;
    assert.deepEqual(t.work('abpc'), ['abpc']);
  });

  it('its server takes none for a while and then all but one: each good one comes back, whichever it is', () => {
    for (const x of 'abcdef') {
      let eyes = true;
      const t = run((l) => eyes && !l.includes(x));
      t.work('abcdef');
      eyes = false;
      for (let i = 0; i < 3; i++) assert.equal(t.work('abcdef').at(-1), '');
      eyes = true;
      const asked = Array.from({ length: 4 }, () => t.work('abcdef').at(-1));
      assert.equal(asked.at(-1), 'abcdef'.replace(x, ''), asked.join(' '));
    }
  });

  it('it takes none any more: a request finds that out in a few steps, the next ones of the work ask no more', () => {
    let eyes = true;
    const t = run(() => eyes);
    const all = letters(16);
    t.work(all);
    eyes = false;
    assert.deepEqual(t.step(all).map((x) => x.length), [16, 8, 4, 2, 1, 0]);
    assert.deepEqual(t.step(all), ['']);
    assert.equal(t.work(all).length, 3);
    eyes = true;
    assert.deepEqual(t.work(all), [all]);
  });

  it('a good one refused in a bad moment, beside some it cannot read, with a new one in each message or none: its turn comes', () => {
    for (const first of ['bxyz', 'xbyz', 'xybz', 'xyzb']) {
      for (const more of [letters(6, 99), '      ']) {
        let bad = true;
        const t = run((l) => !bad && !/[xyz]/.test(l));
        t.work(first);
        bad = false;
        let all = first;
        const asked: string[] = [];
        for (const n of more) asked.push(t.work(all += n.trim()).at(-1)!);
        assert.equal(asked.at(-1), all.replace(/[xyz]/g, ''), `${first}: ${asked.join(' ')}`);
      }
    }
  });

  it('those that its server most likely does not take: as many as there is room for, never in the place of one it takes', () => {
    const memory = new PictureMemory();
    const goes = (all: string, ...how: [number, number?, number?]): string => new PictureSearch(memory, [...all]).pick(...how).map((x, i) => (x === true ? all[i] : x === 'most' ? '>' : x === 'room' ? '.' : '-')).join('');
    assert.deepEqual([goes('abcdef', 3), goes('abcdef', 3, 6), goes('abcdef', 3, 6, 1), goes('abcdef', 3, 5, 9), goes('abcdef', 0, 6, 2), goes('abcdef', 0, 6, 0)], ['>>>def', 'abcdef', '..cdef', '>bcdef', '....ef', '......']);
    memory.hold('f', 'no', true);
    assert.equal(goes('abcdef', 3), '>>cde-');
    memory.again();
    // (f was refused before)
    assert.deepEqual([goes('abcdef', 3), goes('abcdef', 3, 3, 0), goes('abcdef', 9), goes('abcdef', 9, 9, 0)], ['>>>def', '>>cde.', 'abcdef', 'abcde.']);
  });

  it('too long with them: half of those it most likely does not take, then none of them; without one it is too long by itself', () => {
    const memory = new PictureMemory();
    const s = new PictureSearch(memory, [...'abcdef']);
    const goes = (): string => s.pick(1, 6, 9).map((x, i) => (x === true ? 'abcdef'[i] : '')).join('');
    const sent = [goes()];
    assert.equal(s.looking, false);
    for (;;) {
      const r = s.fewer('too long');
      sent.push(goes());
      if (r !== true) {
        assert.equal(r, 'none');
        break;
      }
    }
    assert.deepEqual(sent, ['abcdef', 'def', 'ef', 'f']);
    assert.deepEqual([s.fewer('too long'), s.looking], [false, true]);
    // … one that was refused before, too: not again until the next message
    memory.hold('a', 'no', true);
    memory.again();
    const t = new PictureSearch(memory, ['a', 'b']);
    assert.deepEqual(t.pick(9), [true, true]);
    assert.equal(t.fewer('too long'), 'none');
    assert.deepEqual([t.pick(9), new PictureSearch(memory, ['a', 'b']).pick(9)], [[{ said: 'too long' }, true], [{ said: 'too long' }, true]]);
  });

  it('too many, or too large together: the newest half, none of them is remembered for it', () => {
    const memory = new PictureMemory();
    const all = letters(9);
    const s = new PictureSearch(memory, [...all]);
    const sent: string[] = [];
    for (let i = 0; i < 4; i++) {
      sent.push(s.pick(99).map((x, k) => (x === true ? all[k] : '')).join(''));
      if (i < 3) s.half('too large');
    }
    assert.deepEqual([sent, s.looking], [['abcdefghi', 'fghi', 'hi', 'i'], true]);
    s.took();
    assert.deepEqual([...all].filter((x) => memory.found(x) || memory.held(x) !== undefined), []);
  });

  it('the same picture twice; refused for something else: nothing is remembered', () => {
    const t = run((l) => !l.includes('x'));
    assert.deepEqual(t.step('axax'), ['axax', 'aa']);
    assert.deepEqual(run((l) => !l.includes('x'), 1).step('aaxx'), ['x', 'a']);
    const u = run(() => false);
    const memory = new PictureMemory();
    const s = new PictureSearch(memory, ['a', 'b']);
    while (s.pick(9).includes(true)) s.refused('the schema is wrong');
    assert.deepEqual(s.pick(9), [{ said: 'the schema is wrong' }, { said: 'the schema is wrong' }]);
    s.forget();
    assert.deepEqual(new PictureSearch(memory, ['a', 'b']).pick(9), [true, true]);
    assert.deepEqual(u.step('a'), ['a', '']);
  });
});
