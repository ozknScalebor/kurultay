/** Which pictures of a request go to a model whose server refuses some: the search by itself, without a server. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IMAGE_TOKENS } from '../../src/llm/images.js';
import { PictureMemory, PictureSearch, roomBeside, whyOut } from '../../src/llm/picture-search.js';

/** a run and a server that takes a request with these pictures, or not (it says when they are more than `most`): what each request was sent with (one letter for a picture) */
function run(takes: (pictures: string) => boolean, most = Infinity) {
  const memory = new PictureMemory();
  const step = (all: string): string[] => {
    const s = new PictureSearch(memory, [...all]);
    const sent: string[] = [];
    for (;;) {
      const goes = s.pick().map((x, i) => (x === true ? all[i] : '')).join('');
      sent.push(goes);
      if (!goes) return sent;
      assert.ok(sent.length < 50, sent.join(' '));
      if (goes.length > most) {
        s.limit(most);
        continue;
      }
      if (takes(goes)) {
        s.took();
        return sent;
      }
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
        for (const most of [Infinity, 3, 1]) {
          for (const perWork of [1, 3]) {
            const t = run((l) => ![...l].some(isBad), most);
            const asked: string[][] = [];
            for (let w = 0; w < n + 2; w++) for (let i = 0; i < perWork; i++) asked.push(i ? t.step(all) : t.work(all));
            const what = `${n} pictures, not ${[...all].filter(isBad).join('')}, ${most} at once, ${perWork} in a work: ${asked.map((x) => x.join(' ')).join(' | ')}`;
            assert.ok(asked.every((x) => x.length <= (most < n ? 11 : 10)), what);
            assert.equal(asked.at(-1)!.at(-1), good.slice(-most), what);
            assert.ok(asked.at(-perWork)!.length <= 4, what);
          }
        }
      }
    }
  });

  it('the newest is what the person asks about: it goes at once, whichever of the others it cannot read', () => {
    for (let bad = 0; bad < 2 ** 7; bad++) {
      const sent = run((l) => ![...l].some((x) => x !== 'h' && bad & (1 << (x.charCodeAt(0) - 97)))).work('abcdefgh');
      assert.ok(sent.at(-1)!.endsWith('h') && sent.length <= 4, sent.join(' '));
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

  it('the same picture twice; refused for something else: nothing is remembered', () => {
    const t = run((l) => !l.includes('x'));
    assert.deepEqual(t.step('axax'), ['axax', 'xx', 'aa']);
    assert.deepEqual(run((l) => !l.includes('x'), 1).step('aaxx'), ['aaxx', 'x', 'a']);
    const u = run(() => false);
    const memory = new PictureMemory();
    const s = new PictureSearch(memory, ['a', 'b']);
    while (s.pick().includes(true)) s.refused('the schema is wrong');
    assert.deepEqual(s.pick(), [{ said: 'the schema is wrong' }, { said: 'the schema is wrong' }]);
    s.forget();
    assert.deepEqual(new PictureSearch(memory, ['a', 'b']).pick(), [true, true]);
    assert.deepEqual(u.step('a'), ['a', '']);
  });

  /** one request by hand: what goes now (one letter for a picture), and why the others do not */
  const by = (memory: PictureMemory, all: string, room?: number, blind?: boolean) => {
    const s = new PictureSearch(memory, [...all]);
    const goes = (): string => s.pick(room, blind).map((x, i) => (x === true ? all[i] : '')).join('');
    return { s, goes, out: (): string[] => s.pick(room, blind).filter((x) => x !== true).map((x) => whyOut(x as Exclude<typeof x, true>, memory.most)) };
  };
  const NO_ROOM = 'there is no room for it in its window beside the rest';

  it('those it is given for sure count for the window; one that was left out once is given as far as there is room, and never counts again', () => {
    const m = new PictureMemory();
    // (nothing is known: all of them go, and whether they fit was asked before)
    assert.deepEqual([m.sure([...'abcd']), by(m, 'abcd', 0).goes()], [4, 'abcd']);
    // its model sees none: all are only tried, the newest there is room for
    const blind = by(m, 'abcd', 2, true);
    assert.deepEqual([blind.goes(), blind.out()], ['cd', [NO_ROOM, NO_ROOM]]);
    blind.s.took();
    assert.deepEqual([m.sure([...'abcd']), by(m, 'abcd', 3).goes(), by(m, 'abcd', 0).goes()], [0, 'bcd', '']);
    assert.deepEqual([m.sure([...'abcde']), by(m, 'abcde', 1).goes()], [1, 'de'], 'a new one counts, and goes in any case');
    // the conversation went on without them
    const n = new PictureMemory();
    n.without([...'ab']);
    assert.deepEqual([n.sure([...'abc']), by(n, 'abc', 0).goes(), by(n, 'abc', 1).goes()], [1, 'c', 'bc']);
    // one that is refused does not count from then on, whatever becomes of the request
    const o = new PictureMemory();
    const refused = by(o, 'a');
    refused.goes();
    refused.s.refused('no');
    assert.equal(o.sure(['a']), 0);
    // it takes two for sure; the newest is the one it refuses: the two before it take its place, and count
    const q = new PictureMemory();
    by(q, 'abcd').s.limit(2);
    q.again();
    const { s, goes } = by(q, 'abcd');
    const sent = [goes()];
    for (let i = 0; i < 3; i++) {
      s.refused('no');
      sent.push(goes());
    }
    s.took();
    assert.deepEqual([sent, q.sure([...'abcd'])], [['abcd', 'cd', 'd', 'abc'], 2]);
  });

  it('too long for its window with those that are only tried: half of them, and so on; none was tried: it is too long without them', () => {
    const m = new PictureMemory();
    m.without([...'abcdefgh']);
    const all = 'abcdefghi';
    const one = by(m, all);
    const sent = [one.goes()];
    while (one.s.fewer()) sent.push(one.goes());
    assert.deepEqual(sent, ['abcdefghi', 'efghi', 'ghi', 'hi', 'i']);
    assert.equal(by(m, all).goes(), all, 'that says nothing of the others: it was too long before');
    // so many fit: the next requests of the work ask for no more, with a new one there is room for one less
    const two = by(m, all);
    two.goes();
    two.s.fewer();
    assert.equal(two.goes(), 'efghi');
    two.s.took();
    assert.deepEqual([by(m, all).goes(), by(m, `${all}j`).goes(), by(m, 'abc').goes()], ['efghi', 'fghij', 'abc']);
    m.again();
    assert.equal(by(m, all).goes(), all);
  });

  it('too many, or too large together: without those that are only tried; then the newer half – until the next work; one that is too large by itself: the others were not too much', () => {
    const m = new PictureMemory();
    m.without([...'abc']);
    const s = by(m, 'abcdefgh', 2);
    assert.equal(s.goes(), 'bcdefgh');
    s.s.half('too large');
    assert.equal(s.goes(), 'cdefgh', 'nor does the one before them take their place');
    s.s.half('too large');
    assert.equal(s.goes(), 'defgh');
    assert.equal(m.sure([...'abcdefgh']), 5, 'no more than these count from here on');
    s.s.half('too large');
    assert.deepEqual([s.goes(), m.sure([...'abcdefgh'])], ['fgh', 3]);
    s.s.took();
    assert.deepEqual([by(m, 'abcdefgh').goes(), by(m, 'abcdefghi').goes(), m.sure([...'abcdefgh'])], ['fgh', 'fghi', 3]);
    assert.deepEqual([...'abcde'].map((x) => m.of(x).found), [0, 0, 0, 0, 0], 'none of them is one it cannot read');
    m.again();
    assert.equal(by(m, 'abcdefgh', 0).goes(), 'fgh', 'they shorten nothing');
    assert.equal(by(m, 'abcdefgh').goes(), 'abcdefgh');
    // (all of them are only tried, or the newest is)
    const tries = by(m, 'abcd');
    tries.goes();
    tries.s.half('too large');
    assert.equal(tries.goes(), 'cd');
    const k = new PictureMemory();
    k.without([...'abc']);
    const last = by(k, 'abdec');
    last.goes();
    last.s.fewer();
    assert.equal(last.goes(), 'dec');
    last.s.half('too large');
    assert.equal(last.goes(), 'de');
    const n = new PictureMemory();
    const t = by(n, 'abx');
    t.goes();
    t.s.half('too large');
    assert.equal(t.goes(), 'bx');
    t.s.half('too large');
    assert.equal(t.goes(), 'x');
    t.s.refused('too large');
    assert.equal(t.goes(), 'ab');
    // the same picture twice is one too large, too
    const u = by(new PictureMemory(), 'xx');
    u.goes();
    u.s.half('too large');
    assert.equal(u.goes(), '');
  });

  it('too large together, whichever they are: what fits comes back with the next works, one of them with each, and the one that is too large holds up none of the others', () => {
    for (const n of [3, 5, 7]) {
      const all = letters(n);
      for (let large = 0; large < 2 ** n; large++) {
        // (a large one alone is too much; of the others `limit` at once)
        for (const limit of [2, 3, Infinity]) {
          const size = (x: string): number => (large & (1 << (x.charCodeAt(0) - 97)) ? 99 : 1);
          const fits = (l: string): boolean => [...l].reduce((sum, x) => sum + size(x), 0) <= Math.min(limit, 98);
          const m = new PictureMemory();
          const works: string[][] = [];
          // (all in one message, or one more with each)
          for (const first of [n, 1]) {
            works.length = 0;
            for (let w = 0; w < 3 * n; w++) {
              const now = all.slice(0, first + w);
              m.again();
              const { s, goes } = by(m, now);
              const sent = [goes()];
              while (sent.at(-1) && !fits(sent.at(-1)!)) {
                if (sent.at(-1)!.length > 1 && !s.known) s.half('no');
                else s.refused('no');
                sent.push(goes());
                assert.ok(sent.length < 30, sent.join(' '));
              }
              s.took();
              works.push(sent);
            }
            const what = `${all}, too large ${[...all].filter((x) => size(x) > 1).join('')}, ${limit} at once: ${works.map((w) => w.join(' ')).join(' | ')}`;
            assert.equal(works.at(-1)!.at(-1)!.length, Math.min(limit, [...all].filter((x) => size(x) === 1).length), what);
            assert.ok(works.every((w) => w.length <= 10) && works.slice(-3).every((w) => w.length <= 5), what);
          }
        }
      }
    }
  });

  it('two of them too large by themselves, or one that it cannot read beside too many: each is found once', () => {
    const t = (server: (l: string) => 'many' | 'no' | undefined, all: string): string[] => {
      const { s, goes } = by(new PictureMemory(), all);
      const sent: string[] = [];
      for (;;) {
        const l = goes();
        sent.push(l);
        assert.ok(sent.length < 30, sent.join(' '));
        const says = l ? server(l) : undefined;
        if (!says) return sent;
        if (says === 'many' && l.length > 1) s.half(says);
        else s.refused(says);
      }
    };
    assert.deepEqual(t(() => 'many', 'abx'), ['abx', 'bx', 'x', 'ab', 'b', 'a', '']);
    assert.deepEqual(t((l) => (l.includes('x') ? 'no' : l.includes('y') || l.length > 2 ? 'many' : undefined), 'abyx'), ['abyx', 'yx', 'x', 'aby', 'by', 'y', 'ab']);
  });

  it('it takes a few at once and does not say so, or one, and many it cannot read: one it took before is always there', () => {
    let seed = 7;
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 300; round++) {
      const [most, told] = [1 + rnd(5), rnd(2) > 0];
      const m = new PictureMemory();
      let all = 'a';
      for (let work = 0; work < 6; work++) {
        m.again();
        const { s, goes } = by(m, all);
        const sent: string[] = [];
        for (;;) {
          const l = goes();
          sent.push(l);
          assert.ok(l && sent.length <= 11, `${most} ${told}: ${sent.join(' ')}`);
          if (l.length > most && told) s.limit(most);
          else if (l.length > most) s.half('too many');
          else if (/[A-Z]/.test(l)) s.refused('no');
          else break;
        }
        s.took();
        for (let i = rnd(7); i > 0; i--) all += String.fromCharCode((rnd(3) ? 65 : 97) + all.length % 26);
      }
    }
  });

  it('… and with very many of them: after some refusals the newest of those it took before', () => {
    const lengths = (good: string, bad: number, room = (_n: number): number => Infinity): number[] => {
      const m = new PictureMemory();
      m.take(new Set(good), new Set());
      if (room(0) === 0) m.without([...good]);
      const all = [...good, ...Array.from({ length: bad }, (_x, i) => String.fromCharCode(0x100 + i))];
      const s = new PictureSearch(m, all);
      const sent: string[] = [];
      for (;;) {
        const goes = s.pick(room(sent.length));
        sent.push(all.filter((_x, i) => goes[i] === true).join(''));
        const l = sent.at(-1)!;
        assert.ok(l && sent.length < 20, sent.map((x) => x.length).join());
        if (l.length > 1 && !(room(0) === 0 && sent.length === 1)) s.half('too many');
        else if (l !== good.at(-1)) s.refused('no');
        else return sent.map((x) => x.length);
      }
    };
    assert.deepEqual(lengths('a', 200), [201, 101, 51, 26, 13, 7, 4, 1]);
    assert.deepEqual(lengths('abcdefgh', 25), [33, 17, 9, 5, 3, 2, 1, 1]);
    // (there was no room for it at first)
    assert.deepEqual(lengths('a', 200, (n) => (n ? 1 : 0)), [200, 100, 50, 25, 13, 7, 4, 1]);
  });

  it('two requests at once: what one of them was refused and the other one was given with an answer is good', () => {
    const m = new PictureMemory();
    const [one, two] = [by(m, 'a'), by(m, 'a')];
    assert.deepEqual([one.goes(), two.goes()], ['a', 'a']);
    two.s.refused('busy');
    assert.equal(by(m, 'a').goes(), '');
    one.s.took();
    assert.deepEqual([by(m, 'a').goes(), m.of('a').found], ['a', 0]);
    const [three, four] = [by(m, 'ab'), by(m, 'ab')];
    assert.deepEqual([three.goes(), four.goes()], ['ab', 'ab']);
    four.s.half('too large');
    assert.equal(by(m, 'ab').goes(), 'b');
    three.s.took();
    assert.equal(by(m, 'ab').goes(), 'ab');
    // … a message comes in between: it goes once more, and is taken
    const five = by(m, 'c');
    five.goes();
    five.s.refused('busy');
    m.again();
    assert.equal(five.goes(), 'c');
    five.s.took();
    assert.deepEqual([m.of('c').good, m.of('c').found], [true, 0]);
  });

  it('too long after some of the new ones were left out: they take no room from those it took before', () => {
    const m = new PictureMemory();
    by(m, 'abcd').s.took();
    m.without([...'abcd']);
    m.take(new Set('abcd'), new Set());
    const s = by(m, 'abcdwxyz');
    s.goes();
    s.s.refused('no');
    assert.equal(s.goes(), 'abcdyz');
    s.s.fewer();
    assert.equal(s.goes(), 'cdyz');
  });

  it('a limit it named: the newest; one more try with each work, then it is known again; it takes more: no limit', () => {
    const m = new PictureMemory();
    const s = by(m, 'abcd');
    s.goes();
    s.s.limit(2);
    assert.deepEqual([s.goes(), s.out(), m.sure([...'abcd'])], ['cd', ['its server takes 2 in one request', 'its server takes 2 in one request'], 2]);
    s.s.took();
    assert.equal(by(m, 'abcd').goes(), 'cd');
    m.again();
    assert.deepEqual([by(m, 'abcd', 0).goes(), by(m, 'abcd', 1).goes()], ['cd', 'bcd'], 'the others only as far as there is room');
    const few = by(m, 'cd');
    few.goes();
    few.s.took();
    assert.equal(by(m, 'abcd').goes(), 'abcd', 'no more than it takes: that says nothing');
    const more = by(m, 'abcd', 1);
    more.goes();
    more.s.took();
    assert.deepEqual([m.most, by(m, 'abcde', 0).goes()], [Infinity, 'cde']);
  });

  it('many new ones it cannot read: after some refusals it goes on with those it took before', () => {
    const t = run((l) => !/[A-Z]/.test(l));
    t.work('abc');
    const sent = t.work(`abc${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'}`);
    assert.equal(sent.at(-1), 'abc', sent.join(' '));
    assert.ok(sent.length <= 9, sent.join(' '));
  });

  it('refused for something else: what was known before is known again', () => {
    const m = new PictureMemory();
    const know = by(m, 'abx');
    know.goes();
    know.s.refused('x');
    know.goes();
    know.s.refused('x');
    know.goes();
    know.s.took();
    m.without(['a']);
    const before = [...'abxy'].map((x) => ({ ...m.of(x) }));
    const s = by(m, 'abxy');
    for (let i = 0; s.goes(); i++) {
      if (i === 0) s.s.fewer();
      else if (i === 1) s.s.half('the schema');
      else s.s.refused('the schema');
      assert.ok(i < 20);
    }
    s.s.forget();
    assert.deepEqual([...'aby'].map((x) => m.of(x).good), [...'aby'].map((_x, i) => before[[0, 1, 3][i]].good));
    assert.deepEqual([...'abxy'].map((x) => ({ out: m.of(x).out, extra: m.of(x).extra })), before.map((x) => ({ out: x.out, extra: x.extra })));
    assert.equal(m.fit, Infinity);
  });

  it('how many there is room for: beside the answer that is asked for, but the newest one when it fits at all', () => {
    const w = 32_768;
    assert.equal(roomBeside(w, 0, 4096), Math.floor((w - 4096) / 1.1 / IMAGE_TOKENS));
    assert.equal(roomBeside(w, 0, 4096, 8000), Math.floor((w - 8000) / 1.1 / IMAGE_TOKENS));
    assert.equal(roomBeside(w, 0, 4096, 60_000), Math.floor((w * 0.75) / 1.1 / IMAGE_TOKENS), 'a quarter of the window at most');
    assert.deepEqual([roomBeside(w, w - 4096 - IMAGE_TOKENS, 4096, 8000), roomBeside(w, w - 4096 - IMAGE_TOKENS + 1, 4096)], [1, 0]);
    assert.equal(roomBeside(w, w * 2, 4096), 0);
  });
});
