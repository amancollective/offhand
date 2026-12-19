import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, fakeVideoServices, PRODUCT, HAS_FFMPEG, sampleVideo, samplePng, tmpDir } from './helpers.js';
import { makeScripts, planScenes, checkBrief, speakingSeconds } from '../src/scripts.js';
import { checkClaims, checkScript } from '../src/claims.js';
import { buildPrompt } from '../src/prompt.js';
import { makeProvider, download, limitsFor } from '../src/providers.js';
import { captionChunks, toSrt, join, probe } from '../src/ffmpeg.js';
import { staticFile } from '../server.mjs';

test('scripts: every angle the brief allows, split into clips the model can make', () => {
  const scripts = makeScripts(PRODUCT);
  assert.equal(scripts.length, 10);
  for (const s of scripts) {
    assert.ok(s.hook.length > 5);
    assert.equal(s.lines.at(-1), 'Tap the link to try it.');
    for (const sc of s.scenes) assert.ok([4, 8, 12].includes(sc.seconds), `${s.angle}: ${sc.seconds}`);
    assert.equal(s.scenes[0].shot, 'hook');
    // Written for a presenter, never as a made-up customer.
    assert.deepEqual(checkScript(s.lines), [], s.angle);
  }
  // Angles that need something the brief doesn't have are left out.
  const lean = makeScripts({ product: 'Tidy', what: 'sorts your inbox', points: ['Free for one inbox', 'Works with Gmail'] });
  assert.deepEqual(lean.map((s) => s.angle), ['reasons', 'demo', 'nobody', 'quick']);
  assert.equal(lean.find((s) => s.angle === 'demo').lines[1], 'It sorts your inbox.');
  // Other clip lengths.
  for (const sc of makeScripts(PRODUCT, { lengths: [5, 10] })[0].scenes) assert.ok([5, 10].includes(sc.seconds));
  assert.throws(() => checkBrief({ product: 'X', what: 'y', points: ['only one'] }), /at least two/);
  assert.throws(() => checkBrief({ what: 'y', points: ['a', 'b'] }), /name/);
  assert.throws(() => checkBrief({ product: 'X', what: 'y', points: ['a', 'b'], url: 'javascript:alert(1)' }), /https/);
  assert.ok(speakingSeconds('one two three four five') === 2);
  const long = planScenes(['word '.repeat(40).trim()], [4, 8]);
  assert.equal(long[0].seconds, 8);
  assert.equal(long[0].tooLong, true);
});

test('claims check catches made-up experience, promised results and real people', () => {
  const kinds = (t) => checkClaims(t).map((x) => x.kind);
  assert.deepEqual(kinds('I tried this for a week and my skin is so much better'), ['experience', 'experience']);
  assert.deepEqual(kinds("I've been using it every morning"), ['experience']);
  assert.deepEqual(kinds('My honest review of the serum'), ['experience']);
  assert.deepEqual(kinds('Guaranteed to clear acne overnight results'), ['result']);
  assert.deepEqual(kinds('Clinically proven and dermatologist recommended'), ['proof']);
  assert.deepEqual(kinds('A presenter who looks like Zendaya'), ['person']);
  assert.deepEqual(kinds('It has hyaluronic acid and squalane.'), []);
  assert.deepEqual(kinds('Here is how it works.'), []);
});

test('prompts describe an invented presenter, the product and the exact words', () => {
  const p = buildPrompt({ scene: { line: 'Stop scrolling if you have "dry" skin.', seconds: 8, shot: 'hook' }, presenter: { description: 'A woman in her thirties, red jumper', voice: 'warm', setting: 'a kitchen' }, brief: PRODUCT, aspect: '9:16' });
  assert.match(p, /vertical 9:16/);
  assert.match(p, /not anyone real/);
  assert.match(p, /holds up Dewdrop Serum \(a face serum\)/);
  assert.match(p, /says, in English, in a warm voice: "Stop scrolling if you have 'dry' skin\."/);
  assert.match(p, /About 8 seconds/);
});

test('the three video services: start, check and download', async () => {
  const fake = await fakeVideoServices({ polls: 2 });
  try {
    // OpenAI
    const oa = makeProvider('openai', { key: 'sk-test', base: `${fake.base}/openai` });
    const job = await oa.start({ model: 'sora-2', prompt: 'hello', seconds: 8, aspect: '9:16' });
    const sent = fake.seen.at(-1);
    assert.match(sent.type, /multipart\/form-data/);
    const form = sent.body.toString();
    for (const [k, v] of [['model', 'sora-2'], ['prompt', 'hello'], ['seconds', '8'], ['size', '720x1280']]) assert.match(form, new RegExp(`name="${k}"\\r\\n\\r\\n${v}\\r\\n`));
    assert.equal((await oa.check(job)).status, 'running');
    const done = await oa.check(job);
    assert.equal(done.status, 'done');
    assert.match(done.video.url, /\/v1\/videos\/video_\d+\/content$/);
    const v = await download(done.video);
    assert.equal(v.ext, 'mp4');
    await assert.rejects(oa.start({ model: 'sora-2', prompt: 'x', seconds: 8, aspect: '1:1' }), /not square/);
    await assert.rejects(oa.start({ model: 'sora-2', prompt: 'x', seconds: 5, aspect: '9:16' }), /4, 8 or 12/);
    await assert.rejects(makeProvider('openai', { key: 'sk-wrong', base: `${fake.base}/openai` }).start({ model: 'sora-2', prompt: 'x', seconds: 4, aspect: '9:16' }), /turned down the key: Incorrect API key/);
    assert.throws(() => makeProvider('openai', {}), /Add your OpenAI key/);
    // fal, with a product photo and extra settings
    const fal = makeProvider('fal', { key: 'fal-test', base: `${fake.base}/fal` });
    const fj = await fal.start({ model: 'fal-ai/veo3/fast', prompt: 'hi', seconds: 8, aspect: '9:16', image: { type: 'image/png', name: 'p.png', data: Buffer.from('png') }, extra: { generate_audio: true } });
    const fin = JSON.parse(fake.seen.at(-1).body);
    assert.deepEqual(fin, { prompt: 'hi', aspect_ratio: '9:16', duration: '8', image_url: 'data:image/png;base64,cG5n', generate_audio: true });
    assert.equal(fake.seen.at(-1).auth, 'Key fal-test');
    assert.equal((await fal.check(fj)).status, 'running');
    const fd = await fal.check(fj);
    assert.equal(fd.status, 'done');
    await assert.rejects(fal.start({ model: '../../etc', prompt: 'x', seconds: 5, aspect: '9:16' }), /model id/);
    // Replicate
    const rep = makeProvider('replicate', { key: 'r8-test', base: `${fake.base}/replicate` });
    const rj = await rep.start({ model: 'google/veo-3-fast', prompt: 'yo', seconds: 8, aspect: '16:9' });
    assert.deepEqual(JSON.parse(fake.seen.at(-1).body), { input: { prompt: 'yo', aspect_ratio: '16:9', duration: 8 } });
    await rep.check(rj);
    assert.equal((await rep.check(rj)).status, 'done');
    // Something that isn't a video is refused.
    await assert.rejects(download({ url: `${fake.base}/not-a-video` }), /isn't a video/);
    assert.deepEqual(limitsFor('fal', 'anything', { lengths: [6] }), { lengths: [6], aspects: ['9:16', '1:1', '16:9'] });
    assert.equal(limitsFor('openai', 'dall-e'), null);
  } finally { await fake.close(); }
});

test('from product to finished clips, with keys kept on the server', async () => {
  const fake = await fakeVideoServices({ polls: 2 });
  const app = await start({ ...fake.env });
  try {
    // Keys go in, but never come back out.
    assert.equal((await app.call('/api/settings', { method: 'PUT', body: { keys: { openai: 'sk-test', fal: 'fal-test' }, models: [{ provider: 'openai', model: 'sora-2', label: 'Sora 2', costPerSecond: '0.10' }, { provider: 'fal', model: 'fal-ai/veo3/fast', lengths: '4, 8', extra: '{"generate_audio": true}' }], monthlyLimitSeconds: 40 } })).status, 200);
    const state = await app.json('/api/state');
    assert.equal(JSON.stringify(state).includes('sk-test'), false);
    assert.equal(fs.readFileSync(path.join(app.dataDir, 'config.json'), 'utf8').includes('sk-test'), true);
    assert.equal(fs.statSync(path.join(app.dataDir, 'config.json')).mode & 0o077, 0);
    assert.equal(state.providers.openai.keySet, true);
    assert.equal(state.providers.openai.keyEnds, 'test');
    assert.equal(state.providers.replicate.keySet, false);
    assert.deepEqual(state.models.map((m) => [m.model, m.lengths]), [['sora-2', [4, 8, 12]], ['fal-ai/veo3/fast', [4, 8]]]);
    assert.equal(state.presenters.length, 2);
    // A product, with a photo.
    const { product } = await app.json('/api/products', { method: 'POST', body: PRODUCT });
    const png = samplePng();
    assert.equal((await app.call(`/api/products/${product.id}/image`, { method: 'PUT', headers: { 'X-Filename': 'serum.png' }, raw: png })).status, 200);
    assert.equal((await app.call(`/api/products/${product.id}/image`, { method: 'PUT', headers: { 'X-Filename': 'serum.png' }, raw: Buffer.from('<svg/>') })).status, 400);
    assert.equal((await app.call(`/api/products/${product.id}/image`, { method: 'PUT', headers: { 'X-Filename': 'x.svg' }, raw: Buffer.from('<svg/>') })).status, 400);
    // Scripts for the model's clip lengths.
    const { scripts } = await app.json('/api/scripts', { method: 'POST', body: { productId: product.id, provider: 'fal', model: 'fal-ai/veo3/fast' } });
    assert.equal(scripts.length, 10);
    assert.ok(scripts.every((s) => s.scenes.every((sc) => [4, 8].includes(sc.seconds))));
    const s = scripts.find((x) => x.angle === 'problem');
    const presenter = state.presenters[0];
    const ad = (body) => app.call('/api/ads', { method: 'POST', body: { productId: product.id, presenterId: presenter.id, provider: 'openai', model: 'sora-2', aspect: '9:16', angle: s.angle, scenes: s.scenes.map((x) => ({ line: x.line, seconds: x.seconds })), ...body } });
    // Wrong lengths and shapes for the model are refused before anything is spent.
    assert.equal((await ad({ scenes: [{ line: 'Hi', seconds: 5 }] })).status, 400);
    assert.equal((await ad({ aspect: '1:1' })).status, 400);
    // A made-up testimonial needs a second look.
    const fakeLine = await ad({ scenes: [{ line: 'I tried this for two weeks and my skin is glowing.', seconds: 8 }] });
    assert.equal(fakeLine.status, 409);
    assert.equal((await fakeLine.json()).problems[0].problems[0].kind, 'experience');
    // The monthly limit holds: 20 seconds here, 40 allowed.
    const r = await ad({ useImage: true });
    assert.equal(r.status, 201);
    const made = (await r.json()).ad;
    assert.equal(made.seconds, 20);
    assert.equal(made.clips.length, 3);
    assert.equal(made.status, 'making');
    assert.equal((await ad({})).status, 201);
    const over = await ad({});
    assert.equal(over.status, 402);
    assert.match((await over.json()).error, /40 of your 40 seconds/);
    // The worker starts and checks the jobs, and downloads the clips.
    await app.finish();
    const { ad: ready } = await app.json(`/api/ads/${made.id}`);
    assert.equal(ready.status, 'ready', JSON.stringify(ready.clips.map((c) => c.error)));
    assert.ok(ready.clips.every((c) => c.status === 'done' && c.file));
    const starts = fake.seen.filter((x) => x.path === '/openai/v1/videos' && x.method === 'POST');
    assert.equal(starts.length, 6);
    const first = starts[0].body.toString('latin1');
    assert.match(first, /name="input_reference"; filename=/);
    assert.match(first, /If your skin feels tight by lunch, watch this\./);
    assert.doesNotMatch(starts[1].body.toString('latin1'), /input_reference/);
    // Clips play in the browser, with ranges, and download with a name.
    const clip = await app.call(`/api/ads/${made.id}/clips/0.mp4`, { headers: { Range: 'bytes=0-9' } });
    assert.equal(clip.status, 206);
    assert.equal((await clip.arrayBuffer()).byteLength, 10);
    const dl = await app.call(`/api/ads/${made.id}/clips/1.mp4?download`);
    assert.match(dl.headers.get('content-disposition'), /attachment; filename="dewdrop-serum-.*-clip-2\.mp4"/);
    const srt = await (await app.call(`/api/ads/${made.id}/captions.srt`)).text();
    assert.match(srt, /^1\n00:00:00,000 --> /);
    // Remaking a clip counts toward the limit too.
    assert.equal((await app.call(`/api/ads/${made.id}/clips/0/redo`, { method: 'POST' })).status, 402);
    await app.call('/api/settings', { method: 'PUT', body: { monthlyLimitSeconds: 100 } });
    assert.equal((await app.call(`/api/ads/${made.id}/clips/0/redo`, { method: 'POST' })).status, 200);
    assert.equal((await app.json('/api/state')).usage.seconds, 48);
    await app.finish();
    // A new month starts again from zero.
    app.clock.t = Date.parse('2027-04-01T00:00:00Z');
    assert.equal((await app.json('/api/state')).usage.seconds, 0);
    // Deleting the video deletes its files.
    const files = () => fs.readdirSync(path.join(app.dataDir, 'videos')).length;
    const before = files();
    assert.equal((await app.call(`/api/ads/${made.id}`, { method: 'DELETE' })).status, 200);
    assert.equal(files(), before - 3);
  } finally { await app.close(); await fake.close(); }
});

test('failed clips say why and can be remade', async () => {
  const fake = await fakeVideoServices({ polls: 1, fail: { openai: true } });
  const app = await start({ ...fake.env, OFFHAND_OPENAI_KEY: 'sk-test' });
  try {
    const state = await app.json('/api/state');
    assert.equal(state.providers.openai.keyFromEnv, true);
    const { product } = await app.json('/api/products', { method: 'POST', body: PRODUCT });
    const { ad } = await app.json('/api/ads', { method: 'POST', body: { productId: product.id, presenterId: state.presenters[1].id, provider: 'openai', model: 'sora-2', aspect: '16:9', scenes: [{ line: 'Here is how Dewdrop Serum works.', seconds: 4 }] } });
    await app.finish();
    const { ad: after } = await app.json(`/api/ads/${ad.id}`);
    assert.equal(after.status, 'needs-attention');
    assert.match(after.clips[0].error, /moderation/);
    assert.equal((await app.call(`/api/ads/${ad.id}/join`, { method: 'POST', body: {} })).status, 400);
    assert.equal((await app.json(`/api/ads/${ad.id}/clips/0/redo`, { method: 'POST' })).ad.status, 'making');
  } finally { await app.close(); await fake.close(); }
});

test('joining clips into one video with captions and the AI label', { skip: !HAS_FFMPEG && 'ffmpeg is not installed' }, async () => {
  const dir = tmpDir();
  const a = path.join(dir, 'a.mp4');
  const b = path.join(dir, 'b.mp4');
  fs.writeFileSync(a, sampleVideo(2, '720x1280'));
  fs.writeFileSync(b, sampleVideo(3, '1280x720'));
  const out = path.join(dir, 'out.mp4');
  const r = await join([{ file: a, line: "Stop scrolling if you've got dry skin: it's 20% off" }, { file: b, line: 'Tap the link to try it.' }], out, { aspect: '9:16' });
  assert.ok(Math.abs(r.seconds - 5) < 0.2);
  assert.ok(r.captions.length >= 3);
  const p = await probe(out);
  assert.ok(Math.abs(p.seconds - 5) < 0.3);
  assert.equal(p.audio, true);
  // Through the studio.
  const fake = await fakeVideoServices({ polls: 1 });
  const app = await start({ ...fake.env, OFFHAND_FAL_KEY: 'fal-test' });
  try {
    await app.call('/api/settings', { method: 'PUT', body: { models: [{ provider: 'fal', model: 'fal-ai/kling-video', lengths: '5, 10' }] } });
    const state = await app.json('/api/state');
    const { product } = await app.json('/api/products', { method: 'POST', body: PRODUCT });
    const { ad } = await app.json('/api/ads', { method: 'POST', body: { productId: product.id, presenterId: state.presenters[0].id, provider: 'fal', model: 'fal-ai/kling-video', aspect: '1:1', scenes: [{ line: 'Dewdrop Serum in ten seconds.', seconds: 5 }, { line: 'Tap the link to try it.', seconds: 5 }] } });
    await app.finish();
    const joined = await app.json(`/api/ads/${ad.id}/join`, { method: 'POST', body: { captions: true } });
    assert.equal(joined.ad.final.label, true);
    const v = await app.call(`/api/ads/${ad.id}/final.mp4`);
    assert.equal(v.status, 200);
    assert.equal(v.headers.get('content-type'), 'video/mp4');
    const saved = path.join(dir, 'final.mp4');
    fs.writeFileSync(saved, Buffer.from(await v.arrayBuffer()));
    assert.ok((await probe(saved)).seconds > 3.5);
  } finally { await app.close(); await fake.close(); }
});

test('captions are timed across each clip', () => {
  const c = captionChunks('one two three four five six seven', 4, 8);
  assert.deepEqual(c.map((x) => x.text), ['one two three four five', 'six seven']);
  assert.equal(c[0].start, 4);
  assert.ok(c[1].end <= 12);
  assert.equal(toSrt([{ text: 'Hi', start: 0, end: 1.5 }]), '1\n00:00:00,000 --> 00:00:01,500\nHi\n');
});

test('the studio needs a password away from this computer, and only serves its own files', async () => {
  const app = await start({ OFFHAND_PASSWORD: 'correct horse', OFFHAND_TRUST_PROXY: '1' });
  try {
    const away = { 'X-Forwarded-For': '203.0.113.9' };
    assert.equal((await app.call('/api/state', { headers: away })).status, 401);
    assert.equal((await app.call('/api/login', { method: 'POST', headers: away, body: { password: 'nope' } })).status, 401);
    assert.equal((await app.call('/api/login', { method: 'POST', headers: away, body: { password: 'correct horse' } })).status, 200);
    assert.equal((await app.call('/api/state', { headers: away })).status, 200);
    // Changes must come from the studio page.
    assert.equal((await app.call('/api/products', { method: 'POST', headers: { ...away, 'X-Offhand': '0' }, body: PRODUCT })).status, 403);
  } finally { await app.close(); }
  assert.equal(staticFile('/lib/scripts.js').endsWith(path.join('src', 'scripts.js')), true);
  assert.equal(staticFile('/lib/store.js'), null);
  assert.equal(staticFile('/app/../server.mjs'), null);
  assert.equal(staticFile('/data/config.json'), null);
});
