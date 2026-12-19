import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server.mjs';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'offhand-'));

export const HAS_FFMPEG = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

/** A short real video when ffmpeg is here, or just the start of an MP4 file when it isn't. */
export function sampleVideo(seconds = 2, size = '720x1280') {
  if (!HAS_FFMPEG) return Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(64)]);
  const f = path.join(tmpDir(), 'v.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0xFF3D7F:s=${size}:d=${seconds}:r=24`, '-f', 'lavfi', '-i', `sine=f=440:d=${seconds}`, '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', f]);
  return fs.readFileSync(f);
}

export const PRODUCT = { product: 'Dewdrop Serum', category: 'face serum', what: 'keeps dry skin hydrated all day', audience: 'people with dry skin', problem: 'your skin feels tight by lunch', points: ['It has hyaluronic acid and squalane', 'It sinks in in under a minute', 'A bottle lasts about two months'], offer: '20% off your first bottle this week', cta: 'Tap the link to try it' };

/**
 * Pretend OpenAI, fal and Replicate video services on one local server.
 * Jobs finish after `polls` checks. Everything they're sent is kept in `seen`.
 */
export async function fakeVideoServices({ polls = 1, video = sampleVideo(), fail = {} } = {}) {
  const seen = [];
  const jobs = new Map();
  let n = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');
    const base = `http://127.0.0.1:${server.address().port}`;
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    seen.push({ method: req.method, path: url.pathname, auth: req.headers.authorization, type: req.headers['content-type'], body });
    const tick = (id) => { const j = jobs.get(id); j.checks += 1; return j.checks >= polls; };
    // OpenAI
    if (url.pathname === '/openai/v1/videos' && req.method === 'POST') {
      if (req.headers.authorization !== 'Bearer sk-test') return json(401, { error: { message: 'Incorrect API key provided' } });
      const id = `video_${++n}`; jobs.set(id, { checks: 0 }); return json(200, { id, object: 'video', status: 'queued', progress: 0 });
    }
    let m;
    if ((m = /^\/openai\/v1\/videos\/([\w]+)(\/content)?$/.exec(url.pathname))) {
      if (m[2]) { res.writeHead(200, { 'Content-Type': 'video/mp4' }); return res.end(video); }
      if (fail.openai) return json(200, { id: m[1], status: 'failed', error: { message: 'Your request was blocked by our moderation system.' } });
      return json(200, tick(m[1]) ? { id: m[1], status: 'completed', progress: 100 } : { id: m[1], status: 'in_progress', progress: 40 });
    }
    // fal
    if (url.pathname.startsWith('/fal/requests/')) {
      const [, , , id, what] = url.pathname.split('/');
      if (what === 'status') return json(200, { status: tick(id) ? 'COMPLETED' : 'IN_PROGRESS' });
      if (fail.fal) return json(422, { detail: [{ msg: 'duration must be 5 or 10' }] });
      return json(200, { video: { url: `${base}/files/${id}.mp4` } });
    }
    if (url.pathname.startsWith('/fal/') && req.method === 'POST') {
      if (req.headers.authorization !== 'Key fal-test') return json(401, { detail: 'Unauthorized' });
      const id = `fal${++n}`; jobs.set(id, { checks: 0 });
      return json(200, { request_id: id, status_url: `${base}/fal/requests/${id}/status`, response_url: `${base}/fal/requests/${id}/response` });
    }
    // Replicate
    if ((m = /^\/replicate\/v1\/models\/([\w.-]+)\/([\w.-]+)\/predictions$/.exec(url.pathname)) && req.method === 'POST') {
      const id = `rep${++n}`; jobs.set(id, { checks: 0 }); return json(201, { id, status: 'starting' });
    }
    if ((m = /^\/replicate\/v1\/predictions\/(\w+)$/.exec(url.pathname))) {
      return json(200, tick(m[1]) ? { id: m[1], status: 'succeeded', output: `${base}/files/${m[1]}.mp4` } : { id: m[1], status: 'processing' });
    }
    if (url.pathname.startsWith('/files/')) { res.writeHead(200, { 'Content-Type': 'video/mp4' }); return res.end(video); }
    if (url.pathname === '/not-a-video') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>nope</html>'); }
    json(404, { error: 'not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    seen, base, server,
    env: { OFFHAND_OPENAI_BASE: `${base}/openai`, OFFHAND_FAL_BASE: `${base}/fal`, OFFHAND_REPLICATE_BASE: `${base}/replicate` },
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}

export async function start(env = {}, { dataDir = tmpDir(), clock = { t: Date.parse('2027-03-10T12:00:00Z') } } = {}) {
  const server = createServer({ env, dataDir, log: () => {}, now: () => clock.t, schedule: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (p, { method = 'GET', body, headers = {}, raw } = {}) => {
    const r = await fetch(base + p, { method, headers: { ...(method !== 'GET' ? { 'X-Offhand': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return r;
  };
  const json = async (p, o) => (await call(p, o)).json();
  /** Runs the clip worker until nothing changes, moving the clock past the wait between checks. */
  const finish = async (rounds = 6) => { for (let i = 0; i < rounds; i++) { clock.t += 10000; await server.work(); } };
  return { server, base, call, json, clock, dataDir, finish, signOut: () => { cookie = ''; }, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

/** A small real PNG when ffmpeg is here, or just a PNG signature when it isn't. */
export function samplePng() {
  if (!HAS_FFMPEG) return Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const f = path.join(tmpDir(), 'p.png');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=400x400', '-frames:v', '1', f]);
  return fs.readFileSync(f);
}
