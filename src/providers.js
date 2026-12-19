// Starts and checks video jobs on the services Offhand supports, with your own keys.
//
//   openai      OpenAI's video API (Sora). Lengths 4, 8 or 12 seconds.
//   fal         Any text-to-video or image-to-video model on fal.ai, by its model id.
//   replicate   Any video model on Replicate, as owner/name.
//
// Each provider has start() and check(). start() returns a job record to keep;
// check() returns {status: 'running' | 'done' | 'failed', progress, video, error}.
// video is {url, headers}: where to download the finished file.

export const PROVIDERS = {
  openai: {
    name: 'OpenAI', keyHelp: 'An OpenAI API key that can use the video API.',
    models: [
      { id: 'sora-2', lengths: [4, 8, 12], aspects: ['9:16', '16:9'] },
      { id: 'sora-2-pro', lengths: [4, 8, 12], aspects: ['9:16', '16:9'] },
    ],
    custom: false,
  },
  fal: {
    name: 'fal', keyHelp: 'A fal.ai API key.',
    models: [], custom: true, example: 'fal-ai/veo3/fast', lengths: [5, 8, 10], aspects: ['9:16', '1:1', '16:9'],
  },
  replicate: {
    name: 'Replicate', keyHelp: 'A Replicate API token.',
    models: [], custom: true, example: 'google/veo-3-fast', lengths: [5, 8, 10], aspects: ['9:16', '1:1', '16:9'],
  },
};

const OPENAI_SIZES = { '9:16': '720x1280', '16:9': '1280x720' };
const OPENAI_PRO_SIZES = { '9:16': '1024x1792', '16:9': '1792x1024' };

export class ProviderError extends Error {}

async function readError(res) {
  const text = await res.text().catch(() => '');
  try {
    const j = JSON.parse(text);
    const msg = j.error?.message ?? j.error ?? j.detail ?? j.message ?? text;
    return typeof msg === 'string' ? msg : JSON.stringify(msg);
  } catch { return text.slice(0, 300) || `HTTP ${res.status}`; }
}

function httpsOnly(url, allowHttp) {
  let u;
  try { u = new URL(url); } catch { throw new ProviderError('The video service sent back an address that isn\'t valid.'); }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) throw new ProviderError('The video service sent back an address that isn\'t https.');
  return u.href;
}

/** Builds a provider client. base overrides the service's address (used by the tests). */
export function makeProvider(name, { key, fetch: doFetch = fetch, base } = {}) {
  if (!PROVIDERS[name]) throw new ProviderError(`Offhand doesn't know the video service "${name}".`);
  if (!key) throw new ProviderError(`Add your ${PROVIDERS[name].name} key in Settings first.`);
  const allowHttp = Boolean(base);
  const call = async (url, init = {}) => {
    let res;
    try { res = await doFetch(url, { ...init, signal: AbortSignal.timeout(60e3) }); } catch (e) { throw new ProviderError(`Couldn't reach ${PROVIDERS[name].name}: ${e.message}`); }
    if (!res.ok) {
      const msg = await readError(res);
      if (res.status === 401 || res.status === 403) throw new ProviderError(`${PROVIDERS[name].name} turned down the key: ${msg}`);
      if (res.status === 429) throw new ProviderError(`${PROVIDERS[name].name} says you've hit a rate or spending limit: ${msg}`);
      throw new ProviderError(`${PROVIDERS[name].name} said: ${msg}`);
    }
    return res;
  };

  if (name === 'openai') {
    const root = (base ?? 'https://api.openai.com') + '/v1/videos';
    const auth = { Authorization: `Bearer ${key}` };
    return {
      async start({ model, prompt, seconds, aspect, image }) {
        const sizes = model === 'sora-2-pro' ? OPENAI_PRO_SIZES : OPENAI_SIZES;
        if (!sizes[aspect]) throw new ProviderError('OpenAI makes vertical (9:16) or horizontal (16:9) videos, not square ones.');
        if (![4, 8, 12].includes(Number(seconds))) throw new ProviderError('OpenAI makes clips of 4, 8 or 12 seconds.');
        const form = new FormData();
        form.set('model', model);
        form.set('prompt', prompt);
        form.set('seconds', String(seconds));
        form.set('size', sizes[aspect]);
        if (image) form.set('input_reference', new Blob([image.data], { type: image.type }), image.name);
        const j = await (await call(root, { method: 'POST', headers: auth, body: form })).json();
        if (!j.id) throw new ProviderError('OpenAI didn\'t return a job.');
        return { jobId: j.id };
      },
      async check(job) {
        const j = await (await call(`${root}/${encodeURIComponent(job.jobId)}`, { headers: auth })).json();
        if (j.status === 'completed') return { status: 'done', progress: 100, video: { url: `${root}/${encodeURIComponent(job.jobId)}/content`, headers: auth } };
        if (j.status === 'failed') return { status: 'failed', error: j.error?.message ?? 'OpenAI couldn\'t make this clip.' };
        return { status: 'running', progress: Number(j.progress) || 0 };
      },
    };
  }

  if (name === 'fal') {
    const root = base ?? 'https://queue.fal.run';
    const auth = { Authorization: `Key ${key}` };
    return {
      async start({ model, prompt, seconds, aspect, image, extra = {} }) {
        if (!/^[a-z0-9][\w.-]*\/[\w./-]+$/i.test(model)) throw new ProviderError('Give the fal model id, like fal-ai/veo3/fast.');
        const input = { prompt, aspect_ratio: aspect, duration: String(seconds), ...(image ? { image_url: `data:${image.type};base64,${Buffer.from(image.data).toString('base64')}` } : {}), ...extra };
        const j = await (await call(`${root}/${model}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(input) })).json();
        if (!j.request_id || !j.status_url || !j.response_url) throw new ProviderError('fal didn\'t return a job.');
        return { jobId: j.request_id, statusUrl: httpsOnly(j.status_url, allowHttp), responseUrl: httpsOnly(j.response_url, allowHttp) };
      },
      async check(job) {
        const s = await (await call(job.statusUrl, { headers: auth })).json();
        if (s.status !== 'COMPLETED') return { status: 'running', progress: s.status === 'IN_PROGRESS' ? 50 : 5 };
        let res;
        try { res = await doFetch(job.responseUrl, { headers: auth, signal: AbortSignal.timeout(60e3) }); } catch (e) { throw new ProviderError(`Couldn't reach fal: ${e.message}`); }
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.error || body.detail) return { status: 'failed', error: String(body.detail?.[0]?.msg ?? body.detail ?? body.error ?? `fal couldn't make this clip (HTTP ${res.status}).`) };
        const url = body.video?.url ?? body.videos?.[0]?.url ?? body.output?.video?.url;
        if (!url) return { status: 'failed', error: 'fal finished, but sent back no video.' };
        return { status: 'done', progress: 100, video: { url: httpsOnly(url, allowHttp), headers: {} } };
      },
    };
  }

  // replicate
  const root = (base ?? 'https://api.replicate.com') + '/v1';
  const auth = { Authorization: `Bearer ${key}` };
  const apiHost = new URL(root).host;
  return {
    async start({ model, prompt, seconds, aspect, image, extra = {} }) {
      if (!/^[\w.-]+\/[\w.-]+$/.test(model)) throw new ProviderError('Give the Replicate model as owner/name, like google/veo-3-fast.');
      const input = { prompt, aspect_ratio: aspect, duration: Number(seconds), ...(image ? { image: `data:${image.type};base64,${Buffer.from(image.data).toString('base64')}` } : {}), ...extra };
      const j = await (await call(`${root}/models/${model}/predictions`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ input }) })).json();
      if (!j.id) throw new ProviderError('Replicate didn\'t return a job.');
      return { jobId: j.id };
    },
    async check(job) {
      const url = `${root}/predictions/${encodeURIComponent(job.jobId)}`;
      if (new URL(url).host !== apiHost) throw new ProviderError('That isn\'t a Replicate address.');
      const j = await (await call(url, { headers: auth })).json();
      if (j.status === 'failed' || j.status === 'canceled') return { status: 'failed', error: String(j.error ?? 'Replicate couldn\'t make this clip.') };
      if (j.status !== 'succeeded') return { status: 'running', progress: j.status === 'processing' ? 50 : 5 };
      const out = Array.isArray(j.output) ? j.output[0] : typeof j.output === 'object' && j.output ? j.output.video ?? j.output.url : j.output;
      if (typeof out !== 'string') return { status: 'failed', error: 'Replicate finished, but sent back no video.' };
      return { status: 'done', progress: 100, video: { url: httpsOnly(out, allowHttp), headers: {} } };
    },
  };
}

/** Downloads a finished clip, up to maxBytes, checking it looks like a video. Returns a Buffer. */
export async function download(video, { fetch: doFetch = fetch, maxBytes = 300 * 1048576 } = {}) {
  let res;
  try { res = await doFetch(video.url, { headers: video.headers ?? {}, signal: AbortSignal.timeout(5 * 60e3) }); } catch (e) { throw new ProviderError(`Couldn't download the clip: ${e.message}`); }
  if (!res.ok) throw new ProviderError(`Couldn't download the clip (HTTP ${res.status}).`);
  const chunks = [];
  let size = 0;
  for await (const c of res.body) { size += c.length; if (size > maxBytes) throw new ProviderError('The clip is bigger than Offhand keeps.'); chunks.push(Buffer.from(c)); }
  const buf = Buffer.concat(chunks);
  const isMp4 = buf.length > 12 && buf.toString('latin1', 4, 8) === 'ftyp';
  const isWebm = buf.length > 4 && buf.readUInt32BE(0) === 0x1a45dfa3;
  if (!isMp4 && !isWebm) throw new ProviderError('The video service sent back something that isn\'t a video.');
  return { data: buf, ext: isMp4 ? 'mp4' : 'webm' };
}

/** The clip lengths and shapes a provider and model allow. */
export function limitsFor(provider, model, custom = {}) {
  const p = PROVIDERS[provider];
  if (!p) return null;
  const m = p.models.find((x) => x.id === model);
  if (m) return { lengths: m.lengths, aspects: m.aspects };
  if (!p.custom) return null;
  const lengths = Array.isArray(custom.lengths) && custom.lengths.length ? custom.lengths : p.lengths;
  return { lengths, aspects: p.aspects };
}
