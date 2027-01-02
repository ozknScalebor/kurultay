import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { LlmGateway } from '../../src/agents/gateway.js';
import { jiraModel, seeingModel } from '../../src/agents/jira-run.js';
import { classifyHttp } from '../../src/llm/client.js';
import { IMAGE_TOKENS, LEFT_OUT, NO_EYES, blindReason, chatTokens, imageRefusal, messageTokens, serverWords, sight, unseenText, wireMessages, withoutImages, type PicturesTold } from '../../src/llm/images.js';
import type { ModelCapabilities } from '../../src/llm/models.js';
import { pictureId } from '../../src/llm/picture-search.js';
import { probeAll } from '../../src/probe/probe.js';
import { TEST_NUMBER, TEST_PICTURE } from '../../src/probe/test-picture.js';
import { startMockServer, type MockModel, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { bytesOf } from '../attachment-files.js';
import { caps, config, recordingBus, routerFor } from '../helpers.js';

/**
 * Pictures on their way to a model: it gets them as they are when it sees, a line in their place when it does not. No
 * server's refusal ends the work, and work with a picture goes to a model that sees.
 */
const servers: MockServerHandle[] = [];
const gateways: LlmGateway[] = [];
after(async () => {
  await Promise.all(gateways.map((g) => g.close()));
  await Promise.all(servers.map((s) => s.close()));
});

const A = `data:image/png;base64,${bytesOf('picture.png').toString('base64')}`;
const B = `data:image/jpeg;base64,${bytesOf('photo.jpg').toString('base64')}`;
/** a model that says how many pictures it saw */
const model = (id: string, images?: MockModel['images'], over: Partial<MockModel> = {}): MockModel => ({ id, quality: 'good', tools: true, ctx: 64_000, images, handler: (r) => ({ content: `${id} saw ${r.images.length}` }), ...over });
const best = { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 };

async function setup(models: MockModel[], know: Record<string, Partial<ModelCapabilities>> = {}, raw: Record<string, unknown> = {}) {
  const s = await startMockServer(models);
  servers.push(s);
  const bus = recordingBus();
  const router = routerFor(config({ endpoints: [{ name: 'a', baseUrl: s.url }], ...raw }), models.map((m) => caps(m.id, 'a', { contextWindow: m.ctx, nativeTools: true, ...know[m.id] })), bus);
  router.speedBand = 0;
  const g = new LlmGateway(router, bus, {});
  gateways.push(g);
  await g.start();
  const k = g.issueKey({ purpose: 'session' });
  return {
    s, bus, router, g, k,
    /** one request as an agent sends it: the text answered, and the pictures the server was sent */
    ask: async (messages: unknown[], o: { model?: string; stream?: boolean; key?: string; tools?: boolean } = {}) => {
      const n = s.log.length;
      const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${o.key ?? k}` }, body: JSON.stringify({ model: o.model ?? 'auto', stream: o.stream ?? false, messages, ...(o.tools ? { tools: [{ type: 'function', function: { name: 't', parameters: {} } }] } : {}) }) });
      const text = await res.text();
      return { status: res.status, said: o.stream ? text : ((JSON.parse(text) as { choices?: Array<{ message: { content: string } }> }).choices?.[0].message.content ?? text), sent: s.log.slice(n), headers: res.headers };
    },
  };
}
const user = (text: string, ...urls: string[]): unknown => ({ role: 'user', content: [{ type: 'text', text }, ...urls.map((url) => ({ type: 'image_url', image_url: { url } }))] });
const textOf = (body: Record<string, unknown>): string => JSON.stringify(body.messages);

describe('pictures in a request', () => {
  it('Kurultay\'s own: the text, then the pictures; a message without one stays a text', () => {
    assert.deepEqual(wireMessages([{ role: 'user', content: 'bak', images: [A] }, { role: 'user', content: 'x' }, { role: 'user', content: '', images: [A] }, { role: 'user', content: 'y', images: [] }]), [
      { role: 'user', content: [{ type: 'text', text: 'bak' }, { type: 'image_url', image_url: { url: A } }] }, { role: 'user', content: 'x' }, { role: 'user', content: [{ type: 'image_url', image_url: { url: A } }] }, { role: 'user', content: 'y' },
    ]);
  });

  it('counted as what a picture costs a model, not as the length of its text (a 1 MB screenshot was "350,000 tokens": no model could take it)', () => {
    const big = `data:image/png;base64,${'A'.repeat(1_400_000)}`;
    const n = messageTokens([user('bak', big, big)]);
    assert.ok(n >= 2 * IMAGE_TOKENS && n < 2 * IMAGE_TOKENS + 100, String(n));
    assert.ok(chatTokens([{ role: 'user', content: 'bak', images: [big] }]) < IMAGE_TOKENS + 20);
    assert.ok(messageTokens([{ role: 'user', content: 'x'.repeat(4000) }]) > 500, 'a text is counted as before');
  });

  it('left out: a line stands in the place of each, and only texts left are one text again', () => {
    assert.deepEqual(withoutImages([user('bak', A, B), { role: 'user', content: 'x' }]), [{ role: 'user', content: `bak\n${NO_EYES}\n${NO_EYES}` }, { role: 'user', content: 'x' }]);
    assert.deepEqual(withoutImages([user('bak', A, B)], (url) => url === A, 'yok'), [{ role: 'user', content: [{ type: 'text', text: 'bak' }, { type: 'text', text: 'yok' }, { type: 'image_url', image_url: { url: B } }] }]);
  });

  it('what a server\'s refusal means', () => {
    const say = (message: string, kind: 'bad_request' | 'server' | 'not_found' | 'network' = 'bad_request', status = 400) => imageRefusal({ message, kind, status });
    for (const m of [
      'At most 0 image(s) may be provided in one prompt.', 'this model does not support image input', 'Model is not a multimodal model', 'messages[0].content[1]: unknown variant `image_url`, expected `text`',
      'Multimodal input is disabled', 'image_url is only supported by certain models', 'content must be a string', 'Input should be a valid string: messages.0.content', 'This is a text-only model, images are unsupported',
    ]) assert.deepEqual(say(m), { why: 'blind' }, m);
    assert.deepEqual(say('image input is not supported - hint: provide the mmproj', 'server', 500), { why: 'blind' });
    // (Ollama, a model without the file of its eyes)
    assert.deepEqual(say('this model is missing data required for image input', 'server', 500), { why: 'blind' });
    assert.equal(say('the model runner is missing memory required for a prompt of this length', 'server', 500), undefined);
    assert.deepEqual(say('No endpoints found that support image input', 'not_found', 404), { why: 'blind' });
    // (mlx_lm.server)
    assert.deepEqual(say("Only 'text' content type is supported.", 'not_found', 404), { why: 'blind' });
    assert.deepEqual(say('At most 4 image(s) may be provided in one prompt.'), { why: 'most', most: 4 });
    assert.deepEqual(say('Too many images: the maximum is 8 images'), { why: 'most', most: 8 });
    for (const m of ['cannot identify image file', 'Failed to load image: truncated', 'invalid image: could not be decoded', 'The image data is corrupt']) assert.deepEqual(say(m), { why: 'broken' }, m);
    // one picture, not the model's eyes: its format, its size
    for (const m of ['You uploaded an unsupported image. Please make sure your image has of one the following formats: png, jpeg', 'The image is too large: 9000 x 9000', 'image exceeds 5 MB maximum', 'Unsupported image format: avif', 'Invalid request: unsupported image url', 'The image size is not allowed']) assert.deepEqual(say(m), { why: 'broken' }, m);
    for (const [m, most] of [['Image count 5 exceeds limit 4 per request.', 4], ['input images numbers exceed max input image number 4', 4], ['Too many images in request: 3 > 2', 2], ['Too many images provided. This model supports up to 2 images', 2], ['The number of images (5) exceeds the limit of 4', 4], ['The number of images (5) exceeds the maximum of 4', 4], ['Too many images in request. Max is 10.', 10]] as const) assert.deepEqual(say(m), { why: 'most', most }, m);
    // too many, or too large together: it does not say how many it takes
    for (const m of ['Too many images', 'Request body too large', 'the request payload is too big', 'total message size 5943865 exceeds limit 2097152', 'Request payload size exceeds the limit: 20971520 bytes.', 'Multimodal file size is too large', 'Input images exceed the allowed limit']) assert.deepEqual(say(m), { why: 'many' }, m);
    for (const m of ['<html><h1>413 Request Entity Too Large</h1></html>', 'no']) assert.deepEqual(say(m, 'bad_request', 413), { why: 'many' }, m);
    // … none of them says that the conversation is too long
    for (const [m, kind] of [['The number of images (5) exceeds the maximum of 4', 'bad_request'], ['Image size exceeds the maximum allowed size of 10 MB', 'bad_request'], ['the prompt exceeds the maximum', 'context_length'], ['Prompt exceeds max length', 'context_length'], ['The input (40000 tokens) is longer than the maximum allowed length (32762 tokens).', 'context_length'], ['InternalError.Algo.InvalidParameter: Range of input length should be [1, 129024]', 'context_length'], ['the images and the text exceed what fits: this exceeds the maximum context', 'context_length'], ['12000 image tokens: exceeds the max', 'context_length']] as const) assert.equal(classifyHttp(400, m, 'm@a').kind, kind, m);
    // it does not say what it did not like: without the pictures it shows
    for (const m of ['max_tokens must be positive', 'invalid tool schema', 'Invalid API parameter, please check the documentation.', "messages.content.type 参数非法，取值范围 ['text']"]) assert.deepEqual(say(m), { why: 'unknown' }, m);
    assert.equal(say('CUDA out of memory', 'server', 500), undefined);
    assert.equal(say('image service unavailable', 'server', 503), undefined, 'a server in trouble says nothing about its eyes');
    assert.equal(say('model not found', 'not_found', 404), undefined);
  });

  it('the server\'s own words, out of what stands around them', () => {
    const words = (body: string, status = 500) => serverWords(classifyHttp(status, body, 'qwen (local)@main').message);
    assert.equal(words('{"error":{"code":500,"message":"image input is not supported - hint: you may need to provide the \\"mmproj\\"","type":"server_error"}}'), 'image input is not supported - hint: you may need to provide the "mmproj"');
    assert.equal(words('{"error":"this model is missing data required for image input"}'), 'this model is missing data required for image input');
    assert.equal(words('{"detail":"no\\npictures"}', 400), 'no pictures');
    assert.equal(words('  text only,\n sorry '), 'text only, sorry');
    // a long answer is cut in its middle: what is there of the words
    assert.ok(words(`{"error":{"message":"${'uzun '.repeat(200)}"}}`).startsWith('uzun uzun') && words(`{"error":{"message":"${'uzun '.repeat(200)}"}}`).length <= 300);
  });

  it('… with their escapes read, one that was cut dropped; without the page around them, or the picture given back', () => {
    const http = (body: string): string => serverWords(classifyHttp(400, body, 'm@a').message);
    assert.equal(http('{"error":{"message":"\\u6a21\\u578b\\u4e0d\\u652f\\u6301"}}'), '模型不支持');
    assert.equal(http('{"error":{"message":"The model \\u0027m\\u0027 does not\\tsupport \\"image\\" input'), 'The model \'m\' does not support "image" input');
    assert.equal(serverWords('{"message":"no pictures\\u00'), 'no pictures');
    assert.equal(http('<html><head><style>p { color: red }</style></head><body><h1>Bad Request</h1><p>no pictures</p></body></html>'), 'Bad Request no pictures');
    assert.equal(http(`{"detail":[{"loc":["body"],"msg":"Input should be a valid string","input":"${A}"}]}`), 'Input should be a valid string');
    assert.equal(serverWords(`cannot take ${A.slice(0, 400)} here`), 'cannot take data:image/png… here');
    assert.equal(serverWords('stream error (vision@a): no'), 'no');
  });

  it('why a model is taken for one that sees none, in words', () => {
    assert.equal(blindReason({ why: 'refused', said: 'no mmproj' }), 'its server refused one: “no mmproj”');
    assert.equal(blindReason({ why: 'refused', said: '' }), 'its server refused one');
    assert.equal(blindReason({ why: 'unread', said: 'A cat' }), 'it did not read the number in the test\'s picture – it answered “A cat”');
    assert.equal(blindReason(undefined), '');
  });

  it('the line for a work\'s log: once for a model and a reason, nothing of the agent\'s small requests or when all went', () => {
    const said = new Set<string>();
    const say = (data: Partial<PicturesTold> & { asked?: string }, source = 'qwen@main', type = 'llm.pictures') => unseenText({ type, source, data: { left: [0], of: 1, ...data } }, said);
    assert.equal(say({ asked: 'fast', blind: true }), undefined);
    assert.equal(say({ left: [] }), undefined);
    assert.equal(say({ blind: true }, 'qwen@main', 'llm.request'), undefined);
    assert.equal(say({ blind: true, why: 'its server refused one' }), 'qwen does not see pictures (its server refused one): it is told that they are there, not what is on them');
    assert.equal(say({ blind: true, why: 'its server refused one' }), undefined);
    assert.equal(say({ blind: true }, 'glm@main'), 'glm does not see pictures: it is told that they are there, not what is on them');
    assert.equal(say({ why: 'its server takes 1 in one request', left: [1, 2], of: 3 }), 'qwen did not get 2 of the pictures (its server takes 1 in one request)');
    assert.equal(say({ why: 'its server did not take it: “x”' }), 'qwen did not get one of the pictures (its server did not take it: “x”)');
  });

  it('… and not what the model or its server is called', () => {
    for (const key of ['llama-3.2-11b-vision-instruct@a', 'meta/llama-3.2-11b-vision-instruct@a', 'qwen2.5-vl@vision', 'image-multimodal@images']) {
      const say = (status: number, text: string) => imageRefusal(classifyHttp(status, text, key))?.why;
      assert.equal(say(500, 'CUDA out of memory'), undefined, key);
      assert.equal(say(404, `The model ${key.split('@')[0].split('/').pop()} does not exist`), undefined, key);
      assert.equal(say(400, `max_tokens is not supported by ${key.split('@')[0]}`), 'unknown', key);
      assert.equal(say(400, 'image input is not supported'), 'blind', key);
    }
    for (const t of ['The decoder prompt (length 9000) is longer than the maximum model length of 8192. Make sure that max_model_len is no smaller than the number of text tokens plus multimodal tokens. For image inputs, …', 'Your request exceeded model token limit: 8192']) {
      const e = classifyHttp(400, t, 'm@a');
      assert.deepEqual([e.kind, imageRefusal(e)], ['context_length', undefined]);
    }
  });
});

describe('an agent\'s request with pictures', () => {
  it('reaches a model that sees byte for byte, streamed or not', async () => {
    const { ask } = await setup([model('sees', true)], { sees: { images: true } });
    for (const stream of [false, true]) {
      const r = await ask([user('Bu ne?', A, B)], { stream });
      assert.equal(r.status, 200);
      assert.deepEqual(r.sent.map((x) => x.images), [[A, B]]);
      if (!stream) assert.equal(r.said, 'sees saw 2');
    }
  });

  it('Auto: a model that sees is taken, though another is better or already does this work', async () => {
    const { ask } = await setup([model('best'), model('sees', true)], { best: { roleScores: best, images: false }, sees: { images: true } });
    assert.equal((await ask([user('yalnız yazı')])).said, 'best saw 0');
    assert.equal((await ask([user('yalnız yazı'), user('şimdi resim', A)])).said, 'sees saw 1', 'the model Auto took before the picture came is no choice of the person\'s');
  });

  it('Auto: a picture that comes in the middle of a turn somebody watches (the agent opened one): the turn goes on with a model that sees – not when the person chose the one it is on', async () => {
    for (const [pinned, then] of [[undefined, 'sees saw 1'], ['best@a', 'best saw 0']] as const) {
      const { ask, g } = await setup([model('best'), model('sees', true)], { best: { roleScores: best, images: false }, sees: { images: true } });
      const key = g.issueKey({ purpose: 'session', onStuck: async () => 'retry', ...(pinned ? { pinned } : {}) });
      g.setActive(key, true);
      assert.equal((await ask([user('yalnız yazı')], { key })).said, 'best saw 0');
      assert.equal((await ask([user('yalnız yazı'), user('şimdi resim', A)], { key })).said, then);
      g.setActive(key, false);
    }
  });

  it('Auto: one nobody asked yet is tried before one that is known to see none; it turns out to see none: remembered, and the next one is asked', async () => {
    const { ask, router, bus } = await setup([model('no'), model('refuses', 'mmproj'), model('sees', true)], { no: { roleScores: best, images: false }, refuses: { roleScores: best } });
    const r = await ask([user('bak', A)]);
    assert.equal(r.status, 200);
    assert.equal(r.said, 'sees saw 1');
    assert.deepEqual(r.sent.map((x) => x.model), ['refuses', 'sees']);
    assert.equal(router.get('refuses@a')!.caps.images, false);
    assert.equal(bus.ofType('llm.blind')[0].source, 'refuses@a', 'the app marks it');
    assert.deepEqual((await ask([user('bak', A)])).sent.map((x) => x.model), ['sees'], 'not asked again');
  });

  it('the model the person chose keeps the work: it is told in words that there is a picture', async () => {
    const { g, k, ask } = await setup([model('mine'), model('sees', true)], { mine: { images: false }, sees: { images: true, roleScores: best } });
    g.pin(k, 'mine@a');
    const r = await ask([user('bak', A)]);
    assert.equal(r.said, 'mine saw 0');
    assert.ok(textOf(r.sent[0].body).includes(NO_EYES) && !textOf(r.sent[0].body).includes('base64'));
    assert.equal((await ask([user('bak', A)], { model: 'mine@a' })).said, 'mine saw 0', 'named in the request');
  });

  it('the model that works on it stops answering: the backup that sees gets the picture whole; with only blind ones left the work goes on in words', async () => {
    const down = { handler: () => ({ status: 500, error: 'out of memory' }) };
    const { ask } = await setup([model('first', true, down), model('blind'), model('second', true)], { first: { images: true, roleScores: best }, blind: { images: false, roleScores: { ...best, coder: 0.9 } }, second: { images: true, roleScores: { ...best, coder: 0.5 } } }, { llm: { retries: 0 } });
    const r = await ask([user('bak', A, B)]);
    assert.equal(r.said, 'second saw 2', JSON.stringify(r.sent.map((x) => x.model)));
    assert.equal(r.sent[0].model, 'first');
    assert.ok(!r.sent.some((x) => x.model === 'blind'));
    const { ask: again } = await setup([model('first', true, down), model('blind')], { first: { images: true, roleScores: best }, blind: { images: false } }, { llm: { retries: 0 } });
    const b = await again([user('bak', A)]);
    assert.equal(b.status, 200, b.said);
    assert.equal(b.said, 'blind saw 0');
    assert.ok(textOf(b.sent.at(-1)!.body).includes(NO_EYES));
  });

  it('every kind of refusal: the turn goes on with a line in the picture\'s place – vLLM, llama.cpp, a server that knows only text', async () => {
    for (const images of [0, 'mmproj', 'type'] as const) {
      const { ask, router } = await setup([model('only', images)]);
      const r = await ask([user('bak', A)]);
      assert.equal(r.status, 200, String(images));
      assert.equal(r.said, 'only saw 0');
      assert.equal(r.sent.length, 2, 'refused once, then without it');
      assert.equal(router.get('only@a')!.caps.images, false);
      assert.equal((await ask([user('bak', A)])).sent.length, 1, 'not refused a second time');
    }
  });

  it('a server that takes one picture: the newest is shown, the older ones have a line', async () => {
    const { ask, router } = await setup([model('one', 1)], { one: { images: true } });
    const r = await ask([user('ilk', A), { role: 'assistant', content: 'gördüm' }, user('ikinci', B)]);
    assert.equal(r.said, 'one saw 1');
    assert.deepEqual(r.sent.at(-1)!.images, [B]);
    assert.ok(textOf(r.sent.at(-1)!.body).includes(LEFT_OUT));
    assert.equal(router.get('one@a')!.caps.images, true, 'it sees');
    assert.equal((await ask([user('ilk', A), user('ikinci', B)])).sent.length, 1, 'known from now on');
  });

  it('a picture the server cannot read: this one is left out, for this work only; the ones before it stay', async () => {
    const { ask, g } = await setup([model('sees', true, { handler: (r: MockRequest) => (r.images.includes(B) ? { status: 400, error: 'cannot identify image file' } : { content: `saw ${r.images.length}` }) })], { sees: { images: true } });
    const r = await ask([user('ilk', A), user('ikinci', B)]);
    assert.equal(r.said, 'saw 1');
    assert.deepEqual(r.sent.at(-1)!.images, [A]);
    assert.equal((await ask([user('ilk', A), user('ikinci', B), user('devam')])).sent.length, 1);
    assert.equal((await ask([user('ikinci', B)], { key: g.issueKey({ purpose: 'session' }) })).sent.length, 2, 'another work tries for itself');
  });

  it('… and a second one it cannot read later: that one is left out, not the one it saw all the time', async () => {
    const C = `${A.slice(0, -8)}AAAAAAA=`;
    const { ask } = await setup([model('sees', true, { handler: (r: MockRequest) => (r.images.some((i) => i === B || i === C) ? { status: 400, error: 'cannot identify image file' } : { content: `saw ${r.images.length}` }) })], { sees: { images: true } });
    assert.equal((await ask([user('ilk', A)])).said, 'saw 1');
    assert.equal((await ask([user('ilk', A), user('ikinci', B)])).said, 'saw 1');
    const r = await ask([user('ilk', A), user('ikinci', B), user('üçüncü', C)]);
    assert.deepEqual([r.said, r.sent.map((x) => x.images.length)], ['saw 1', [2, 1]]);
    assert.deepEqual(r.sent.at(-1)!.images, [A]);
  });

  it('a refusal nobody knows the words of: the same request goes on without the picture, and nothing is remembered of the model', async () => {
    for (const error of ['Invalid API parameter, please check the documentation.', "messages.content.type 参数非法，取值范围 ['text']", 'The image size is not allowed', 'You uploaded an unsupported image. It must have one of the following formats: png']) {
      const { ask, router } = await setup([model('m', true, { handler: (r: MockRequest) => (r.images.includes(B) ? { status: 400, error } : { content: `saw ${r.images.length}` }) })]);
      const r = await ask([user('bak', B)]);
      assert.deepEqual([r.status, r.said], [200, 'saw 0'], error);
      assert.ok(textOf(r.sent.at(-1)!.body).includes(LEFT_OUT));
      assert.equal(router.get('m@a')!.caps.images, undefined, error);
      assert.equal((await ask([user('bak', B), user('devam')])).sent.length, 1, 'not tried again in this work');
      assert.equal((await ask([user('bak', B), user('bu da', A)])).said, 'saw 1', 'the next good one is seen');
    }
  });

  it('a server in trouble, its model called "vision": the next model gets the picture, and the first one still sees', async () => {
    let n = 0;
    const { ask, router } = await setup([model('llama-vision', true, { handler: (r: MockRequest) => (n++ ? { content: `saw ${r.images.length}` } : { status: 500, error: 'CUDA out of memory' }) }), model('other', true)], { 'llama-vision': { roleScores: best }, other: { images: true } });
    const r = await ask([user('bak', A)], { model: 'llama-vision@a' });
    assert.equal(r.said, 'other saw 1');
    assert.equal(router.get('llama-vision@a')!.caps.images, undefined);
  });

  it('a refusal about something else is the agent\'s to hear, in its own words, and the pictures stay', async () => {
    let ok = false;
    const { ask } = await setup([model('m', true, { handler: (r: MockRequest) => (ok ? { content: `saw ${r.images.length}` } : { status: 400, error: r.images.length ? 'max_tokens must be positive' : 'no pictures now' }) })], { m: { images: true } });
    const r = await ask([user('bak', A)]);
    assert.equal(r.status, 400);
    assert.match(r.said, /max_tokens must be positive/);
    ok = true;
    assert.equal((await ask([user('bak', A)])).said, 'saw 1');
  });

  it('a model that gets no pictures, or one, is not too small for a message with eight of them', async () => {
    const eight = user(`${'kelime '.repeat(8000)}`, ...Array.from({ length: 8 }, (_, i) => `${A.slice(0, -8)}AAAAAA${i}=`));
    for (const [images, over, said] of [['type', { images: false }, 'm saw 0'], [1, { images: true }, 'm saw 1']] as const) {
      const { ask } = await setup([model('m', images, { ctx: 32_768 })], { m: over });
      // (it says how many it takes)
      if (images === 1) assert.equal((await ask([user('iki', A, B)])).said, 'm saw 1');
      assert.equal((await ask([eight])).said, said);
    }
    const { ask } = await setup([model('m', true, { ctx: 32_768 })], { m: { images: true } });
    assert.equal((await ask([eight])).status, 400, 'one that gets them all is: the agent shortens the conversation');
  });

  it('a server that takes more pictures now (settings saved, models tested): it gets them', async () => {
    const m = model('one', 1);
    const { ask, g, router } = await setup([m], { one: { images: true } });
    assert.equal((await ask([user('iki', A, B)])).said, 'one saw 1');
    m.images = 8;
    assert.equal((await ask([user('iki', A, B)])).said, 'one saw 1');
    g.setRouter(router);
    assert.equal((await ask([user('iki', A, B)])).said, 'one saw 2');
  });

  it('why another model works on it: the best one was never tested for pictures – it is not said to see none', async () => {
    for (const [images, why] of [[undefined, /not tested/], [false, /does not see/]] as const) {
      const { ask, bus } = await setup([model('best', true), model('sees', true)], { best: { roleScores: best, images }, sees: { images: true } });
      assert.equal((await ask([user('bak', A)])).said, 'sees saw 1');
      assert.match(String(bus.ofType('llm.request').at(-1)!.data?.why), why);
    }
  });

  it('a server started anew with what the model needs to see: the next work gives it the pictures again, and it is known to see from then on', async () => {
    const m = model('only', 'mmproj');
    const { ask, router, bus } = await setup([m]);
    assert.equal((await ask([user('bak', A)])).said, 'only saw 0');
    assert.deepEqual(router.get('only@a')!.caps.blind, { why: 'refused', said: 'image input is not supported - hint: if this is unexpected, you may need to provide the mmproj' });
    assert.deepEqual(bus.ofType('llm.blind')[0].data, router.get('only@a')!.caps.blind, 'the app keeps why');
    // still none: one more refusal for the work, and the work goes on
    router.tryPicturesAgain();
    const still = await ask([user('bak', A)]);
    assert.deepEqual([still.status, still.said, still.sent.length], [200, 'only saw 0', 2]);
    assert.equal((await ask([user('bak', A), user('ve bu', B)])).sent.length, 1, 'not again within the work');
    m.images = true;
    assert.equal((await ask([user('bak', A)])).said, 'only saw 0', 'it is asked when a work begins');
    router.tryPicturesAgain();
    assert.equal((await ask([user('yalnız yazı')])).said, 'only saw 0');
    assert.deepEqual([router.get('only@a')!.caps.images, bus.ofType('llm.sees').length], [undefined, 0], 'a request without one says nothing');
    assert.equal((await ask([user('bak', A), user('ve bu', B)])).said, 'only saw 2');
    assert.deepEqual([router.get('only@a')!.caps.images, router.get('only@a')!.caps.blind], [true, undefined]);
    assert.deepEqual(bus.ofType('llm.sees').map((e) => e.source), ['only@a']);
  });

  it('… and it is no reason to leave a better model for it: one that is tried again counts as one that sees none until its server takes a picture', async () => {
    const no = { images: false, blind: { why: 'refused', said: 'x' } } as const;
    assert.deepEqual([{ images: true }, {}, { blind: no.blind }, no].map(sight), [0, 1, 2, 2]);
    // none sees: the best does the work, asked once more for each turn – not the last one nobody has asked yet in this turn
    for (const first of [no, { images: false, blind: { why: 'unread', said: 'a cat' } }] as const) {
      const { ask, router, s } = await setup([model('better', 'mmproj'), model('worse', 'mmproj')], { better: { roleScores: best, ...first }, worse: no });
      for (let turn = 0; turn < 3; turn++) {
        router.tryPicturesAgain();
        const n = s.log.length;
        await ask([user('bak', A)]);
        await ask([user('bak', A), user('devam')]);
        assert.deepEqual(s.log.slice(n).map((l) => `${l.model} ${l.images.length}`), first === no ? ['better 1', 'better 0', 'better 0'] : ['better 0', 'better 0']);
      }
      router.tryPicturesAgain();
      const pick = jiraModel(router, undefined, undefined, true)!;
      assert.equal(pick.model, 'better');
      assert.equal(seeingModel(router, pick, undefined), undefined);
    }
    // one nobody asked yet may see: before one that is tried again
    const { router } = await setup([model('better', 'mmproj'), model('new', true)], { better: { roleScores: best, ...no } });
    router.tryPicturesAgain();
    assert.equal(jiraModel(router, undefined, undefined, true)?.model, 'new');
    assert.equal(seeingModel(router, { key: 'better@a', model: 'better' }, undefined)?.model, 'new', 'what is known of it now, not when the work began');
  });

  it('… nor to shorten a conversation: the pictures count only once its server takes them; the newest there is room for are tried', async () => {
    const m = model('only', 'mmproj', { ctx: 32_768 });
    const { ask, router, bus } = await setup([m], { only: { images: false, blind: { why: 'refused', said: 'x' } } });
    const pics = Array.from({ length: 12 }, (_, i) => `data:image/png;base64,${String(i).padStart(4, 'A')}`);
    const text = 'x '.repeat(28_500);
    router.tryPicturesAgain();
    const r = await ask([user(text, ...pics)]);
    assert.deepEqual([r.status, r.sent.map((l) => l.images.length)], [200, [5, 0]], r.said);
    assert.ok((bus.ofType('llm.request')[0].data as { prompt: number }).prompt < 32_768 - 4096);
    // no room for one: as if it saw none, and nothing is tried
    router.tryPicturesAgain();
    const full = await ask([user('x '.repeat(50_000), ...pics)]);
    assert.deepEqual([full.status, full.sent.map((l) => l.images.length)], [200, [0]]);
    assert.ok(textOf(full.sent[0].body).includes(NO_EYES));
    // its server takes them now: the newest, and why the others did not go
    m.images = true;
    const now = await ask([user(text, ...pics)]);
    assert.deepEqual(now.sent.map((l) => l.images), [pics.slice(-5)]);
    assert.deepEqual(bus.ofType('llm.pictures').at(-1)!.data, { label: undefined, asked: 'auto', left: [5, 6, 7, 8, 9, 10, 11], of: 12, blind: false, why: 'there is no room for it in its window beside the rest', taken: true });
    assert.equal(router.get('only@a')!.caps.images, true);
    // … the next steps of the work: those it was not given before shorten nothing, though it takes them now
    const step = await ask([user(text, ...pics), user('devam')]);
    assert.deepEqual([step.status, step.sent.map((l) => l.images)], [200, [pics.slice(-5)]], step.said.slice(0, 200));
    const longer = await ask([user(text, ...pics), user('x '.repeat(8000))]);
    assert.deepEqual([longer.status, longer.sent.map((l) => l.images)], [200, [pics.slice(-2)]], longer.said.slice(0, 200));
  });

  it('a model that saw the test\'s picture, its server started anew without what it needs: Auto goes on with one that sees; alone it is told in words, and sees again – the same pictures – when the server is as before', async () => {
    const m = model('better', 'mmproj');
    const two = await setup([m, model('sees', true)], { better: { roleScores: best, images: true }, sees: { images: true } });
    const r = await two.ask([user('bak', A)]);
    assert.deepEqual([r.said, r.sent.map((l) => l.model)], ['sees saw 1', ['better', 'sees']]);
    assert.deepEqual(two.bus.ofType('llm.blind').map((e) => e.source), ['better@a']);

    const { ask, router, g, k } = await setup([m], { better: { images: true } });
    // (all of them, before it is believed)
    assert.deepEqual((await ask([user('bak', A), user('ve bu', B)])).sent.map((l) => l.images.length), [2, 1, 0]);
    assert.equal(router.get('better@a')!.caps.images, false);
    m.images = true;
    router.tryPicturesAgain();
    g.picturesAgain(k);
    assert.equal((await ask([user('bak', A), user('ve bu', B)])).said, 'better saw 2');
    assert.equal(router.get('better@a')!.caps.images, true);
    // the settings say that it sees: a refusal is this picture's
    const told = await setup([model('m', 'mmproj')], { m: { images: true } }, { models: { 'm@a': { images: true } } });
    assert.equal((await told.ask([user('bak', A)])).said, 'm saw 0');
    assert.deepEqual([told.router.get('m@a')!.caps.images, told.bus.ofType('llm.blind').length], [true, 0]);
  });

  it('the pictures a server did not take are given to it again when the next work begins, or its models are known anew; still refused, they are left out first, not the new one', async () => {
    let cannot = [A];
    const m = model('m', true, { handler: (r) => (r.images.some((x) => cannot.includes(x)) ? { status: 400, error: 'cannot identify image file' } : { content: `saw ${r.images.length}` }) });
    const { ask, g, k, router } = await setup([m], { m: { images: true } });
    assert.equal((await ask([user('bak', A)])).said, 'saw 0');
    assert.equal((await ask([user('bak', A), user('devam')])).sent.length, 1, 'not within the work');
    g.picturesAgain(k);
    const next = await ask([user('bak', A), user('ve bu', B)]);
    assert.deepEqual(next.sent.map((l) => l.images), [[A, B], [B]]);
    assert.equal(next.said, 'saw 1');
    cannot = [];
    assert.equal((await ask([user('bak', A), user('ve bu', B)])).said, 'saw 1');
    g.setRouter(router);
    assert.equal((await ask([user('bak', A), user('ve bu', B)])).said, 'saw 2');
    cannot = [B];
    assert.deepEqual((await ask([user('bak', A), user('ve bu', B)])).sent.map((l) => l.images), [[A, B], [A]], 'one it took is a new one again');
  });

  it('refused with the words the test\'s picture was refused with, though they say nothing of pictures: at once', async () => {
    const says = (error: string): MockModel => model('m', true, { handler: (r) => (r.images.length ? { status: 400, error } : { content: 'saw 0' }) });
    const blind = { images: false, blind: { why: 'refused', said: 'Invalid API parameter' } } as const;
    for (const [error, sent] of [['Invalid API parameter', [2, 0]], ['temperature is out of range', [2, 1, 1, 0]]] as const) {
      const { ask, router } = await setup([says(error)], { m: blind });
      router.tryPicturesAgain();
      const r = await ask([user('bak', A), user('ve bu', B)]);
      assert.deepEqual([r.said, r.sent.map((l) => l.images.length)], ['saw 0', sent], error);
      assert.deepEqual(router.get('m@a')!.caps.blind, blind.blind);
    }
  });

  /** a run whose pictures have names: what each of its requests was sent with, one word for each time it was asked */
  const talk = async (server: (images: string[]) => MockReply | undefined, know: Partial<ModelCapabilities> = { images: true }, ctx = 64_000) => {
    const names = new Map<string, string>();
    const url = (name: string): string => {
      const u = `data:image/png;base64,${Buffer.from(name).toString('base64')}`;
      names.set(u, name);
      return u;
    };
    const m = model('m', true, { ctx, handler: (r) => server(r.images.map((x) => names.get(x)!)) ?? { content: `saw ${r.images.length}` } });
    const { ask, g, k, router, bus, s } = await setup([m], { m: know }, { llm: { cooldownMs: 0 } });
    const step = async (pictures: string): Promise<string> => (await ask([user('bak', ...[...pictures].map(url))])).sent.map((l) => l.images.map((x) => names.get(x)!).join('') || '-').join(' ');
    return {
      router, step, bus,
      /** the ones of these that it was told last not to have */
      left: (pictures: string): string => [...pictures].filter((_x, i) => (bus.ofType('llm.pictures').at(-1)!.data as unknown as PicturesTold).left.includes(pictures.length - 1 - i)).join(''),
      /** the first request of the next work */
      work: (pictures: string): Promise<string> => { router.tryPicturesAgain(); g.picturesAgain(k); return step(pictures); },
      saved: () => g.setRouter(router),
      /** one of Kurultay's own requests, not an agent's: each is a new work */
      own: async (pictures: string): Promise<string> => {
        const n = s.log.length;
        await router.chat({ messages: [{ role: 'user', content: 'bak', images: [...pictures].map(url) }], maxTokens: 50 }, { recoveryWaitMs: 0, retryBaseMs: 1 }).catch((e: Error) => assert.match(e.message, /schema|HTTP 500/));
        return s.log.slice(n).map((l) => l.images.map((x) => names.get(x)!).join('') || '-').join(' ');
      },
    };
  };
  const CANNOT: MockReply = { status: 400, error: 'cannot identify image file' };
  const NONE: MockReply = { status: 500, error: 'image input is not supported' };

  it('one picture that its server cannot read: it is looked for, and only that one is left out – from the same request on, whatever else is in the conversation', async () => {
    const t = await talk((l) => (l.includes('x') || l.includes('y') ? CANNOT : undefined));
    assert.equal(await t.step('a'), 'a');
    assert.equal(await t.step('axb'), 'axb ab', 'opened with another one, in one step');
    assert.equal(await t.step('axb'), 'ab');
    assert.equal(await t.work('axbc'), 'axbc abc', 'once more with each work: it may have been a bad moment, or its server is another one now');
    assert.equal(await t.step('axbc'), 'abc');
    assert.equal(await t.work('axbcy'), 'axbcy abcy abc', 'the one that was found before is left out first');
    assert.equal(await t.step('axbcyd'), 'abcd');
    t.saved();
    assert.equal(await t.step('axbcyde'), 'axbcyde axbcde abcde', 'its server may be another one now: they are given again, and left out before the new one');
    assert.equal(await t.step('axbcyde'), 'abcde');
  });

  it('many it cannot read: a request is refused a few times, then they all go; the next ones find the good one', async () => {
    const t = await talk((l) => (l.some((x) => x !== 'a') ? CANNOT : undefined));
    const asked: string[] = [];
    for (let i = 0; i < 10; i++) asked.push(await t.step('pqrastu'));
    assert.match(asked[0], / -$/);
    assert.ok(asked.every((x) => x.split(' ').length <= 9), asked.join(' | '));
    assert.equal(asked.at(-1), 'a');
  });

  it('a server that takes only one in a request and refuses it: it is not asked about each picture of the conversation', async () => {
    const all = 'abcdefghijklmnopqrst';
    for (const [before, error] of [[true, 'Invalid API parameter'], [false, 'Invalid API parameter'], [true, 'cannot identify image file'], [false, 'cannot identify image file']] as const) {
      let eyes: boolean = before;
      const t = await talk((l) => (l.length > 1 ? { status: 400, error: 'At most 1 image(s) may be provided in one prompt.' } : l.length && !eyes ? { status: 400, error } : undefined));
      if (before) for (let i = 1; i <= all.length; i++) await t.step(all.slice(0, i));
      eyes = false;
      const asked = [await t.step(all), await t.step(all), await t.work(all)];
      if (before && /Invalid/.test(error)) assert.deepEqual(asked, ['t -', '-', `${all} t s -`]);
      else assert.ok(asked.every((x) => x.split(' ').length <= 10 && x.endsWith('-')), asked.join(' | '));
      eyes = true;
      assert.equal((await t.work(all)).split(' ').at(-1)!.length, 1, 'it takes one again');
    }
  });

  it('a server that takes only a few in a request, and many it cannot read are the newest: the good ones before them are given, after a few requests', async () => {
    const t = await talk((l) => (l.length > 3 ? { status: 400, error: 'At most 3 image(s) may be provided in one prompt.' } : l.some((x) => x > 'm') ? CANNOT : undefined), {});
    const asked: string[] = [];
    for (let i = 0; i < 10; i++) asked.push(await t.step('abcdpqrstuvw'));
    assert.ok(asked.every((x) => x.split(' ').length <= 9), asked.join(' | '));
    assert.equal(asked.at(-1), 'bcd', asked.join(' | '));
  });

  it('very many new ones, too many to find it in one request: the next one goes on with the others', async () => {
    const many = Array.from({ length: 100 }, (_x, i) => String.fromCharCode(0x100 + i)).join('');
    const t = await talk((l) => (l.includes(many.at(-1)!) ? CANNOT : undefined), undefined, 400_000);
    assert.equal((await t.step(many)).split(' ').at(-1), '-');
    assert.ok((await t.step(many)).length >= 95);
    for (let i = 0; i < 3; i++) await t.work(many);
    assert.equal(await t.step(many), many.slice(0, -1));
  });

  it('a good one refused in a bad moment, beside some its server cannot read: with each work one of them is tried', async () => {
    for (const error of ['cannot identify image file', 'Invalid API parameter']) {
      let bad = false;
      const t = await talk((l) => (!l.length ? undefined : bad || l.some((x) => x > 'm') ? { status: 400, error } : undefined));
      assert.equal(await t.step('a'), 'a');
      bad = true;
      assert.match(await t.step('ab'), /^ab( a)? -$/);
      bad = false;
      await t.step('axbyz');
      const asked: string[] = [];
      for (let i = 0; i < 8; i++) asked.push(await t.work('axbyz'));
      assert.ok(asked.every((x) => x.split(' ').length <= 8), asked.join(' | '));
      assert.equal(asked.at(-1)!.split(' ').at(-1), 'ab', asked.join(' | '));
      // (each time another one)
      assert.deepEqual([...new Set(asked.slice(-3).map((x) => x.split(' ')[1]))].sort(), ['abx', 'aby', 'abz'].map((x) => (x === 'abx' ? 'axb' : x)).sort());
    }
  });

  it('refused for what is not the picture – all are too much at once, a bad moment, a server that takes none for a while: the ones left out come back with the next work, though it took others', async () => {
    const much = await talk((l) => (l.length > 3 ? { status: 413, error: 'Request Entity Too Large' } : undefined));
    assert.equal(await much.step('abc'), 'abc');
    assert.equal(await much.step('abcd'), 'abcd cd', 'the newest ones');
    assert.equal(await much.work('cd'), 'cd', 'its conversation was shortened');
    // (the older ones once with each message: it may take them now)
    assert.deepEqual([await much.work('abcde'), await much.step('abcde'), await much.step('abcdef'), await much.own('abcdef')], ['abcde bcde cde', 'cde', 'cdef ef', 'abcdef def']);
    // one that is too large by itself is one it cannot read
    for (const how of ['work', 'own'] as const) {
      const large = await talk((l) => (l.includes('x') ? { status: 413, error: 'Request Entity Too Large' } : undefined));
      assert.deepEqual([await large[how]('abcx'), await large[how]('abcxd')], ['abcx cx x abc', 'abcxd abcd'], how);
    }
    const none = await talk((l) => (l.length ? { status: 413, error: 'Request Entity Too Large' } : undefined));
    const asked = await none.step('abcdefghijklmnop');
    assert.ok(asked.split(' ').length <= 12 && asked.endsWith(' -'), asked);
    let odd: MockReply | undefined;
    const once = await talk((l) => { const x = l.length ? odd : undefined; odd = undefined; return x; });
    assert.equal(await once.step('ab'), 'ab');
    for (const error of ['failed to process image', 'upstream error, try again']) {
      odd = { status: 400, error };
      assert.match(await once.step('ab'), /^ab (a|-)$/);
      assert.equal(await once.work('ab'), 'ab', error);
    }
    let eyes = true;
    const t = await talk((l) => (l.length && !eyes ? { status: 400, error: 'Invalid API parameter' } : undefined));
    assert.equal(await t.step('ab'), 'ab');
    eyes = false;
    assert.equal(await t.step('b'), 'b -', 'its conversation was shortened, or it is a sub-agent\'s');
    eyes = true;
    assert.equal(await t.work('b'), 'b');
  });

  it('two requests of a run at once look for the same picture: neither takes a good one for it', async () => {
    let [first, refuse, taken] = [true, (): void => undefined, (): void => undefined];
    const [ax, a] = [new Promise<void>((r) => (refuse = r)), new Promise<void>((r) => (taken = r))];
    let alone = 0;
    const t = await talk((l) => {
      const s = l.join('');
      if (s === 'cxa' && first) {
        first = false;
        return { ...CANNOT, after: ax };
      }
      // (the other one has left out both x and c: this one is refused only now, and goes without them too)
      if (s === 'a' && ++alone === 1) { refuse(); return { content: 'saw 1', after: a }; }
      if (s === 'a') taken();
      return l.includes('x') ? CANNOT : undefined;
    });
    const one = t.step('cxa');
    while (first) await new Promise((r) => setTimeout(r, 5));
    await Promise.all([one, t.step('cxa')]);
    assert.equal(alone, 2);
    assert.equal(await t.step('cxa'), 'ca');
  });

  it('… or one of them finds out that the model sees none while the other one looks: that one takes no picture for one its server took', async () => {
    let [eyes, go] = [false, (): void => undefined];
    const late = new Promise<void>((r) => { go = r; });
    let n = 0;
    const t = await talk((l) => (!l.length ? undefined : eyes ? (l.includes('x') ? CANNOT : undefined) : n++ ? NONE : { status: 400, error: 'Invalid API parameter', after: late }));
    const first = t.step('x');
    while (!n) await new Promise((r) => setTimeout(r, 5));
    assert.match(await t.step('x'), /x -$/);
    go();
    await first;
    eyes = true;
    assert.equal(await t.work('xa'), 'xa a');
  });

  it('its server is busy, or finds the conversation too long, after a picture was left out: the retry has the good ones', async () => {
    for (const fail of [{ status: 400, error: 'This model\'s maximum context length is 8192 tokens' }, { status: 429, error: 'slow down' }, { status: 503, error: 'busy' }]) {
      let fails = 1;
      const t = await talk((l) => (l.includes('x') ? CANNOT : l.length && fails-- > 0 ? fail : undefined));
      assert.equal(await t.step('x'), 'x -');
      assert.equal(await t.work('xa'), 'xa a', fail.error);
      assert.equal(await t.step('xa'), 'a', `${fail.error}: sent once more`);
    }
  });

  it('the agent\'s own screen, where nobody says that a message was sent: the request that ends with one gives its server the pictures again', async () => {
    const m = model('m', 'mmproj');
    const { ask, g } = await setup([m], { m: { images: true } });
    const step = async (messages: unknown[], ownScreen = true, k = key) => (await ask(messages, { key: k, tools: ownScreen })).sent.map((l) => l.images.length);
    const key = g.issueKey({ purpose: 'session', label: 'tui', ownScreen: true });
    assert.deepEqual(await step([user('bak', A)]), [1, 0]);
    m.images = true;
    const used = [{ role: 'assistant', content: 'bakıyorum' }, { role: 'tool', tool_call_id: 'x', content: 'ok' }];
    assert.deepEqual(await step([user('bak', A), ...used]), [0], 'the next request of the same turn');
    assert.deepEqual(await step([user('bak', A)], false), [0], 'a title');
    assert.deepEqual(await step([user('bak', A), ...used, user('tekrar bak')]), [1]);
    m.images = 'mmproj';
    assert.deepEqual(await step([user('bak', B)]), [1, 0]);
    m.images = true;
    assert.deepEqual(await step([user('yeni', A)]), [1], 'a conversation of its own, with as many pictures');
    // (another run is told by its messages)
    m.images = 'mmproj';
    const other = g.issueKey({ purpose: 'session' });
    assert.deepEqual(await step([user('bak', A)], true, other), [1, 0]);
    m.images = true;
    assert.deepEqual(await step([user('bak', A), user('ya bu', B)], true, other), [0]);
  });

  it('… also where the agent puts something of its own in front of the person\'s words, and not where it has only that to say', async () => {
    const own = '<system-reminder>\nThe tools of a server are here now.\n</system-reminder>\n\n';
    for (const claude of [false, true]) for (const person of [`${own}tekrar bak`, [own, own, 'tekrar bak']]) {
      const m = model('m', 'mmproj');
      const { g, s } = await setup([m], { m: { images: true } });
      const key = g.issueKey({ purpose: 'session', label: 'tui', ownScreen: true });
      const step = async (...said: Array<string | string[]>): Promise<number[]> => {
        const from = s.log.length;
        const shown = claude ? { type: 'image', source: { type: 'base64', media_type: 'image/png', data: A.split(',')[1] } } : { type: 'image_url', image_url: { url: A } };
        const messages = [{ role: 'user', content: [{ type: 'text', text: 'bak' }, shown] }, ...said.flatMap((t) => [{ role: 'assistant', content: 'bakıyorum' }, { role: 'user', content: typeof t === 'string' ? t : t.map((text) => ({ type: 'text', text })) }])];
        const tools = claude ? [{ name: 'Read', description: 'x', input_schema: { type: 'object', properties: {} } }] : [{ type: 'function', function: { name: 'read_file', description: 'x', parameters: { type: 'object', properties: {} } } }];
        await (await fetch(`http://127.0.0.1:${g.port}/v1/${claude ? 'messages' : 'chat/completions'}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, ...(claude ? { 'x-claude-code-session-id': 's' } : {}) }, body: JSON.stringify({ model: 'auto', stream: true, max_tokens: 1000, messages, tools }) })).text();
        return s.log.slice(from).map((l) => l.images?.length ?? 0);
      };
      assert.deepEqual(await step(), [1, 0], String(claude));
      m.images = true;
      assert.deepEqual(await step(own), [0], 'only its own');
      assert.deepEqual(await step(`${own}This session is being continued from a previous conversation: …`), [0], 'nor this');
      assert.deepEqual(await step([own, own]), [0], 'each in a part of its own');
      assert.deepEqual(await step(person), [1], `${claude ? 'Claude Code' : 'Qwen Code'}: the person wrote ${JSON.stringify(person)}`);
    }
  });

  it('its server took a few in one request, and is started anew: it is asked for more with the next message, as far as there is room; it takes fewer than before: known at once', async () => {
    let most = 1;
    const m = model('m', true, { ctx: 32_768, handler: (r) => (r.images.length > most ? { status: 400, error: `At most ${most} image(s) may be provided in one prompt.` } : { content: `saw ${r.images.length}` }) });
    const { ask, g, k, bus } = await setup([m], { m: { images: true } });
    const all = Array.from({ length: 20 }, (_x, i) => user(`${i}`, `data:image/png;base64,${Buffer.from(`p${i}`).toString('base64')}`));
    const step = async (n: number) => (await ask(all.slice(0, n), { tools: true })).sent.map((l) => l.images.length);
    const why = () => (bus.ofType('llm.pictures').at(-1)!.data as unknown as PicturesTold).why;
    assert.deepEqual([await step(3), await step(4)], [[3, 1], [1]]);
    assert.equal(why(), 'its server takes 1 in one request');
    g.picturesAgain(k);
    assert.deepEqual([await step(4), await step(4)], [[4, 1], [1]]);
    g.picturesAgain(k);
    // (twenty are more than its window: the conversation is not too long for that)
    const some = await step(20);
    assert.ok(some.length === 2 && some[0] > 5 && some[0] < 20 && some[1] === 1, some.join());
    most = 3;
    g.picturesAgain(k);
    assert.deepEqual([await step(5), await step(5)], [[5, 3], [3]]);
    most = 8;
    g.picturesAgain(k);
    assert.deepEqual([await step(5), why()], [[5], undefined]);
    assert.deepEqual(await step(6), [6], 'no limit is known any more');
    most = 2;
    assert.deepEqual([await step(6), await step(6)], [[6, 2], [2]]);
    // the two it takes for sure have no room: the agent shortens the conversation, it is not given one of them
    const other = g.issueKey({ purpose: 'session' });
    assert.deepEqual((await ask(all.slice(0, 5), { tools: true, key: other })).sent.map((l) => l.images.length), [5, 2]);
    const long = 'word '.repeat((32_768 - 4096 - 1.5 * IMAGE_TOKENS) / messageTokens([user('word '.repeat(1000))] as never) * 1000);
    for (const again of [false, true]) {
      if (again) g.picturesAgain(other);
      const r = await ask([user(long), ...all.slice(0, 5)], { tools: true, key: other });
      assert.deepEqual([r.status, r.sent.length], [400, 0], r.said.slice(0, 200));
      assert.match(r.said, /Shorten the conversation/);
    }
  });

  it('… settings saved, a model tested: it is asked for more once, and the others shorten nothing; what one session finds out is not told to another', async () => {
    let most = 2;
    const m = model('m', true, { ctx: 32_768, handler: (r) => (r.images.length > most ? { status: 400, error: `At most ${most} image(s) may be provided in one prompt.` } : { content: `saw ${r.images.length}` }) });
    const { ask, g, router } = await setup([m], { m: { images: true } });
    const all = Array.from({ length: 20 }, (_x, i) => user(`${i}`, `data:image/png;base64,${Buffer.from(`p${i}`).toString('base64')}`));
    const [one, two] = [g.issueKey({ purpose: 'session' }), g.issueKey({ purpose: 'session' })];
    const step = async (key: string, n: number) => { const r = await ask(all.slice(0, n), { tools: true, key }); return [r.status, ...r.sent.map((l) => l.images.length)]; };
    for (let n = 1; n <= 20; n++) await step(one, n);
    assert.deepEqual(await step(one, 20), [200, 2]);
    g.setRouter(router);
    const saved = await step(one, 20);
    assert.ok(saved.length === 3 && saved[0] === 200 && saved[1] > 5 && saved[2] === 2, saved.join());
    assert.deepEqual(await step(one, 20), [200, 2]);
    // the other one: its server takes more by now
    most = 6;
    assert.deepEqual([await step(two, 6), await step(one, 20)], [[200, 6], [200, 2]]);
    g.picturesAgain(two);
    assert.deepEqual(await step(one, 20), [200, 2], 'a message of the other one');
    // it saw none for a while, and its test says that it sees now: those it was not given meanwhile shorten nothing
    const three = g.issueKey({ purpose: 'session' });
    router.get('m@a')!.caps.images = false;
    assert.deepEqual(await step(three, 20), [200, 0]);
    most = 99;
    router.get('m@a')!.caps.images = true;
    g.setRouter(router);
    const now = await step(three, 20);
    assert.ok(now.length === 2 && now[0] === 200 && now[1] > 5, now.join());
  });

  it('a server that takes only a few in a request, behind one that takes no large requests: the newest are given with each message', async () => {
    const t = await talk((l) => (l.length > 6 ? { status: 413, error: 'Request Entity Too Large' } : l.length > 3 ? { status: 400, error: 'At most 3 image(s) may be provided in one prompt.' } : undefined));
    const all = 'abcdefghijkl';
    for (let i = 1; i <= all.length; i++) {
      const asked = (await t.work(all.slice(0, i))).split(' ');
      assert.equal(asked.at(-1), all.slice(Math.max(0, i - 3), i), asked.join(' '));
      assert.ok(asked.length <= 3, asked.join(' '));
      assert.equal(await t.step(all.slice(0, i)), asked.at(-1));
    }
  });

  it('too large together, and it does not say how many: the newest go, an agent\'s request or a question; one that is too large by itself takes no other with it, also in the next message', async () => {
    for (const how of ['work', 'own'] as const) {
      let most = 2;
      const t = await talk((l) => (l.length > most || l.includes('x') ? { status: 413, error: 'Request Entity Too Large' } : undefined));
      assert.deepEqual([await t[how]('abc'), await t[how]('abcd')], ['abc bc', 'abcd bcd cd'], how);
      assert.deepEqual(t.bus.ofType('llm.pictures').filter((e) => !e.data?.taken).every((e) => e.data?.looking), true);
      most = 9;
      assert.equal(await t[how]('abcdx'), 'abcdx bcdx cdx dx x abcd', how);
      assert.equal(await t[how]('abcdxe'), 'abcdxe abcde', how);
      // (known to be too large, it is left out before the new one is looked at)
      const u = await talk((l) => (l.includes('x') ? { status: 413, error: 'Request Entity Too Large' } : l.includes('y') ? CANNOT : undefined));
      assert.deepEqual([await u[how]('x'), await u[how]('xy')], ['x -', 'xy y -'], how);
    }
  });

  it('refused without a word: it is said that its server did not take it', async () => {
    const t = await talk((l) => (l.length > 3 ? { status: 413, error: '' } : l.includes('x') ? { status: 400, error: '' } : undefined));
    const why = () => (t.bus.ofType('llm.pictures').at(-1)!.data as unknown as PicturesTold).why;
    assert.deepEqual([await t.step('abcd'), why(), await t.own('abcd'), why()], ['abcd cd', 'its server did not take it', 'abcd cd', 'its server did not take them']);
    assert.deepEqual([await t.step('cx'), why()], ['cx c', 'its server did not take it']);
  });

  it('the answer is as long as the pictures that go leave room for, not those that are only tried', async () => {
    const m = model('m', true, { ctx: 32_768, handler: (r) => (r.images.length > 2 ? { status: 400, error: 'At most 2 image(s) may be provided in one prompt.' } : { content: 'ok' }) });
    const { g, k, s, router } = await setup([m], { m: { images: true } });
    const pictures = Array.from({ length: 12 }, (_x, i) => `data:image/png;base64,${Buffer.from(`p${i}`).toString('base64')}`);
    let run = k;
    const step = async (names: string[]) => {
      const n = s.log.length;
      const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${run}` }, body: JSON.stringify({ model: 'auto', messages: [user('bak', ...pictures)], tools: [{ type: 'function', function: { name: 'x' } }], ...Object.fromEntries(names.map((x) => [x, 8000])) }) });
      assert.equal(res.status, 200, (await res.text()).slice(0, 200));
      return s.log.slice(n).map((l) => [l.images.length, ...names.map((x) => (l.body[x] as number) === 8000)]);
    };
    for (const name of ['max_tokens', 'max_completion_tokens']) {
      run = g.issueKey({ purpose: 'session' });
      assert.deepEqual([await step([name]), await step([name])], [[[12, false], [2, true]], [[2, true]]], name);
      g.picturesAgain(run);
      assert.deepEqual([await step([name]), await step([name])], [[[11, true], [2, true]], [[2, true]]], `${name}: more of them are only tried`);
    }
    // … and its server is waited for as long as all of them may take it, where it may get them
    const [asked, limits] = [[] as number[], router.timeoutsFor.bind(router)];
    router.timeoutsFor = (h, tokens) => { asked.push(tokens); return limits(h, tokens); };
    await step([]);
    router.get('m@a')!.caps.images = false;
    await step([]);
    assert.ok(asked[0] > 12 * IMAGE_TOKENS && asked[1] < IMAGE_TOKENS, asked.join());
  });

  it('pictures that cost the model more than thought: those that are only tried do not make the conversation too long', async () => {
    // (a picture costs it 7000 tokens: four of them fit)
    let [limit, eyes, most] = [2, true, 4];
    const m = model('m', true, { ctx: 32_768, handler: (r) => {
      if (r.images.length && !eyes) return { status: 500, error: 'image input is not supported' };
      if (r.images.length > limit) return { status: 400, error: `At most ${limit} image(s) may be provided in one prompt.` };
      return r.images.length > most ? { status: 400, error: 'This model\'s maximum context length is 32768 tokens' } : { content: `saw ${r.images.length}` };
    } });
    const all = Array.from({ length: 12 }, (_x, i) => user(`${i}`, `data:image/png;base64,${Buffer.from(`p${i}`).toString('base64')}`));
    const run = async (know: Partial<ModelCapabilities>) => {
      const { ask, g, k, router, bus } = await setup([m], { m: know }, { llm: { cooldownMs: 0 } });
      return { router, message: () => g.picturesAgain(k), why: () => (bus.ofType('llm.pictures').at(-1)!.data as unknown as PicturesTold).why, step: async (n = 12) => { const r = await ask(all.slice(0, n), { tools: true }); return `${r.status}: ${r.sent.map((l) => l.images.length).join(' ')}`; } };
    };
    const NO_ROOM = 'there is no room for it in its window beside the rest';
    // more than its server took in one request
    const a = await run({ images: true });
    assert.deepEqual([await a.step(), await a.step()], ['200: 12 2', '200: 2']);
    limit = 99;
    a.message();
    assert.deepEqual([await a.step(), a.why(), await a.step(3)], ['200: 12 7 4', NO_ROOM, '200: 3']);
    // its server refused them all before
    eyes = false;
    const b = await run({ images: true });
    assert.deepEqual([await b.step(), await b.step()], ['200: 12 6 3 2 1 0', '200: 0']);
    eyes = true;
    b.message();
    assert.deepEqual([await b.step(), b.why(), await b.step(4)], ['200: 12 6 3', NO_ROOM, '200: 3']);
    // … not one of them fits: not with each request of the turn
    most = 0;
    const none = await run({ images: false, blind: { why: 'refused', said: 'x' } });
    none.message();
    assert.deepEqual([await none.step(), none.why(), await none.step()], ['200: 12 6 3 1 0', 'its server refused one: “x”', '200: 0']);
    limit = 1;
    assert.equal(await a.step(), '400: 4 1');
    limit = 99;
    a.message();
    assert.deepEqual([await a.step(), await a.step()], ['400: 12 6 3 2 1', '400: 12 6 3 2 1'], 'the one its server takes is no try: the conversation is too long – that says nothing of the others');
  });

  it('pictures its server cannot read take no room: a conversation is not too long for them, nor its answer shorter', async () => {
    const m = model('m', true, { ctx: 32_768, handler: (r) => (r.images.length ? CANNOT : { content: 'ok' }) });
    const { ask, g, k } = await setup([m], { m: { images: true } });
    const [text, all] = [user('word '.repeat(12_000)), Array.from({ length: 9 }, (_x, i) => user(`${i}`, `data:image/png;base64,${Buffer.from(`p${i}`).toString('base64')}`))];
    for (let i = 1; i <= all.length; i++) await ask(all.slice(0, i), { tools: true });
    for (let i = 0; i < 2; i++) {
      const r = await ask([text, ...all, user('devam')], { tools: true });
      assert.deepEqual([r.status, r.sent.at(-1)?.images.length], [200, 0], r.said.slice(0, 200));
      if (i) assert.ok(r.sent.length > 1 && r.sent[0].images.length < 9, `tried again, as far as there is room: ${r.sent.map((l) => l.images.length).join()}`);
      g.picturesAgain(k);
    }
    // … nor those that were all in one message, and of which none was taken: none is known to be the one
    const t = await setup([m], { m: { images: true } });
    assert.deepEqual((await t.ask(all, { tools: true })).sent.at(-1)!.images, []);
    for (let i = 0; i < 2; i++) assert.equal((await t.ask([text, ...all, user('devam')], { tools: true })).status, 200);
    // … nor those a model that sees none was not given, though its server did not answer then
    let busy = true;
    const u = await setup([model('m', true, { ctx: 32_768, handler: () => (busy ? { status: 503, error: 'busy' } : { content: 'ok' }) })], { m: { images: false, blind: { why: 'unread', said: '3' } } }, { llm: { cooldownMs: 0 } });
    assert.equal((await u.ask(all, { tools: true })).status, 503);
    busy = false;
    u.router.get('m@a')!.caps.images = true;
    assert.equal((await u.ask([text, ...all, user('devam')], { tools: true })).status, 200);
    // … a question of Kurultay's own
    const images = Array.from({ length: 9 }, (_x, i) => `data:image/png;base64,${Buffer.from(`q${i}`).toString('base64')}`);
    await t.router.chat({ messages: [{ role: 'user', content: 'bak', images }], maxTokens: 50 });
    assert.deepEqual([t.s.log.at(-1)!.images.length, t.router.pictures.get('m@a')!.sure(images.map(pictureId))], [0, 0]);
  });

  it('a request refused for something else: the pictures it had are not what it did not like', async () => {
    let wrong = true;
    const t = await talk(() => (wrong ? { status: 400, error: 'tools.3.parameters: the schema is wrong' } : undefined));
    assert.equal(await t.step('ab'), 'ab b a -');
    wrong = false;
    assert.equal(await t.step('ab'), 'ab');
    wrong = true;
    assert.equal(await t.step('ab'), 'ab a -', 'it took them before');
    wrong = false;
    assert.equal(await t.step('ab'), 'ab');
  });

  it('its server is started anew with what it needs, and one picture of the conversation cannot be read: the others reach it all the same', async () => {
    let eyes = true;
    const server = (l: string[]): MockReply | undefined => (!l.length ? undefined : !eyes ? NONE : l.includes('x') ? CANNOT : undefined);
    const t = await talk(server);
    assert.deepEqual([await t.step('x'), await t.work('xa'), await t.work('xa'), await t.work('xa')], ['x -', 'xa a', 'xa a', 'xa a']);
    eyes = false;
    assert.equal(await t.work('xab'), 'xab ab a -', 'b is none it cannot read');
    assert.equal(t.router.get('m@a')!.caps.images, false);
    eyes = true;
    assert.equal(await t.work('xab'), 'xab ab');
    assert.equal(t.router.get('m@a')!.caps.images, true);
    // … refused what it took before: it sees none any more
    eyes = true;
    assert.equal(await t.step('ab'), 'ab');
    eyes = false;
    assert.equal(await t.step('ab'), 'ab -');
    assert.equal(t.router.get('m@a')!.caps.images, false);
    eyes = true;
    // … both given while it saw none: they were never sent
    const u = await talk(server, { images: false, blind: { why: 'refused', said: 'image input is not supported' } });
    assert.equal(await u.step('xa'), '-');
    assert.equal(await u.work('xa'), 'xa a');
    assert.equal(u.router.get('m@a')!.caps.images, true);
  });

  it('Kurultay\'s own requests look for it the same way: only those it cannot read are left out, however many there are', async () => {
    let [eyes, wrong] = [true, false];
    const t = await talk((l) => (wrong ? { status: 400, error: 'tools.3.parameters: the schema is wrong' } : !l.length ? undefined : !eyes ? NONE : l.some((x) => x > 'm') ? CANNOT : undefined));
    // (it is looked for until the server takes the rest: a question is asked once, and the next one brings it further)
    assert.deepEqual([await t.own('axbyc'), await t.own('axbyc')], ['axbyc byc yc c', 'axbyc axbc xbc bc']);
    assert.deepEqual([await t.own('axbycd'), await t.own('axbycd')], ['axbycd abycd abcd', 'axbycd axbcd abcd'], 'each time one of them once more');
    wrong = true;
    assert.equal(await t.own('ef'), 'ef f e -');
    wrong = false;
    assert.equal(await t.own('efx'), 'efx ef', 'refused for something else: these two were not what it did not like');
    eyes = false;
    assert.deepEqual([await t.own('ghi'), await t.own('ghi')], ['ghi hi i -', '-']);
    eyes = true;
    t.router.tryPicturesAgain();
    assert.equal(await t.own('ghix'), 'ghix ghi', '… nor were these');
    eyes = false;
    assert.equal(await t.own('xgj'), 'xgj gj g -');
    eyes = true;
    t.router.tryPicturesAgain();
    assert.equal(await t.own('xgj'), 'xgj gj', 'j was not what it did not like');
  });

  it('… two questions at once: the second one is not given what the first one was just refused, and is told why', async () => {
    let second: Promise<string> | undefined;
    const t = await talk((l) => {
      if (l.includes('x')) return CANNOT;
      second ??= t.own('ax');
      return { content: 'saw a', delayMs: 30 };
    });
    t.router.slotsFor('a').setLimit(1);
    assert.equal(await t.own('ax'), 'ax x a');
    await second;
    const why = 'its server did not take it: “cannot identify image file”';
    assert.deepEqual(t.bus.ofType('llm.pictures').map((e) => e.data), [1, 2].map(() => ({ taken: true, left: [0], of: 2, blind: false, why })));
    assert.equal(await second, 'a');
  });

  it('refused with a number that is not less than it was given: it is one of them', async () => {
    for (const how of ['step', 'own'] as const) {
      const t = await talk((l) => (l.length > 3 || l.includes('x') ? { status: 400, error: 'At most 3 image(s) may be provided in one prompt.' } : undefined));
      assert.deepEqual([await t[how]('axb'), await t[how]('abcde')], ['axb xb b', 'abcde cde'], how);
    }
  });

  it('a server that takes none and does not say so: with each work another one is tried by itself; it takes them again: all are given', async () => {
    let eyes = false;
    const t = await talk((l) => (!l.length ? undefined : !eyes ? { status: 400, error: 'Invalid API parameter' } : l.includes('x') ? CANNOT : undefined), {});
    assert.equal(await t.step('ax'), 'ax x a -');
    assert.equal(await t.step('ax'), '-');
    assert.equal(await t.work('ax'), 'ax x -');
    assert.equal(await t.work('ax'), 'ax a -', 'the other one');
    eyes = true;
    assert.equal(await t.work('ax'), 'ax x -');
    assert.equal(await t.work('ax'), 'ax a');
    assert.equal(await t.step('axb'), 'ab');
    eyes = false;
    assert.equal(await t.step('axb'), 'ab a -', 'it took both before');
    eyes = true;
    assert.equal(await t.work('axb'), 'axb b', 'the newest first');
    assert.equal(await t.step('axb'), 'axb xb ab', 'the first it takes: the others may have been good');
    assert.equal(await t.step('axb'), 'ab');
    assert.equal(await t.step('axbx'), 'ab');
    const u = await talk((l) => (!l.length ? undefined : !eyes ? { status: 400, error: 'Invalid API parameter' } : l.includes('x') ? CANNOT : undefined));
    assert.deepEqual([await u.step('ab'), await u.step('abx')], ['ab', 'abx ab']);
    eyes = false;
    assert.equal(await u.step('abx'), 'ab a -');
    eyes = true;
    assert.equal((await u.work('abx')).split(' ')[0], 'abx');
    for (let i = 0; i < 2; i++) await u.work('abx');
    assert.equal((await u.work('abx')).split(' ').at(-1), 'ab');
  });

  it('in any order of new pictures, works, saved settings, busy moments and a server that is started with and without its eyes: every request is answered, what is told is what was sent, and once all is well each good picture is there', async () => {
    // (the same numbers each time)
    let n = 7;
    const random = (): number => (n = (n * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
    const pick = <T>(l: readonly T[]): T => l[Math.floor(random() * l.length)];
    for (let round = 0; round < 40; round++) {
      const [cannot, none] = [pick(['cannot identify image file', 'Failed to load image or audio file', 'Invalid API parameter']), pick([[500, 'image input is not supported'], [400, 'This model does not support images']] as const)];
      let eyes = random() < 0.7;
      let busy = false;
      const most = pick([99, 99, 99, 3]);
      const t = await talk((l) => (l.length && !eyes ? { status: none[0], error: none[1] } : l.length > most ? { status: 400, error: `At most ${most} images may be provided` } : l.some((x) => x < 'a') ? { status: 400, error: cannot } : busy ? { status: 503, error: 'busy' } : undefined), pick([{}, { images: true }]));
      let [all, made] = ['', 0];
      const did: string[] = [`${cannot} / ${none[1]} / ${eyes}`];
      for (let i = 0; i < 12; i++) {
        if (random() < 0.1) did.push(`eyes ${eyes = !eyes}`);
        if (random() < 0.1) { t.saved(); did.push('saved'); }
        // (the agent shortens its conversation, or it is a sub-agent's)
        if (random() < 0.1) all = all.slice(Math.floor(random() * all.length));
        for (let k = random() < 0.5 ? 0 : 1 + Math.floor(random() * 3); k > 0; k--) all += String.fromCharCode((random() < 0.3 ? 65 : 97) + (made++ % 26));
        busy = random() < 0.1;
        did.push(await (random() < 0.35 ? t.work(all) : t.step(all)));
        assert.ok(did.at(-1)!.split(' ').length <= 11, did.join('\n'));
        if (all && !busy) assert.equal([...all].filter((x) => !did.at(-1)!.split(' ').at(-1)!.includes(x)).join(''), t.left(all), did.join('\n'));
        if (!busy && eyes) assert.ok(!/[A-Z]/.test(did.at(-1)!.split(' ').at(-1)!), did.join('\n'));
        if (!busy && !eyes) assert.equal(did.at(-1)!.split(' ').at(-1), '-', did.join('\n'));
      }
      [eyes, busy] = [true, false];
      did.push('well', await t.work(all));
      for (let i = 0; i < 15; i++) did.push(await t.step(all));
      const good = all.replace(/[A-Z]/g, '').slice(-most);
      assert.ok(did.at(-1) === (good || '-'), did.join('\n'));
    }
  });

  it('a server that refuses in a stream that began well: the request goes on without the picture, the reason is told, and it is remembered; an error about something else is no such refusal', async () => {
    const refusing = (error: unknown): MockModel => model('m', true, { handler: (r) => (r.images.length ? { raw: `event: error\ndata: ${JSON.stringify({ error })}\n\n`, contentType: 'text/event-stream' } : { content: 'saw 0' }) });
    for (const error of [{ message: 'Model does not support images.' }, 'Model does not support images.']) {
      for (const known of [{ images: false, blind: { why: 'refused', said: 'x' } }, {}] as Array<Partial<ModelCapabilities>>) {
        const { ask, router, bus } = await setup([refusing(error)], { m: known });
        router.tryPicturesAgain();
        const r = await ask([user('bak', A)], { stream: true });
        assert.deepEqual([r.sent.map((l) => l.images), /saw/.test(r.said), /error/.test(r.said)], [[[A], []], true, false]);
        assert.deepEqual([router.get('m@a')!.caps.images, router.get('m@a')!.caps.blind], [false, { why: 'refused', said: 'Model does not support images.' }]);
        assert.deepEqual(bus.ofType('llm.pictures').at(-1)!.data, { label: undefined, asked: 'auto', left: [0], of: 1, blind: true, why: 'its server refused one: “Model does not support images.”', taken: true });
        assert.deepEqual((await ask([user('bak', A), user('devam')], { stream: true })).sent.map((l) => l.images), [[]]);
      }
    }
    // … that it is too long with those that are only tried: with fewer of them
    const long = await setup([model('m', true, { handler: (r) => (r.images.length > 1 ? { raw: `data: ${JSON.stringify({ error: { message: 'maximum context length is 64000 tokens' } })}\n\n`, contentType: 'text/event-stream' } : { content: `saw ${r.images.length}` }) })], { m: { images: false, blind: { why: 'refused', said: 'x' } } });
    long.g.picturesAgain(long.k);
    assert.deepEqual((await long.ask([user('bak', A, B)], { stream: true })).sent.map((l) => l.images), [[A, B], [B]]);
    assert.deepEqual(long.bus.ofType('llm.pictures').map((e) => [e.data?.left, e.data?.looking]), [[[1], true], [[1], undefined]]);
    // … that it is about something else: it is the same without the picture, which goes again with the next request
    let busy = true;
    const { ask, router, bus } = await setup([model('m', true, { handler: (q) => (busy || q.images.includes(B) ? { raw: `data: ${JSON.stringify({ error: { message: 'the server is overloaded' } })}\n\n`, contentType: 'text/event-stream' } : { content: 'saw it' }) })], { m: { images: true } });
    const r = await ask([user('bak', A)], { stream: true });
    assert.deepEqual([r.status, /overloaded/.test(r.said), r.sent.map((l) => l.images), router.get('m@a')!.caps.images, bus.ofType('llm.blind').length], [503, true, [[A], [A], []], true, 0]);
    busy = false;
    assert.deepEqual((await ask([user('bak', A)], { stream: true })).sent.map((l) => l.images), [[A]]);
    // … and also where its errors are known to be about a picture
    assert.deepEqual((await ask([user('bak', A, B)], { stream: true })).sent.map((l) => l.images), [[A, B], [A, B], [A]]);
    busy = true;
    assert.deepEqual((await ask([user('bak', A)], { stream: true })).sent.map((l) => l.images), [[A], []]);
    busy = false;
    assert.deepEqual((await ask([user('bak', A)], { stream: true })).sent.map((l) => l.images), [[A]]);
  });

  it('a server that fails at a picture it cannot read, without a word about it: the turn goes on without it, once the same request failed twice; from then on its failures are refusals – not when it fails without pictures, too', async () => {
    const FAILS: MockReply = { status: 500, error: 'Internal Server Error' };
    let [down, once] = [false, false];
    const start = (): ReturnType<typeof talk> => talk((l) => {
      const fails = down || once || l.some((x) => x > 'm');
      once = false;
      return fails ? FAILS : undefined;
    });
    for (const how of ['work', 'own'] as const) {
      const t = await start();
      once = true;
      assert.equal(await t[how]('a'), 'a a', 'a moment\'s trouble: it has the picture');
      assert.equal(await t[how]('ax'), 'ax ax a', 'the ones it took before stay');
      const told = t.bus.ofType('llm.pictures').at(-1)!.data!;
      assert.deepEqual([told.left, told.why], [[0], 'its server did not take it: “Internal Server Error”']);
      if (how === 'work') assert.deepEqual([t.bus.ofType('llm.pictures').at(-2)!.data!.looking, await t.step('ax')], [true, 'a'], 'it was that one');
      assert.equal(t.router.get('m@a')!.health.failures, 0);
      assert.deepEqual([await t[how]('axb'), await t[how]('axbyc'), await t[how]('axbyc')], ['axb ab', 'axbyc abyc abc', 'axbyc axbc abc'], how);
    }
    const t = await start();
    // (none of them was taken before: the next request looks for the one)
    assert.deepEqual([await t.work('axby'), await t.step('axby'), await t.step('axby'), await t.work('axby')], ['axby axby -', 'axby by y axb xb b', 'ab', 'axby aby ab']);
    const v = await start();
    const healed = async (l: string): Promise<string> => {
      [down, v.router.get('m@a')!.health.circuitOpenUntil] = [false, 0];
      return v.step(l);
    };
    assert.equal(await v.work('ab'), 'ab');
    down = true;
    assert.deepEqual([await v.step('abc'), await v.step('abc')], ['abc abc ab -', 'abc abc ab -']);
    assert.equal(await healed('abc'), 'abc', 'it fails without them too: nothing is remembered');
    assert.equal(await v.work('abcx'), 'abcx abcx abc');
    down = true;
    assert.deepEqual([await v.work('abcx'), await v.step('abcx')], ['abcx abc ab a -', 'abcx abcx abc -']);
    assert.equal(await healed('abcx'), 'abcx abcx abc');
    // … a question, whose request is sent again after a while: with all of them
    const own = await start();
    assert.equal(await own.own('ab'), 'ab');
    down = true;
    assert.equal(await own.own('ab'), 'ab ab - ab ab');
    down = false;
  });

  it('… while another model can take the request over, that one gets it with all its pictures; the last one goes on without', async () => {
    const fails = (id: string, over: Partial<MockModel> = {}): MockModel => model(id, true, { ...over, handler: (r) => (r.images.includes(B) ? { status: 500, error: 'Internal Server Error' } : { content: `${id} saw ${r.images.length}` }) });
    const sent = (l: Array<Pick<MockRequest, 'model' | 'images'>>): string => l.map((r) => `${r.model}${r.images.length}`).join(' ');
    const know = { m: { images: true, roleScores: best }, n: { images: true } };
    for (const [other, asked] of [[model('n', true), 'm2 n2'], [fails('n'), 'm2 n2 n2 n0']] as Array<[MockModel, string]>) {
      const agent = await (await setup([fails('m'), other], know)).ask([user('bak', A, B)]);
      assert.deepEqual([agent.status, sent(agent.sent)], [200, asked]);
      const { router, s } = await setup([fails('m'), other], know);
      await router.chat({ messages: [{ role: 'user', content: 'bak', images: [A, B] }], maxTokens: 50 }, { attemptsPerModel: 1 });
      assert.equal(sent(s.log), asked, 'a question');
    }
    // (one whose window is no larger than the one that found it too long does not take it over)
    const long = await setup([fails('m'), model('l', true, { ctx: 60_000, handler: () => ({ status: 400, error: 'maximum context length is 60000 tokens' }) }), model('n', true, { ctx: 50_000 })], { ...know, l: { images: true, roleScores: best }, m: { images: true } });
    assert.equal(sent((await long.ask([user('bak', A, B)])).sent), 'l2 m2 m2 m0');
  });


  it('a type of picture its server does not take, the only one there is: its model still sees, and gets the next one', async () => {
    const I = 'data:image/x-icon;base64,AAAA';
    const m = model('better', true, { handler: (r) => (r.images.includes(I) ? { status: 400, error: 'Unsupported MIME type: image/x-icon' } : { content: `better saw ${r.images.length}` }) });
    const { ask, g, k, router } = await setup([m, model('weak', true)], { better: { images: true, roleScores: best }, weak: { images: true } });
    assert.equal((await ask([user('bak', I)])).said, 'better saw 0');
    router.tryPicturesAgain();
    g.picturesAgain(k);
    assert.deepEqual([router.get('better@a')!.caps.images, (await ask([user('bak', A)])).said], [true, 'better saw 1']);
  });

  it('an answer with nothing in it does not say that its server takes pictures now', async () => {
    const m = model('m', true, { handler: () => ({ content: '' }) });
    const { ask, router, bus } = await setup([m], { m: { images: false, blind: { why: 'refused', said: 'x' } } });
    router.tryPicturesAgain();
    await ask([user('bak', A)], { stream: true });
    assert.deepEqual([router.get('m@a')!.caps.images, bus.ofType('llm.sees').length, bus.ofType('llm.pictures').length], [undefined, 0, 0]);
    await router.chat({ messages: [{ role: 'user', content: 'bak', images: [A] }], maxTokens: 50 }).catch(() => undefined);
    assert.deepEqual([router.get('m@a')!.caps.images, bus.ofType('llm.sees').length], [undefined, 0]);
  });

  it('… not a model that answered without seeing, nor one the person\'s settings say it of', async () => {
    const { ask, router } = await setup([model('unread', true), model('told', true)], { unread: { images: false, blind: { why: 'unread', said: 'a cat' } }, told: { images: false, blind: { why: 'refused', said: 'x' } } }, { models: { 'told@a': { images: false } } });
    router.tryPicturesAgain();
    for (const id of ['unread', 'told']) assert.deepEqual((await ask([user('bak', A)], { model: `${id}@a` })).sent.map((x) => x.images.length), [0], id);
  });

  it('what became of the pictures is told: the ones left out and why when the request goes, that all went when the server took it', async () => {
    // (each is told once more, as taken)
    const told = (bus: ReturnType<typeof recordingBus>) => {
      const all = bus.ofType('llm.pictures').map((e) => e.data as unknown as PicturesTold & { label?: string; asked: string });
      const { taken, ...last } = all.at(-1)!;
      assert.equal(taken, true);
      const before = all.filter((x) => !x.taken).map(({ looking: _, ...x }) => x);
      if (last.left.length) assert.deepEqual(before.at(-1), last);
      return last.left.length ? before : [...before, last];
    };
    // a model that sees none
    const blind = await setup([model('m')], { m: { images: false, blind: { why: 'unread', said: 'a cat' } } });
    await blind.ask([user('bak', A), user('ve bu', B)], { key: blind.g.issueKey({ purpose: 'session', label: 's1' }) });
    assert.deepEqual(told(blind.bus), [{ label: 's1', asked: 'auto', left: [0, 1], of: 2, blind: true, why: 'it did not read the number in the test\'s picture – it answered “a cat”' }]);
    await blind.ask([user('yalnız yazı')]);
    assert.equal(blind.bus.ofType('llm.pictures').length, 2, 'nothing of a request without one');
    // one that takes the newest only
    const one = await setup([model('m', 1)], { m: { images: true } });
    await one.ask([user('bak', A), user('ve bu', B)]);
    assert.deepEqual(told(one.bus).map((x) => [x.left, x.of, x.blind, x.why]), [[[1], 2, false, 'its server takes 1 in one request']]);
    assert.ok([blind, one].every((x) => x.bus.ofType('llm.pictures').every((e) => !e.data?.looking)), 'nothing is looked for');
    // one it cannot read, then all of them
    const bad = await setup([model('m', true, { handler: (r: MockRequest) => (r.images.includes(B) ? { status: 400, error: 'cannot identify image file' } : { content: `saw ${r.images.length}` }) })], { m: { images: true } });
    await bad.ask([user('bak', A), user('ve bu', B)]);
    assert.deepEqual(told(bad.bus).map((x) => [x.left, x.of, x.blind, x.why]), [[[1], 2, false, 'its server did not take it: “cannot identify image file”'], [[0], 2, false, 'its server did not take it: “cannot identify image file”']]);
    await bad.ask([user('bak', A)]);
    assert.deepEqual(told(bad.bus).at(-1), { label: undefined, asked: 'auto', left: [], of: 1 });
    // (while the one it cannot read is looked for others are left out, too: the log says how many it was in the end)
    const t = await talk((l) => (l.includes('x') ? CANNOT : undefined));
    assert.equal(await t.step('bcdefghx'), 'bcdefghx fghx hx x bcdefgh');
    const said = new Set<string>();
    assert.deepEqual(t.bus.ofType('llm.pictures').flatMap((e) => unseenText({ type: 'llm.pictures', ...e }, said) ?? []), ['m did not get one of the pictures (its server did not take it: “cannot identify image file”)']);
  });

  it('… and before the answer: the person knows while a slow model still reads', async () => {
    let go = (): void => undefined;
    const answer = new Promise<void>((r) => (go = r));
    const { ask, bus } = await setup([model('m', undefined, { handler: () => ({ content: 'ok', after: answer }) })], { m: { images: false } });
    const r = ask([user('bak', A)]);
    while (!bus.ofType('llm.pictures').length) await new Promise((done) => setTimeout(done, 5));
    go();
    assert.equal((await r).said, 'ok');
  });

  it('a large picture fits in a small window (its base64 is no text)', async () => {
    const { ask } = await setup([model('small', true, { ctx: 32_768 })], { small: { images: true } });
    const big = `data:image/png;base64,${'A'.repeat(1_000_000)}`;
    const r = await ask([user('bak', big)]);
    assert.equal(r.said, 'small saw 1');
  });
});

describe('Kurultay\'s own requests with pictures (Ask)', () => {
  it('a model that sees; the chosen one is asked all the same and told in words; a refusal is no failure', async () => {
    const { router, s } = await setup([model('best', 'mmproj'), model('sees', true)], { best: { roleScores: best }, sees: {} });
    const req = { messages: [{ role: 'user' as const, content: 'bak', images: [A] }], maxTokens: 50 };
    const r = await router.chat(req);
    assert.equal(r.content, 'sees saw 1');
    assert.equal(router.get('best@a')!.caps.images, false);
    s.log.length = 0;
    const own = await router.chat(req, { prefer: ['best@a'] });
    assert.equal(own.content, 'best saw 0');
    assert.ok(textOf(s.log[0].body).includes(NO_EYES));
  });

  it('a server that takes one picture: the newest is shown; one it cannot read is left out', async () => {
    const ask = (...pictures: string[][]) => ({ messages: pictures.map((images, i) => ({ role: 'user' as const, content: `soru ${i}`, images })), maxTokens: 50 });
    for (const images of [undefined, true]) {
      const { router, s, bus } = await setup([model('one', 1)], { one: { images } });
      assert.equal((await router.chat(ask([A], [B]))).content, 'one saw 1');
      assert.match((bus.ofType('llm.pictures').at(-1)!.data as unknown as PicturesTold).why!, /^its server takes 1 in one request$/);
      assert.deepEqual(s.log.map((l) => l.images), [[A, B], [B]]);
      assert.ok(textOf(s.log[1].body).includes(LEFT_OUT));
    }
    const { router, s } = await setup([model('m', true, { handler: (r: MockRequest) => (r.images.includes(B) ? { status: 400, error: 'Invalid API parameter' } : { content: `saw ${r.images.length}` }) })]);
    assert.equal((await router.chat(ask([A], [B]))).content, 'saw 1');
    assert.equal((await router.chat(ask([B, A]))).content, 'saw 1', 'the other way round, too');
    assert.deepEqual(s.log.map((l) => l.images), [[A, B], [B], [A], [B, A], [A]]);
  });

  it('the one that takes no pictures answers when the others cannot; an error of the request itself is said as it came', async () => {
    for (const [status, error] of [[401, 'invalid api key'], [404, 'not loaded'], [400, 'bad parameter']] as const) {
      const { router } = await setup([model('first', 'mmproj'), model('second', true, { handler: () => ({ status, error }) })], { first: { roleScores: best } });
      assert.equal((await router.chat({ messages: [{ role: 'user', content: 'bak', images: [A] }], maxTokens: 50 })).content, 'first saw 0', error);
    }
    const { router } = await setup([model('m', true, { handler: (r: MockRequest) => ({ status: 400, error: r.images.length ? 'max_tokens must be positive' : 'without' }) })]);
    await assert.rejects(router.chat({ messages: [{ role: 'user', content: 'bak', images: [A] }], maxTokens: 50 }), /max_tokens must be positive/);
  });

  it('no model sees: the answer comes all the same; its server takes them later: asked again, they go', async () => {
    const m = model('only', 'type');
    const { router, bus } = await setup([m]);
    const ask = async () => (await router.chat({ messages: [{ role: 'user', content: 'bak', images: [A, B] }], maxTokens: 50 })).content;
    const told = () => bus.ofType('llm.pictures').at(-1)!.data as unknown as PicturesTold;
    assert.equal(await ask(), 'only saw 0');
    assert.deepEqual(told(), { taken: true, left: [0, 1], of: 2, blind: true, why: 'its server refused one: “messages[1].content[1]: unknown variant `image_url`, expected `text`”' });
    m.images = true;
    assert.equal(await ask(), 'only saw 0');
    router.tryPicturesAgain();
    assert.equal(await ask(), 'only saw 2');
    assert.deepEqual([told(), router.get('only@a')!.caps.images], [{ taken: true, left: [], of: 2 }, true]);
  });

  it('none sees and each is tried again: the first one answers, no other is asked for that; one that saw the test\'s picture and refuses them all counts as one that sees none', async () => {
    const no = { images: false, blind: { why: 'refused', said: 'x' } } as const;
    const { router, s } = await setup([model('better', 'mmproj'), model('worse', 'mmproj')], { better: { roleScores: best, ...no }, worse: no });
    router.tryPicturesAgain();
    const ask = async (on: typeof router) => (await on.chat({ messages: [{ role: 'user', content: 'bak', images: [A, B] }], maxTokens: 50 })).content;
    assert.equal(await ask(router), 'better saw 0');
    assert.deepEqual(s.log.map((l) => `${l.model} ${l.images.length}`), ['better 2', 'better 0']);

    const two = await setup([model('better', 'mmproj'), model('sees', true)], { better: { roleScores: best, images: true }, sees: { images: true } });
    assert.equal(await ask(two.router), 'sees saw 2');
    assert.deepEqual(two.s.log.map((l) => `${l.model} ${l.images.length}`), ['better 2', 'better 1', 'sees 2']);
    assert.equal(two.router.get('better@a')!.caps.images, false);
  });

  it('the pictures stand after the text of a message: which one is missing is said, or the model takes another one for it', async () => {
    const { router, s } = await setup([model('m', true, { handler: (r: MockRequest) => (r.images.includes(A) ? { status: 400, error: 'cannot identify image file' } : { content: `saw ${r.images.length}` }) })], { m: { images: true } });
    const C = `data:image/png;base64,${Buffer.from('c').toString('base64')}`;
    const ask = async (...images: string[]) => { await router.chat({ messages: [{ role: 'user', content: 'bak', images }], maxTokens: 50 }); return textOf(s.log.at(-1)!.body); };
    assert.ok((await ask(B, A, C)).includes('[Picture 1 of'), 'still looked for');
    const one = await ask(B, A, C);
    assert.ok(one.includes('[Picture 2 of this message is not shown') && !/Picture [13] of/.test(one), one.replace(/base64,[^"]*/g, '…').slice(0, 400));
    assert.ok((await ask(A)).includes(LEFT_OUT));
    // … none is taken for another one where it sees none of them
    router.get('m@a')!.caps.images = false;
    const none = await ask(B, C);
    assert.ok(none.includes(NO_EYES) && !none.includes('Picture 1'));
  });

  it('a small window: those that are only tried go as far as there is room beside the answer; they cost it more than thought: fewer of them', async () => {
    let fit = 99;
    const m = model('m', true, { ctx: 16_384, handler: (r) => (r.images.length > fit ? { status: 400, error: 'This model\'s maximum context length is 16384 tokens' } : { content: `saw ${r.images.length}` }) });
    const { router, s, bus } = await setup([m], { m: { images: false, blind: { why: 'refused', said: 'x' } } });
    const pictures = Array.from({ length: 8 }, (_x, i) => `data:image/png;base64,${Buffer.from(`p${i}`).toString('base64')}`);
    const ask = async (maxTokens = 50) => {
      const n = s.log.length;
      await router.chat({ messages: [{ role: 'user', content: 'bak', images: pictures }], maxTokens });
      return s.log.slice(n).map((l) => l.images.length);
    };
    const told = () => bus.ofType('llm.pictures').at(-1)!.data as unknown as PicturesTold;
    router.tryPicturesAgain();
    assert.deepEqual(await ask(), [6]);
    assert.deepEqual([told().left, told().why], [[6, 7], 'there is no room for them in its window beside the rest']);
    assert.deepEqual([await ask(), await ask(8000)], [[6], [5]]);
    fit = 2;
    assert.deepEqual([await ask(), told().why], [[6, 3, 1], 'there is no room for them in its window beside the rest']);
    // too long without them, too: that is said
    fit = -1;
    await assert.rejects(ask(), /maximum context length/);
    // no room for any of them: its server has not said that it takes them now
    fit = 99;
    router.get('m@a')!.caps = { ...router.get('m@a')!.caps, images: undefined, blind: { why: 'refused', said: 'x' } };
    const n = s.log.length;
    await router.chat({ messages: [{ role: 'user', content: 'word '.repeat(11_500), images: pictures }], maxTokens: 50 });
    assert.deepEqual([s.log.slice(n).map((l) => l.images.length), router.get('m@a')!.caps.images], [[0], undefined]);
  });

  it('the ones a server did not take are told with its words, the newest first', async () => {
    const { router, bus } = await setup([model('m', true, { handler: (r: MockRequest) => (r.images.includes(B) ? { status: 400, error: 'cannot identify image file' } : { content: `saw ${r.images.length}` }) })], { m: { images: true } });
    await router.chat({ messages: [{ role: 'user', content: 'bak', images: [A, B] }], maxTokens: 50 });
    assert.deepEqual(bus.ofType('llm.pictures').at(-1)!.data, { taken: true, left: [0], of: 2, blind: false, why: 'its server did not take it: “cannot identify image file”' });
  });
});

describe('the test of a model: does it see pictures', () => {
  const probe = async (m: MockModel) => {
    const s = await startMockServer([m]);
    servers.push(s);
    const file = await probeAll(config({ endpoints: [{ name: 'a', baseUrl: s.url }] }), undefined, { quick: true, twoSteps: true, minimal: true, retryDelayMs: 1, rateLimitDelayMs: 1 });
    return { c: file.models[0], s };
  };
  const plain = (id: string, over: Partial<MockModel> = {}): MockModel => ({ id, quality: 'good', tools: true, ctx: 32_768, ...over });

  it('it is shown a number: read – it sees; refused, or another answer (the picture dropped without a word) – it does not', async () => {
    const yes = await probe(plain('sees', { images: true }));
    assert.equal(yes.c.images, true);
    assert.equal(yes.s.log.filter((l) => l.images.includes(TEST_PICTURE)).length, 1, 'one request');
    assert.ok(!textOf(yes.s.log.at(-1)!.body).includes(TEST_NUMBER), 'the number is only in the picture');
    for (const images of [0, 'mmproj', 'type', undefined] as const) {
      const { c } = await probe(plain('blind', { images }));
      assert.equal(c.images, false, String(images));
      assert.ok(c.reachable && c.nativeTools, 'the rest of the test stands');
      // … and it is known why
      assert.equal(c.blind?.why, images === undefined ? 'unread' : 'refused');
      if (images === 'mmproj') assert.match(c.blind!.said, /^image input is not supported - hint: /);
      if (images === undefined) assert.ok(c.blind!.said.length > 0 && c.blind!.said.length <= 120);
    }
    assert.equal(yes.c.blind, undefined);
  });

  it('the number only in its thinking: it sees; an answer that ends without it, or with no word at all: it does not (with every request that has one it would be so)', async () => {
    for (const [content, images, said] of [[`<think>I see ${TEST_NUMBER}.</think>`, true], [`<think>I see 4,827 here</think>The picture shows a number.`, true], ['', false, ''], ['<think>There is no picture.</think>', false, 'There is no picture.'], ['<think>hm</think>A cat', false, 'A cat']] as const) {
      const { c } = await probe(plain('m', { images: true, handler: (r) => (r.images.length ? { content } : undefined) }));
      assert.deepEqual([c.images, c.blind], [images, images ? undefined : { why: 'unread', said }], content);
    }
    // … a body that is no answer; and a refusal in a stream that began well
    for (const [raw, contentType, blind] of [
      ['{"code":1210,"msg":"no"}', 'application/json', { why: 'unread', said: '' }],
      ['data: {"error":{"message":"Model does not support images."}}\n\n', 'text/event-stream', { why: 'refused', said: 'Model does not support images.' }],
    ] as const) {
      const { c } = await probe(plain('m', { images: true, handler: (r) => (r.images.length ? { raw, contentType } : undefined) }));
      assert.deepEqual([c.images, c.blind, c.reachable], [false, blind, true], raw);
    }
  });

  it('cut while it was still thinking: not known', async () => {
    const cut = `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Let me look' }, finish_reason: 'length' }] })}\n\ndata: [DONE]\n\n`;
    const { c } = await probe(plain('m', { images: true, handler: (r) => (r.images.length ? { raw: cut, contentType: 'text/event-stream' } : undefined) }));
    assert.deepEqual([c.images, c.blind, c.reachable], [undefined, undefined, true]);
  });

  it('refused in words nobody knows, just after it answered texts: it takes none', async () => {
    const { c } = await probe(plain('m', { images: true, handler: (r) => (r.images.length ? { status: 400, error: 'Invalid API parameter, please check the documentation.' } : undefined) }));
    assert.deepEqual([c.images, c.reachable], [false, true]);
  });

  it('busy, or broken off: not known, and the model is as good as before', async () => {
    for (const answer of [{ status: 429, error: 'rate limit', retryAfter: '0' }, { status: 503, error: 'overloaded' }, { status: 500, error: 'CUDA out of memory' }]) {
      const { c } = await probe(plain('busy-vision', { images: true, handler: (r) => (r.images.length ? answer : undefined) }));
      assert.equal(c.images, undefined);
      assert.ok(c.reachable && c.nativeTools);
    }
  });

  it('a setting of the person\'s wins over the test', async () => {
    const { router } = await setup([model('m', true)], { m: { images: true } }, { models: { 'm@a': { images: false } } });
    assert.equal(router.get('m@a')!.caps.images, false);
  });
});
