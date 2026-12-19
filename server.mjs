// Runs Offhand.
//   /app/   the studio: products, presenters, scripts and videos
// Settings:
//   PORT, HOST                 where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   OFFHAND_PASSWORD           your studio password (needed when not on your own computer)
//   OFFHAND_OPENAI_KEY         an OpenAI API key, for Sora (or enter it in Settings)
//   OFFHAND_FAL_KEY            a fal.ai key (or enter it in Settings)
//   OFFHAND_REPLICATE_KEY      a Replicate token (or enter it in Settings)
//   OFFHAND_DATA_DIR           where everything is kept, videos included (default ./data)
//   OFFHAND_TRUST_PROXY        set to 1 behind a proxy such as Render's
//   OFFHAND_SECRET             signs sign-in cookies (made and kept in the data folder if not set)
//   OFFHAND_CAPTION_FONT       a .ttf or .otf font file for captions (default Figtree, Latin letters)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, InputError } from './src/store.js';
import { makeScripts, totalSeconds, ANGLES } from './src/scripts.js';
import { checkScript } from './src/claims.js';
import { buildPrompt, STYLES } from './src/prompt.js';
import { PROVIDERS, makeProvider, download, ProviderError } from './src/providers.js';
import { hasFfmpeg, join, toSrt, captionsFor, fitImage } from './src/ffmpeg.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const SHARED_LIB = { 'scripts.js': 'src/scripts.js', 'claims.js': 'src/claims.js', 'prompt.js': 'src/prompt.js' };
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const BLOCKING = ['experience', 'person'];

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  if (parts[0] === 'lib' && parts.length === 2 && SHARED_LIB[parts[1]]) return path.join(here, SHARED_LIB[parts[1]]);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg'].includes(parts[0])) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: doFetch = fetch, schedule = true } = {}) {
  const dir = dataDir ?? env.OFFHAND_DATA_DIR ?? path.join(here, 'data');
  const store = new Store(dir, { now });
  const password = env.OFFHAND_PASSWORD || '';
  const trustProxy = env.OFFHAND_TRUST_PROXY === '1';
  const auth = sessions(loadSecret(env, dir), { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const envKey = (p) => env[`OFFHAND_${p.toUpperCase()}_KEY`] || '';
  const keyFor = (p) => envKey(p) || store.config.keys[p] || '';
  const providerFor = (p) => makeProvider(p, { key: keyFor(p), fetch: doFetch, base: env[`OFFHAND_${p.toUpperCase()}_BASE`] || undefined });

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => {
    const fwd = req.headers['x-forwarded-for'];
    return trustProxy ? String(fwd || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress;
  };
  const isAdmin = (req) => {
    const s = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (s?.who === 'admin' && password && s.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readBody(req, max) {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > max) throw new InputError(`That's too big. The limit is ${Math.round(max / 1048576) || 1} MB.`); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  async function readJson(req) {
    const b = await readBody(req, 200000);
    try { return JSON.parse(b.toString('utf8') || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }

  // ----- making clips -----
  const CONCURRENT = 3;
  let working = false;
  async function work() {
    if (working) return;
    working = true;
    try {
      const touched = new Set();
      for (const c of store.clips) {
        if (c.status === 'queued' && store.clips.filter((x) => x.status === 'running').length < CONCURRENT) {
          touched.add(c.adId);
          const a = store.ad(c.adId);
          const m = store.model(c.provider, c.model) ?? { extra: {} };
          try {
            let image = null;
            if (c.useImage && a) {
              image = store.readImage(a.productId);
              if (image && c.provider === 'openai' && await hasFfmpeg()) {
                const size = (c.model === 'sora-2-pro' ? { '9:16': [1024, 1792], '16:9': [1792, 1024] } : { '9:16': [720, 1280], '16:9': [1280, 720] })[c.aspect];
                if (size) image = await fitImage(image, ...size);
              }
            }
            c.job = await providerFor(c.provider).start({ model: c.model, prompt: c.prompt, seconds: c.seconds, aspect: c.aspect, image, extra: m.extra });
            Object.assign(c, { status: 'running', startedAt: store.iso(), checkedAt: 0, progress: 0 });
          } catch (e) {
            Object.assign(c, { status: 'failed', error: e instanceof ProviderError ? e.message : `Couldn't start the clip: ${e.message}` });
            if (!(e instanceof ProviderError)) log(e);
          }
        } else if (c.status === 'running' && now() - (c.checkedAt || 0) >= 8000) {
          touched.add(c.adId);
          c.checkedAt = now();
          try {
            const r = await providerFor(c.provider).check(c.job);
            if (r.status === 'running') {
              c.progress = r.progress;
              if (now() - Date.parse(c.startedAt) > 45 * 60e3) Object.assign(c, { status: 'failed', error: 'The video service took longer than 45 minutes, so Offhand stopped waiting.' });
            } else if (r.status === 'failed') Object.assign(c, { status: 'failed', error: r.error });
            else {
              c.status = 'downloading';
              const v = await download(r.video, { fetch: doFetch });
              const name = `${c.id}.${v.ext}`;
              fs.writeFileSync(store.videoPath(name), v.data);
              Object.assign(c, { status: 'done', progress: 100, file: name, size: v.data.length, doneAt: store.iso(), error: '' });
            }
          } catch (e) {
            c.errors = (c.errors ?? 0) + 1;
            c.error = e.message;
            if (c.status === 'downloading' || c.errors >= 5) Object.assign(c, { status: 'failed', error: e instanceof ProviderError ? e.message : `Something went wrong: ${e.message}` });
            if (!(e instanceof ProviderError)) log(e);
          }
        }
      }
      for (const aid of touched) { const a = store.ad(aid); if (a) store.refreshAd(a); }
      if (touched.size) store.save();
    } finally { working = false; }
  }
  const timer = schedule ? setInterval(() => work().catch(log), 5000) : null;
  timer?.unref?.();
  const kick = () => { if (schedule) setImmediate(() => work().catch(log)); };

  const modelsView = () => store.config.models.map((m) => ({ ...m, ...(store.limits(m) ?? { lengths: [], aspects: [] }), keySet: Boolean(keyFor(m.provider)) }));
  const adView = (a) => ({ ...a, seconds: totalSeconds(a.scenes), clips: store.clipsOf(a.id).map((c) => ({ id: c.id, index: c.index, seconds: c.seconds, status: c.status, progress: c.progress, error: c.error, prompt: c.prompt, file: Boolean(c.file) })) });

  async function api(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-offhand'] !== '1') return send(res, 403, { error: 'Sign in from the studio.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set OFFHAND_PASSWORD to sign in from another computer.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('admin', version), { secure: trustProxy || req.socket.encrypted }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!isAdmin(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-offhand'] !== '1') return send(res, 403, { error: 'Changes must come from the studio.' });

    if (route === '/api/state' && method === 'GET') {
      const usage = store.usage();
      return send(res, 200, {
        products: store.products, presenters: store.presenters, ads: store.ads.map(adView), models: modelsView(),
        providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, p]) => [k, { name: p.name, keyHelp: p.keyHelp, custom: p.custom, example: p.example ?? '', models: p.models.map((x) => x.id), keySet: Boolean(keyFor(k)), keyFromEnv: Boolean(envKey(k)), keyEnds: keyFor(k) ? keyFor(k).slice(-4) : '' }])),
        angles: ANGLES.map((a) => ({ id: a.id, name: a.name, needs: a.needs ?? [] })), styles: Object.keys(STYLES),
        usage: { month: usage.month, seconds: usage.seconds, limit: store.config.monthlyLimitSeconds }, labelText: store.config.labelText,
        setup: { passwordSet: Boolean(password), ffmpeg: await hasFfmpeg() },
      });
    }
    if (route === '/api/settings' && method === 'PUT') { store.setSettings(await readJson(req)); return send(res, 200, { ok: true, models: modelsView() }); }

    if (route === '/api/products' && method === 'POST') return send(res, 201, { product: store.addProduct(await readJson(req)) });
    if ((m = /^\/api\/products\/([a-f0-9]{12})(\/image)?$/.exec(route))) {
      const p = store.product(m[1]);
      if (!p) return send(res, 404, { error: 'That product isn\'t in Offhand.' });
      if (m[2]) {
        if (method === 'GET') {
          const img = store.readImage(p.id);
          if (!img) return send(res, 404, { error: 'No photo yet.' });
          res.writeHead(200, { 'Content-Type': img.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
          return res.end(img.data);
        }
        if (method === 'DELETE') return send(res, 200, { product: store.setImage(p.id, null) });
        if (method === 'PUT') {
          const name = decodeURIComponent(String(req.headers['x-filename'] ?? 'photo')).slice(0, 120);
          const ext = name.split('.').pop().toLowerCase();
          if (!IMAGE_TYPES[ext]) return send(res, 400, { error: 'Use a PNG, JPG or WebP photo.' });
          const data = await readBody(req, 10 * 1048576);
          const sig = data.subarray(0, 12).toString('latin1');
          const ok = (ext === 'png' && sig.startsWith('\x89PNG')) || ((ext === 'jpg' || ext === 'jpeg') && data[0] === 0xff && data[1] === 0xd8) || (ext === 'webp' && sig.startsWith('RIFF') && sig.slice(8, 12) === 'WEBP');
          if (!ok) return send(res, 400, { error: 'That file isn\'t the kind of picture its name says.' });
          return send(res, 200, { product: store.setImage(p.id, { name, type: IMAGE_TYPES[ext], data }) });
        }
      }
      if (method === 'PUT') return send(res, 200, { product: store.updateProduct(p.id, await readJson(req)) });
      if (method === 'DELETE') { store.removeProduct(p.id); return send(res, 200, { ok: true }); }
    }

    if (route === '/api/presenters' && method === 'POST') return send(res, 201, { presenter: store.addPresenter(await readJson(req)) });
    if ((m = /^\/api\/presenters\/([a-f0-9]{12})$/.exec(route))) {
      if (method === 'PUT') { const p = store.updatePresenter(m[1], await readJson(req)); return p ? send(res, 200, { presenter: p }) : send(res, 404, { error: 'That presenter isn\'t here.' }); }
      if (method === 'DELETE') return store.removePresenter(m[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'That presenter isn\'t here.' });
    }

    if (route === '/api/scripts' && method === 'POST') {
      const b = await readJson(req);
      const p = store.product(b.productId);
      if (!p) return send(res, 404, { error: 'Pick a product first.' });
      const mod = store.model(b.provider, b.model) ?? store.config.models[0];
      const lim = mod ? store.limits(mod) : null;
      const scripts = makeScripts(p, { lengths: lim?.lengths ?? [4, 8, 12], angles: b.angles });
      return send(res, 200, { scripts: scripts.map((s) => ({ ...s, problems: checkScript(s.lines) })) });
    }

    if (route === '/api/ads' && method === 'POST') {
      const b = await readJson(req);
      const p = store.product(b.productId);
      if (!p) return send(res, 400, { error: 'Pick a product first.' });
      const who = store.presenter(b.presenterId);
      if (!who) return send(res, 400, { error: 'Pick a presenter.' });
      const mod = store.model(b.provider, b.model);
      if (!mod) return send(res, 400, { error: 'Pick one of the models in Settings.' });
      if (!keyFor(mod.provider)) return send(res, 400, { error: `Add your ${PROVIDERS[mod.provider].name} key in Settings first.` });
      const lim = store.limits(mod);
      const aspect = String(b.aspect ?? '9:16');
      if (!lim.aspects.includes(aspect)) return send(res, 400, { error: `${mod.label} makes ${lim.aspects.join(', ')} videos.` });
      const style = STYLES[b.style] ? b.style : 'selfie';
      const scenes = (Array.isArray(b.scenes) ? b.scenes : []).slice(0, 8).map((s, i) => ({ line: String(s.line ?? '').replace(/\s+/g, ' ').trim().slice(0, 400), seconds: Number(s.seconds), shot: i === 0 ? 'hook' : 'talk' })).filter((s) => s.line);
      if (!scenes.length) return send(res, 400, { error: 'The script has no lines.' });
      for (const s of scenes) if (!lim.lengths.includes(s.seconds)) return send(res, 400, { error: `${mod.label} makes clips of ${lim.lengths.join(', ')} seconds.` });
      const problems = checkScript([...scenes.map((s) => s.line), who.description]);
      const blocking = problems.filter((x) => x.problems.some((pr) => BLOCKING.includes(pr.kind)));
      if (blocking.length && b.acceptWarnings !== true) return send(res, 409, { error: 'Some lines read as a real customer\'s experience or a real person. Change them, or confirm you\'ve checked them.', problems });
      const seconds = totalSeconds(scenes);
      if (!store.canSpend(seconds)) { const u = store.usage(); return send(res, 402, { error: `This video is ${seconds} seconds, and ${u.seconds} of your ${store.config.monthlyLimitSeconds} seconds this month are used. Raise the monthly limit in Settings to make it.` }); }
      const showProduct = b.showProduct !== false;
      const prompts = scenes.map((scene) => buildPrompt({ scene, presenter: who, brief: p, aspect, style, showProduct }));
      store.spend(seconds);
      const ad = store.addAd({ productId: p.id, presenterId: who.id, angle: String(b.angle ?? '').slice(0, 30), name: String(b.name ?? '').trim().slice(0, 80) || `${p.product}: ${scenes[0].line.slice(0, 40)}`, scenes, aspect, style, provider: mod.provider, model: mod.model, modelLabel: mod.label, showProduct, useImage: Boolean(b.useImage && p.image), warningsAccepted: Boolean(blocking.length), costPerSecond: mod.costPerSecond }, prompts);
      kick();
      return send(res, 201, { ad: adView(ad) });
    }
    if ((m = /^\/api\/ads\/([a-f0-9]{12})(\/.*)?$/.exec(route))) {
      const a = store.ad(m[1]);
      if (!a) return send(res, 404, { error: 'That video isn\'t in Offhand.' });
      const sub = m[2] ?? '';
      let x;
      if (!sub && method === 'GET') return send(res, 200, { ad: adView(a) });
      if (!sub && method === 'DELETE') { store.removeAd(a.id); return send(res, 200, { ok: true }); }
      if ((x = /^\/clips\/(\d)\/redo$/.exec(sub)) && method === 'POST') {
        const c = store.clipsOf(a.id)[Number(x[1])];
        if (!c) return send(res, 404, { error: 'That clip isn\'t here.' });
        if (c.status === 'queued' || c.status === 'running' || c.status === 'downloading') return send(res, 400, { error: 'That clip is still being made.' });
        if (!store.canSpend(c.seconds)) return send(res, 402, { error: `Remaking this clip needs ${c.seconds} seconds, which is over this month's limit. Raise it in Settings.` });
        store.spend(c.seconds);
        if (c.file) fs.rmSync(store.videoPath(c.file), { force: true });
        Object.assign(c, { status: 'queued', progress: 0, job: null, error: '', file: null, errors: 0 });
        store.refreshAd(a);
        store.save();
        kick();
        return send(res, 200, { ad: adView(a) });
      }
      if (sub === '/join' && method === 'POST') {
        if (a.status !== 'ready') return send(res, 400, { error: 'Wait until every clip is ready.' });
        if (!(await hasFfmpeg())) return send(res, 400, { error: 'Joining clips needs ffmpeg on the computer running Offhand. You can still download each clip.' });
        const b = await readJson(req);
        const clips = store.clipsOf(a.id).map((c) => ({ file: store.videoPath(c.file), line: a.scenes[c.index]?.line ?? '' }));
        const name = `${a.id}-final-${crypto.randomBytes(3).toString('hex')}.mp4`;
        const label = b.label !== false;
        let r;
        try { r = await join(clips, store.videoPath(name), { aspect: a.aspect, captions: b.captions !== false, label, labelText: store.config.labelText }); } catch (e) { log(e); return send(res, 500, { error: `ffmpeg couldn't join the clips: ${e.message}` }); }
        if (a.final?.file) fs.rmSync(store.videoPath(a.final.file), { force: true });
        a.final = { file: name, seconds: r.seconds, captions: b.captions !== false, label, at: store.iso() };
        a.srt = toSrt(r.captions);
        store.save();
        return send(res, 200, { ad: adView(a) });
      }
      if (sub === '/captions.srt' && method === 'GET') {
        const srt = a.srt ?? toSrt(captionsFor(a.scenes.map((s) => ({ line: s.line, seconds: s.seconds }))));
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${slug(a.name)}.srt"`, 'Cache-Control': 'no-store' });
        return res.end(srt);
      }
      if ((x = /^\/(final|clips\/(\d))\.mp4$/.exec(sub)) && (method === 'GET' || method === 'HEAD')) {
        const file = x[2] !== undefined ? store.clipsOf(a.id)[Number(x[2])]?.file : a.final?.file;
        if (!file || !fs.existsSync(store.videoPath(file))) return send(res, 404, { error: 'That video isn\'t ready.' });
        return sendVideo(req, res, store.videoPath(file), `${slug(a.name)}${x[2] !== undefined ? `-clip-${Number(x[2]) + 1}` : ''}.${file.split('.').pop()}`, url.searchParams.has('download'));
      }
    }
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? 400 : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  server.on('close', () => clearInterval(timer));
  Object.assign(server, { store, password, work });
  return server;
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'offhand';

/** Streams a video, with Range support so the browser can skip around. */
function sendVideo(req, res, file, name, attachment) {
  const size = fs.statSync(file).size;
  const type = file.endsWith('.webm') ? 'video/webm' : 'video/mp4';
  const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(attachment ? { 'Content-Disposition': `attachment; filename="${name}"` } : {}) };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : size - Number(m[2]);
    let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start < 0) start = 0;
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...base, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...base, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', async () => {
    console.log(`Offhand is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No OFFHAND_PASSWORD set, so the studio only works from this computer.');
    if (!(await hasFfmpeg())) console.log('  ffmpeg isn\'t installed, so Offhand can make clips but not join them into one video.');
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}
