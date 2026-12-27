import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, git, reviewerTurn, say, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';

/**
 * The whole way of a merge request with a small model: reviewed, published, its comments given to the agent, pushed and
 * answered, the changes reviewed once more. The file and the model's words are the real ones – qwen3.5-9b through
 * llama.cpp with a window of 16K, a merge request on gitlab.com, 2026-12-26 –, put together from its reviews of this file
 * and of one like it; only what the second look said was not kept: its answers here are of the kind it took. The model
 * counts what it found, gives a fix with an indentation of its own and one that is only the line to add, writes "Comment 1
 * (satır 11):" where it was asked for "Comment 1: do", does what it was to leave, and says its closing word twice.
 *
 * Each step goes on from where the one before left the merge request, also when a check of that one failed.
 */

const FILE = 'tools/stats.py';
const STATS = `def mean(values):
    total = 0
    for i in range(1, len(values)):
        total += values[i]
    return total / len(values)


def read_config(path):
    f = open(path)
    data = f.read()
    return eval(data)


def find_user(conn, name):
    cur = conn.execute("SELECT id FROM users WHERE name = '" + name + "'")
    return cur.fetchone()[0]


class Cache:
    def get(self, key, store={}):
        if key in store:
            return store[key]
        store[key] = self.load(key)
        return store[key]

    def load(self, key):
        try:
            return int(key)
        except ValueError:
            return None
`;
/** what the agent made of it: comments 1 and 2 – and 3, which it was told to leave */
const FIXED = STATS.replace('def read_config', 'import ast\n\n\ndef read_config').replace('eval(data)', 'ast.literal_eval(data)')
  .replace(/ {4}cur = [^]*?\[0\]\n/, '    cur = conn.execute("SELECT id FROM users WHERE name = ?", [name])\n    result = cur.fetchone()\n    if result is None:\n        return None\n    return result[0]\n');

const EVAL = '`eval(data)` kullanımı kritik güvenlik açığıdır. Dış kaynaklı veri varsa saldırgan kod çalıştırabilir. `ast.literal_eval()` veya JSON parse kullanın.';
const SQL = 'SQL injection yuvası: `name` doğrudan SQL sorgusuna ekleniyor. Parametreli sorgu kullanın: `conn.execute("SELECT id FROM users WHERE name = ?", [name])`';
const NONE = 'Kullanıcı bulunamazsa `fetchone()` `None` döner ve `[0]` IndexError verir; bağlantı da kapatılmıyor. `None` kontrolü ekleyin.';
/** line, severity, comment, suggestion */
const FOUND: Array<[number, string, string, string?]> = [
  [3, 'major', '`mean` fonksiyonu ilk elemanı hesaplama dışı bırakıyor: `range(1, len(values))` yerine `range(len(values))` kullanılmalı.', '    for i in range(len(values)):'],
  [5, 'blocker', 'Boş liste durumunda `total / len(values)` sıfıra bölme hatası (ZeroDivisionError) verir. `len(values) > 0` kontrolü eklenmeli.'],
  [11, 'blocker', EVAL, '        import ast\n        return ast.literal_eval(data)'],
  [15, 'blocker', SQL, '    cur = conn.execute("SELECT id FROM users WHERE name = ?", (name,))'],
  [16, 'blocker', NONE, '    conn.close()'],
  [20, 'major', '`store={}` default argument mutable nesnedir ve tüm çağrılar arasında paylaşılır. `None` default değer kullanılmalı ve içerde oluşturulmalı.', '    def get(self, key, store=None):'],
  [23, 'major', '`store` None ise yeni bir dict oluşturulmalı: `store = {}` eklenmeli.', '        if store is None:\n            store = {}'],
];
const COUNTED = `Bu merge request'ta 7 adet ciddi sorun tespit ettim:

1. **mean()** - 0. indeks atlıyor ve boş liste için çöküyor
2. **read_config()** - \`eval()\` ile kod çalıştırma yuvası
3. **find_user()** - SQL injection yuvası ve \`None\` kontrolü eksik
4. **Cache.get()** - Mutlu default argüman sorunu ve yanlış kontrol

Dosyanın ilk okunuşunda sadece bu metodları gördüm; projenin diğer dosyalarındaki çağrıları kontrol edemedim.`;
/** true findings called wrong with a line that proves nothing (their own; one, quotes and all, the reason does not speak of), and one that is another's twin */
const WRONG = (id: string, line: number, code: string, why: string) => ({ id, verdict: 'wrong', why, proof: { path: FILE, line, code } });
const SECOND = [
  WRONG('F1', 3, 'for i in range(1, len(values)):', 'Döngünün 1\'den başlaması bilinçli görünüyor.'),
  WRONG('F2', 15, 'cur = conn.execute("SELECT id FROM users WHERE name = \'" + name + "\'")', 'Fonksiyon bu şekilde doğru çalışıyor.'),
  { id: 'F3', verdict: 'right' }, { id: 'F4', verdict: 'right' }, { id: 'F5', verdict: 'right' },
  WRONG('F6', 19, 'class Cache:', 'Python\'da yaygın bir kullanımdır.'),
  { id: 'F7', verdict: 'wrong', same: 'F6' },
];

type Row = { id: string; n: number; agent?: string; do?: boolean; why?: string; done?: boolean; anyway?: string };
type Detail = { running: boolean; review?: ReviewState; fix?: { work?: { session: string; dir: string; rows: Row[] } } };
type Pushed = { ok: boolean; closed?: boolean; error?: string; answers?: { rows: Row[] } };

describe('desktop service: a merge request with a small model, from its review to the answers', () => {
  let kit: DesktopAgentKit;
  let host: FakeHost;
  let svc: DesktopService;
  /** the reviewer: what it says at each step of a turn */
  let reviewer: (step: number, said: string) => MockReply | undefined;
  const call = <T>(method: string, params: Record<string, unknown> = {}) => svc.call(method, params) as Promise<T>;
  const id = () => host.id(5);
  const detail = () => call<Detail>('reviews.get', { id: id(), refresh: true });
  const review = async (): Promise<ReviewState> => {
    await call('reviews.start', { id: id() });
    for (const end = Date.now() + 90_000; ;) {
      const d = await detail();
      if (!d.running) return d.review!;
      if (Date.now() > end) throw new Error('timed out waiting for the end of the review');
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const work = async () => (await detail()).fix!.work!;
  const turn = async (): Promise<Session> => kit.ended(svc, (await work()).session);
  const git1 = async <T>(method: string, params: Record<string, unknown> = {}) => {
    const w = await work();
    return call<T>(method, { project: w.dir, session: w.session, ...params });
  };

  before(async () => {
    kit = await desktopAgentKit('k-small-model', [{ id: 'qwen3.5-9b', ctx: 16_384 }]);
    host = await fakeHost('gitlab', { files: { 'README.md': '# Gateway\n' } });
    svc = kit.service({ reviewListTtlMs: 0 });
    await call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['qwen3.5-9b'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...host.access() } });
    host.commit('feat/stats', { [FILE]: STATS }, 'feat: add stats utility module');
    host.open({ iid: 5, title: 'feat: add stats utility module with mean, config, and cache functions', author: 'ozkan', branch: 'feat/stats' });
    kit.script = ({ req, user, step }) => {
      if (user.startsWith('You check the findings')) return say(`\`\`\`json\n${JSON.stringify({ findings: SECOND })}\n\`\`\``);
      const said = reviewerTurn(req, /You review a merge request/, (n) => reviewer(n, user));
      if (said) return said;
      // the weighing: said once in bold with the line, and once more in short – the words it was asked for in neither
      if (user.includes('# Review comments on the merge request')) return say('Yorumları inceledim.\n\n**Comment 1** (satır 11): `eval(data)` kullanımı kritik güvenlik açığıdır. `ast.literal_eval()` kullanılmalı.\n\n**Comment 2** (satır 15): SQL injection yuvası - `name` doğrudan sorguya ekleniyor. Parametreli sorgu kullanılmalı.\n\n**Comment 3** (satır 16): `fetchone()` `None` dönerse `[0]` IndexError verir. `None` kontrolü eklenmeli.\n\nTüm bu yorumlar doğrudan ve doğru tespitler. Hiçbiri reddedilemez.\n\nComment 1: `eval()` güvenli değil, `ast.literal_eval()` kullanılacak.\nComment 2: SQL injection riski var, parametreli sorgu kullanılacak.\nComment 3: `fetchone()` `None` kontrolü eklenecek.');
      if (user.includes('# What I chose')) return [write(FILE, FIXED)][step] ?? say('Comment 1 ve Comment 2\'yi uyguluyorum, Comment 3\'ü atlıyorum.\n\nComment 1: done\nComment 2: done\nComment 3: not done – İstenmedi.');
      return undefined;
    };
  });
  after(async () => {
    await kit?.close();
    await host?.close();
  });

  it('the review: a true finding stays when what is said against it proves nothing, one that goes is told with its reason, and the closing word counts nothing that is not there', async () => {
    reviewer = (step, said) => {
      if (said.startsWith('[Kurultay] The findings were checked once more')) return say(`Değişiklik \`${FILE}\` dosyasını ekliyor. Projenin diğer dosyalarındaki çağrıları kontrol edemedim.`);
      const f = FOUND[step];
      return f ? { content: '', toolCall: { name: 'review_comment', args: { path: FILE, line: f[0], severity: f[1], comment: f[2], ...(f[3] ? { suggestion: f[3] } : {}) } } } : say(COUNTED);
    };
    const st = await review();
    assert.equal(st.error, undefined);
    assert.deepEqual(
      { shown: st.findings.map((f) => f.line), leftOut: st.leftOut?.map((f) => [f.line, f.why]), word: st.summary!.split('\n')[0] },
      { shown: [3, 5, 11, 15, 16, 20], leftOut: [[23, `${FILE}:20 ile aynı sorun`]], word: `Değişiklik \`${FILE}\` dosyasını ekliyor. Projenin diğer dosyalarındaki çağrıları kontrol edemedim.` },
    );
  });

  it('published: a click on each suggestion leaves a file Python can read with every line\'s work in it, and nothing is written of what is not there', async () => {
    // the person sends the three they want done
    for (const f of (await detail()).review!.findings.filter((x) => ![11, 15, 16].includes(x.line))) await call('reviews.edit', { id: id(), finding: f.id, remove: true });
    assert.equal((await call<ReviewState>('reviews.publish', { id: id() })).status, 'published');
    const posts = host.posts();
    assert.deepEqual(posts.map((p) => p.line), [11, 15, 16, undefined]);
    // (as GitLab does it: the block takes the place of its line, and of so many above and below it as it says)
    const lines = STATS.split('\n');
    for (const p of posts.slice(0, 3).reverse()) {
      const block = /^```suggestion:-(\d+)\+(\d+)\n([^]*?)\n```$/m.exec(p.body);
      if (block) lines.splice(p.line! - 1 - Number(block[1]), 1 + Number(block[1]) + Number(block[2]), ...block[3]!.split('\n'));
    }
    assert.equal(lines.join('\n'), STATS.replace('    return eval(data)', '    import ast\n    return ast.literal_eval(data)').replace(/ {4}cur = .*/, FOUND[3]![3]!));
    // the code of the one that would have taken its line away is there to read
    assert.match(posts[2]!.body, /\n```\n {4}conn\.close\(\)\n```\n/);
    assert.doesNotMatch(posts.map((p) => p.body).join('\n'), /7 adet|mean\(\)|Mutlu/);
  });

  it('Fix with AI: what the model says of each comment is on its card in the form it writes it, and nothing is chosen for the person', async () => {
    await call('reviews.fix', { id: id() });
    await turn();
    assert.deepEqual((await work()).rows.map((r) => [r.n, r.agent, r.do]), [
      [1, '`eval()` güvenli değil, `ast.literal_eval()` kullanılacak.', undefined],
      [2, 'SQL injection riski var, parametreli sorgu kullanılacak.', undefined],
      [3, '`fetchone()` `None` kontrolü eklenecek.', undefined],
    ]);
  });

  it('Do it, Do it, and Skip with no reason: the Skip and its empty reason stay the person\'s, the agent\'s word is only its word, and its card says that the line was changed all the same', async () => {
    const [one, two, three] = (await work()).rows;
    for (const [r, doIt] of [[one!, true], [two!, true], [three!, false]] as const) await call('reviews.fixChoose', { id: id(), comment: r.id, do: doIt });
    await call('reviews.fixDo', { id: id() });
    await turn();
    assert.deepEqual((await work()).rows.map((r) => [r.n, r.do, r.why ?? '', r.done, r.anyway]), [[1, true, '', true, undefined], [2, true, '', true, undefined], [3, false, '', undefined, 'line']]);
  });

  it('pushed and answered as the window proposes it: the file as the agent left it, the answers in the language of the reviews, and not a word on the comment that was skipped', async () => {
    const { dir, rows } = await work();
    git(dir, 'config', 'user.name', 't');
    git(dir, 'config', 'user.email', 't@t');
    await git1('git.stage', { paths: [FILE] });
    assert.equal((await git1<Pushed>('git.commit', { message: 'fix: address the review comments of !5' })).ok, true);
    const asked = (await git1<Pushed>('git.push')).answers!.rows;
    const answers = asked.flatMap((r) => (r.done ? [{ id: r.id, done: true }] : r.do === false && r.why ? [{ id: r.id, done: false, why: r.why }] : []));
    const sent = await git1<Pushed>('git.push', { answers });
    assert.deepEqual([sent.ok, sent.closed, sent.error], [true, true, undefined]);
    assert.equal(`${host.git(['show', `refs/heads/feat/stats:${FILE}`], host.bare)}\n`, FIXED);
    const sha = host.git(['rev-parse', '--short=8', 'refs/heads/feat/stats'], host.bare);
    assert.deepEqual([...host.replies(5)], [rows[0]!, rows[1]!].map((r) => [r.id, `Yapıldı (${sha}): \`${FILE}\`.\n\n— Kurultay`]));
  });

  it('the changes reviewed: counted are the lines of the new commit, not the whole file, and a closing word said before and after the findings is taken once', async () => {
    // (the person's clone has what was pushed)
    host.git(['fetch', '-q', 'origin']);
    host.git(['branch', '-f', 'feat/stats', 'origin/feat/stats']);
    host.sync(5);
    const last = `Özet: Bu değişiklik sadece \`${FILE}\` dosyasını değiştiriyor. Önceki incelemede belirtilen güvenlik ve hata yönetimi sorunları düzeltilmiş.`;
    reviewer = () => say(`Değişikliği inceledim.\n\nBu merge request'ta bu dosyaya eklenen yeni sorunlar yok. Değişiklik sadece önceki sorunları düzelten bir commit'ten oluşuyor.\n\n\`\`\`json\n[]\n\`\`\`\n\n${last}`);
    const st = await review();
    assert.deepEqual([st.error, st.files, st.added, st.removed, st.summary], [undefined, 1, 9, 3, last]);
  });
});
