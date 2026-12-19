// Offhand's data, kept in the data folder:
//   config.json      settings: API keys you entered, your models, the monthly limit
//   studio.json      products, presenters, ads and their clips
//   images/          product photos
//   videos/          finished clips and joined ads
// config.json holds your API keys, so it's written readable by its owner only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { checkBrief } from './scripts.js';
import { PROVIDERS, limitsFor } from './providers.js';

export class InputError extends Error {}
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const id = () => crypto.randomBytes(6).toString('hex');

function writeJson(file, data, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

export const DEFAULT_MODELS = [
  { provider: 'openai', model: 'sora-2', label: 'Sora 2', costPerSecond: null, lengths: null, extra: {} },
];

export class Store {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir;
    this.now = now;
    this.imagesDir = path.join(dir, 'images');
    this.videosDir = path.join(dir, 'videos');
    fs.mkdirSync(this.imagesDir, { recursive: true });
    fs.mkdirSync(this.videosDir, { recursive: true });
    this.configFile = path.join(dir, 'config.json');
    this.dataFile = path.join(dir, 'studio.json');
    const c = readJson(this.configFile, {});
    this.config = { keys: {}, models: DEFAULT_MODELS, monthlyLimitSeconds: 120, labelText: 'AI-generated', usage: { month: '', seconds: 0 }, ...c };
    const d = readJson(this.dataFile, {});
    this.products = d.products ?? [];
    this.presenters = d.presenters ?? [
      { id: id(), name: 'Maya', description: 'A woman in her late twenties with curly dark hair, casual knit sweater, warm and upbeat', voice: 'friendly, relaxed', setting: 'a bright apartment kitchen', createdAt: this.iso() },
      { id: id(), name: 'Theo', description: 'A man in his early thirties with short hair and a light beard, plain t-shirt, calm and direct', voice: 'calm, conversational', setting: 'a home office with plants', createdAt: this.iso() },
    ];
    this.ads = d.ads ?? [];
    this.clips = d.clips ?? [];
  }
  iso() { return new Date(this.now()).toISOString(); }
  month() { return this.iso().slice(0, 7); }
  saveConfig() { writeJson(this.configFile, this.config, 0o600); }
  save() { writeJson(this.dataFile, { products: this.products, presenters: this.presenters, ads: this.ads, clips: this.clips }); }

  // ----- settings -----
  /** keys: {openai: 'sk-...'} sets a key, '' leaves it, null removes it. */
  setSettings(input = {}) {
    if (input.keys && typeof input.keys === 'object') {
      for (const p of Object.keys(PROVIDERS)) {
        const v = input.keys[p];
        if (v === null) delete this.config.keys[p];
        else if (typeof v === 'string' && v.trim()) {
          if (v.trim().length > 300 || /\s/.test(v.trim())) throw new InputError(`That doesn't look like a ${PROVIDERS[p].name} key.`);
          this.config.keys[p] = v.trim();
        }
      }
    }
    if (input.models !== undefined) {
      if (!Array.isArray(input.models) || input.models.length > 20) throw new InputError('Add up to 20 models.');
      this.config.models = input.models.map((m) => {
        const provider = text(m.provider, 20);
        const p = PROVIDERS[provider];
        if (!p) throw new InputError(`Offhand doesn't know the video service "${provider}".`);
        const model = text(m.model, 120);
        if (!model) throw new InputError(`Give the ${p.name} model's name.`);
        if (!p.custom && !p.models.some((x) => x.id === model)) throw new InputError(`${p.name} models Offhand knows are ${p.models.map((x) => x.id).join(' and ')}.`);
        const cost = m.costPerSecond === '' || m.costPerSecond == null ? null : Number(m.costPerSecond);
        if (cost !== null && !(cost >= 0 && cost < 100)) throw new InputError('Cost per second should be a number, like 0.10.');
        let lengths = null;
        if (p.custom && m.lengths != null && m.lengths !== '') {
          lengths = (Array.isArray(m.lengths) ? m.lengths : String(m.lengths).split(/[,\s]+/)).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 60);
          if (!lengths.length) throw new InputError('Clip lengths should be whole seconds, like 5, 10.');
        }
        let extra = m.extra ?? {};
        if (typeof extra === 'string') {
          if (!extra.trim()) extra = {};
          else try { extra = JSON.parse(extra); } catch { throw new InputError(`The extra settings for ${model} aren't valid JSON.`); }
        }
        if (typeof extra !== 'object' || Array.isArray(extra) || JSON.stringify(extra).length > 4000) throw new InputError(`The extra settings for ${model} should be a JSON object, like {"resolution": "720p"}.`);
        for (const k of ['prompt', 'image', 'image_url']) delete extra[k];
        return { provider, model, label: text(m.label, 60) || model, costPerSecond: cost, lengths, extra };
      });
    }
    if (input.monthlyLimitSeconds !== undefined) {
      const n = Number(input.monthlyLimitSeconds);
      if (!(Number.isInteger(n) && n >= 0 && n <= 100000)) throw new InputError('The monthly limit should be a whole number of seconds.');
      this.config.monthlyLimitSeconds = n;
    }
    if (input.labelText !== undefined) this.config.labelText = text(input.labelText, 40) || 'AI-generated';
    this.saveConfig();
  }
  model(provider, model) { return this.config.models.find((m) => m.provider === provider && m.model === model) ?? null; }
  limits(m) { return limitsFor(m.provider, m.model, { lengths: m.lengths }); }

  // ----- monthly usage, in seconds of video asked for -----
  usage() {
    if (this.config.usage.month !== this.month()) this.config.usage = { month: this.month(), seconds: 0 };
    return this.config.usage;
  }
  canSpend(seconds) { const u = this.usage(); return u.seconds + seconds <= this.config.monthlyLimitSeconds; }
  spend(seconds) { this.usage().seconds += seconds; this.saveConfig(); }

  // ----- products -----
  product(pid) { return this.products.find((p) => p.id === pid) ?? null; }
  addProduct(input) {
    let b;
    try { b = checkBrief(input); } catch (e) { throw new InputError(e.message); }
    const p = { id: id(), ...b, image: null, createdAt: this.iso() };
    this.products.unshift(p);
    this.save();
    return p;
  }
  updateProduct(pid, input) {
    const p = this.product(pid);
    if (!p) return null;
    let b;
    try { b = checkBrief({ ...p, ...input }); } catch (e) { throw new InputError(e.message); }
    Object.assign(p, b);
    this.save();
    return p;
  }
  removeProduct(pid) {
    const p = this.product(pid);
    if (!p) return false;
    this.setImage(pid, null);
    this.products = this.products.filter((x) => x.id !== pid);
    this.save();
    return true;
  }
  imagePath(pid) { return path.join(this.imagesDir, pid); }
  setImage(pid, image) {
    const p = this.product(pid);
    if (!p) return null;
    if (!image) { fs.rmSync(this.imagePath(pid), { force: true }); p.image = null; } else {
      fs.writeFileSync(this.imagePath(pid), image.data);
      p.image = { name: image.name, type: image.type, size: image.data.length, at: this.iso() };
    }
    this.save();
    return p;
  }
  readImage(pid) {
    const p = this.product(pid);
    if (!p?.image || !fs.existsSync(this.imagePath(pid))) return null;
    return { ...p.image, data: fs.readFileSync(this.imagePath(pid)) };
  }

  // ----- presenters -----
  presenter(id_) { return this.presenters.find((p) => p.id === id_) ?? null; }
  checkPresenter(input) {
    const p = { name: text(input.name, 40), description: text(input.description, 400), voice: text(input.voice, 80), setting: text(input.setting, 160) };
    if (!p.name) throw new InputError('Give the presenter a name, just for you to tell them apart.');
    if (p.description.length < 10) throw new InputError('Describe how the presenter looks, like "a man in his forties with grey hair, denim shirt".');
    return p;
  }
  addPresenter(input) { const p = { id: id(), ...this.checkPresenter(input), createdAt: this.iso() }; this.presenters.push(p); this.save(); return p; }
  updatePresenter(pid, input) { const p = this.presenter(pid); if (!p) return null; Object.assign(p, this.checkPresenter({ ...p, ...input })); this.save(); return p; }
  removePresenter(pid) { const n = this.presenters.length; this.presenters = this.presenters.filter((p) => p.id !== pid); this.save(); return this.presenters.length < n; }

  // ----- ads and clips -----
  ad(aid) { return this.ads.find((a) => a.id === aid) ?? null; }
  clip(cid) { return this.clips.find((c) => c.id === cid) ?? null; }
  clipsOf(aid) { return this.clips.filter((c) => c.adId === aid).sort((a, b) => a.index - b.index); }
  videoPath(name) { return path.join(this.videosDir, name); }
  addAd(ad, prompts) {
    const a = { id: id(), ...ad, status: 'making', final: null, createdAt: this.iso() };
    this.ads.unshift(a);
    a.scenes.forEach((s, index) => this.clips.push({ id: id(), adId: a.id, index, provider: a.provider, model: a.model, seconds: s.seconds, aspect: a.aspect, prompt: prompts[index], useImage: Boolean(a.useImage && index === 0), status: 'queued', progress: 0, job: null, error: '', file: null, createdAt: this.iso() }));
    this.save();
    return a;
  }
  /** Sets an ad's status from its clips: making, ready (all done), or needs-attention (some failed). */
  refreshAd(a) {
    const cs = this.clipsOf(a.id);
    const before = a.status;
    if (cs.some((c) => c.status === 'queued' || c.status === 'running' || c.status === 'downloading')) a.status = 'making';
    else if (cs.every((c) => c.status === 'done')) a.status = 'ready';
    else a.status = 'needs-attention';
    return before !== a.status;
  }
  removeAd(aid) {
    const a = this.ad(aid);
    if (!a) return false;
    for (const c of this.clipsOf(aid)) if (c.file) fs.rmSync(this.videoPath(c.file), { force: true });
    if (a.final?.file) fs.rmSync(this.videoPath(a.final.file), { force: true });
    this.clips = this.clips.filter((c) => c.adId !== aid);
    this.ads = this.ads.filter((x) => x.id !== aid);
    this.save();
    return true;
  }
}
