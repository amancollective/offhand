// The Offhand studio. On the project's website (or with #demo) it runs as a demo
// with a made-up product: nothing is sent to a video service and nothing is saved.
import { makeScripts, totalSeconds } from '../lib/scripts.js';
import { checkClaims, KINDS } from '../lib/claims.js';

const $ = (id) => document.getElementById(id);
const ROOT = new URL('../', location.href);
const DEMO = location.hash === '#demo' || location.hostname.endsWith('github.io');
const BLOCKING = ['experience', 'person'];
const ASPECT_NAMES = { '9:16': 'Vertical 9:16', '1:1': 'Square 1:1', '16:9': 'Horizontal 16:9' };
let state = null;
let scripts = [];
let editingProduct = null;
let editingPresenter = null;
let pollTimer = null;

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
  return e;
}
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3800); }
const field = (f, n) => f.elements.namedItem(n);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const money = (n) => `$${n.toFixed(2)}`;

async function api(path, { method = 'GET', body, raw, headers = {} } = {}) {
  if (DEMO) return demoApi(path, method, body);
  const res = await fetch(new URL(`api${path}`, ROOT), { method, headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'X-Offhand': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || `Something went wrong (${res.status}).`); e.status = res.status; e.data = data; throw e; }
  return data;
}
const videoUrl = (ad, which, download) => (DEMO ? new URL(`demo/${which === 'final' ? 'final' : `clip-${(Number(which) % 3) + 1}`}.mp4`, ROOT).href : new URL(`api/ads/${ad.id}/${which === 'final' ? 'final' : `clips/${which}`}.mp4${download ? '?download' : ''}`, ROOT).href);

// ---------- sign-in and loading ----------
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').hidden = true;
  try { await api('/login', { method: 'POST', body: { password: $('login-password').value } }); $('login-password').value = ''; await load(); } catch (err) { $('login-error').textContent = err.message; $('login-error').hidden = false; }
});
$('logout').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); location.reload(); });

async function load() {
  try { state = await api('/state'); } catch (e) {
    if (e.status === 401) {
      $('studio').hidden = true; $('login').hidden = false;
      if (e.data?.passwordSet === false) $('login-lead').textContent = 'The studio only opens on the computer running Offhand until OFFHAND_PASSWORD is set.';
      return;
    }
    return toast(e.message);
  }
  $('login').hidden = true; $('studio').hidden = false;
  $('demo-note').hidden = !DEMO;
  $('logout').hidden = DEMO || !state.setup.passwordSet;
  const noKey = !state.models.some((m) => m.keySet);
  $('setup-note').hidden = !(noKey || !state.setup.ffmpeg);
  $('setup-note').textContent = noKey ? 'Add a key for a video service in Settings to start making videos.' : 'ffmpeg isn\'t installed on this server, so you can make and download clips but not join them into one video.';
  renderAll();
  showTab();
}
function renderAll() { renderUsage(); renderMakeControls(); renderAds(); renderProducts(); renderPresenters(); renderSettings(); }

// ---------- tabs ----------
const TABS = ['make', 'videos', 'products', 'presenters', 'settings'];
function showTab() {
  const t = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'make';
  for (const x of TABS) $(x).hidden = x !== t;
  for (const a of document.querySelectorAll('#tabs a')) a.classList.toggle('on', a.dataset.tab === t);
}
addEventListener('hashchange', showTab);

function renderUsage() {
  const u = state.usage;
  $('usage-text').textContent = `${u.seconds} of ${u.limit} seconds this month`;
  $('usage-bar').style.width = `${Math.min(100, u.limit ? (u.seconds / u.limit) * 100 : 100)}%`;
  $('usage').classList.toggle('full', u.seconds >= u.limit);
}

// ---------- make ----------
const modelKey = (m) => `${m.provider}|${m.model}`;
const currentModel = () => state.models.find((m) => modelKey(m) === $('make-model').value);
function fill(select, options, keep) {
  const prev = keep ?? select.value;
  select.replaceChildren(...options.map(([v, t]) => el('option', { value: v, text: t })));
  if (options.some(([v]) => v === prev)) select.value = prev;
}
function renderMakeControls() {
  fill($('make-product'), state.products.map((p) => [p.id, p.product]));
  fill($('make-presenter'), state.presenters.map((p) => [p.id, p.name]));
  fill($('make-model'), state.models.map((m) => [modelKey(m), `${m.label}${m.keySet ? '' : ' (no key yet)'}`]));
  renderAspects();
  const empty = !state.products.length ? 'Add a product first: what it is, who it\'s for and a few things worth knowing about it.' : !state.presenters.length ? 'Add a presenter first.' : !state.models.length ? 'Add a model in Settings first.' : '';
  $('make-empty').hidden = !empty;
  $('make-empty').replaceChildren(empty, empty ? ' ' : '', empty ? el('a', { href: !state.products.length ? '#products' : !state.presenters.length ? '#presenters' : '#settings', text: 'Go there' }) : '');
  $('write').disabled = Boolean(empty);
  const p = state.products.find((x) => x.id === $('make-product').value);
  $('use-image-row').hidden = !p?.image;
}
function renderAspects() {
  const m = currentModel();
  fill($('make-aspect'), (m?.aspects ?? ['9:16']).map((a) => [a, ASPECT_NAMES[a] ?? a]));
}
$('make-model').addEventListener('change', () => { renderAspects(); if (scripts.length) writeScripts(); });
$('make-product').addEventListener('change', () => { renderMakeControls(); scripts = []; $('scripts').replaceChildren(); });
$('make-form').addEventListener('submit', (e) => { e.preventDefault(); writeScripts(); });

async function writeScripts() {
  const m = currentModel();
  try {
    const r = await api('/scripts', { method: 'POST', body: { productId: $('make-product').value, provider: m?.provider, model: m?.model } });
    scripts = r.scripts.map((s) => ({ ...s, scenes: s.scenes.map((x) => ({ ...x })) }));
    renderScripts();
  } catch (e) { toast(e.message); }
}

function renderScripts() {
  const m = currentModel();
  const lengths = m?.lengths ?? [4, 8, 12];
  $('scripts').replaceChildren(...scripts.map((s, si) => {
    const card = el('article', { class: 'card script' });
    const draw = () => {
      const secs = totalSeconds(s.scenes);
      const flags = s.scenes.flatMap((sc, i) => checkClaims(sc.line).map((f) => ({ ...f, i })));
      card.replaceChildren(
        el('div', { class: 'angle', text: s.name }),
        el('div', { class: 'hook', text: s.scenes[0]?.line.split(/(?<=[.?!])\s/)[0] ?? '' }),
        ...s.scenes.map((sc, i) => el('div', { class: 'scene' },
          el('span', { class: 'num', text: `Clip ${i + 1}${sc.tooLong ? ': too long for one clip, shorten it' : ''}` }),
          el('textarea', { 'aria-label': `Clip ${i + 1} words`, value: sc.line, onchange: (e) => { sc.line = e.target.value.trim(); if (!sc.line) s.scenes.splice(i, 1); draw(); } }),
          el('select', { 'aria-label': `Clip ${i + 1} length`, onchange: (e) => { sc.seconds = Number(e.target.value); draw(); } }, ...lengths.map((n) => el('option', { value: String(n), text: `${n}s`, selected: n === sc.seconds }))))),
        ...flags.map((f) => el('p', { class: 'flag' }, el('b', { text: `${KINDS[f.kind]}, clip ${f.i + 1}: ` }), `"${f.match}". ${f.why}`)),
        el('div', { class: 'foot' },
          el('span', { class: 'cost' }, el('b', { text: `${secs}s` }), ` in ${plural(s.scenes.length, 'clip')}`, m?.costPerSecond != null ? ` · about ${money(secs * m.costPerSecond)} at your rate` : ''),
          el('button', { class: 'btn primary', type: 'button', disabled: !s.scenes.length || !m?.keySet, title: m?.keySet ? '' : 'Add a key for this service in Settings', onclick: (e) => makeAd(s, e.target, false) }, 'Make this video')));
    };
    draw();
    return card;
  }));
  if (!scripts.length) $('scripts').append(el('p', { class: 'card empty', text: 'Add a few more details to the product (who it\'s for, the problem it solves) to get more angles.' }));
}

async function makeAd(s, button, accept) {
  const m = currentModel();
  const f = $('make-form');
  button.disabled = true;
  try {
    await api('/ads', { method: 'POST', body: { productId: f.elements.productId.value, presenterId: f.elements.presenterId.value, provider: m.provider, model: m.model, aspect: f.elements.aspect.value, style: f.elements.style.value, useImage: f.elements.useImage.checked, angle: s.angle, name: `${state.products.find((p) => p.id === f.elements.productId.value)?.product}: ${s.name}`, scenes: s.scenes.map((x) => ({ line: x.line, seconds: x.seconds })), acceptWarnings: accept } });
    toast('Started. Clips usually take a few minutes.');
    await refresh();
    location.hash = '#videos';
  } catch (e) {
    if (e.status === 409) {
      const kinds = [...new Set(e.data.problems.flatMap((p) => p.problems.map((x) => KINDS[x.kind])))].join(' and ').toLowerCase();
      if (confirm(`Some lines were flagged (${kinds}). An AI presenter hasn't used your product and isn't a real person, so these can read as a fake testimonial.\n\nMake it anyway only if you've changed the wording or are sure it's fine, and label the ad as AI-generated.`)) return makeAd(s, button, true);
    } else toast(e.message);
  } finally { button.disabled = false; }
}

// ---------- videos ----------
function renderAds() {
  const making = state.ads.filter((a) => a.status === 'making').length;
  $('making-count').hidden = !making;
  $('making-count').textContent = String(making);
  $('videos-lead').textContent = state.ads.length ? `${plural(state.ads.length, 'video')}${making ? `, ${making} being made` : ''}. Clips are kept on this server; download the ones you use.` : 'Nothing yet. Write some scripts on the Make tab.';
  $('ads').replaceChildren(...state.ads.map(adCard));
  clearTimeout(pollTimer);
  if (making) pollTimer = setTimeout(refresh, DEMO ? 1500 : 6000);
}
function adCard(a) {
  const label = { making: 'Being made', ready: 'Ready', 'needs-attention': 'Needs a look' }[a.status];
  const join = el('div', { class: 'join' });
  if (a.status === 'ready' && (state.setup.ffmpeg || DEMO)) {
    const cap = el('input', { type: 'checkbox', checked: true });
    const lab = el('input', { type: 'checkbox', checked: true });
    const note = el('span', { class: 'hint', hidden: true, text: 'Most ad platforms ask you to label AI-generated people. If you turn this off, use the platform\'s own AI label.' });
    lab.addEventListener('change', () => { note.hidden = lab.checked; });
    join.append(el('label', { class: 'check' }, cap, el('span', { text: 'Captions' })), el('label', { class: 'check' }, lab, el('span', { text: `"${state.labelText}" label` })),
      el('button', { class: 'btn spark', type: 'button', onclick: async (e) => { e.target.disabled = true; e.target.textContent = 'Joining…'; try { await api(`/ads/${a.id}/join`, { method: 'POST', body: { captions: cap.checked, label: lab.checked } }); await refresh(); } catch (err) { toast(err.message); e.target.disabled = false; e.target.textContent = a.final ? 'Join again' : 'Join into one video'; } } }, a.final ? 'Join again' : 'Join into one video'), note);
  }
  return el('article', { class: 'card ad' },
    el('div', { class: 'ad-head' },
      el('div', {}, el('h2', { text: a.name }), el('div', { class: 'meta', text: `${a.modelLabel} · ${ASPECT_NAMES[a.aspect] ?? a.aspect} · ${a.seconds}s${a.costPerSecond != null ? ` · about ${money(a.seconds * a.costPerSecond)}` : ''}` })),
      el('div', { class: 'row' }, el('span', { class: `status ${a.status}`, text: label }), el('button', { class: 'btn small danger', type: 'button', onclick: async () => { if (!confirm('Delete this video and its clips?')) return; await api(`/ads/${a.id}`, { method: 'DELETE' }); refresh(); } }, 'Delete'))),
    a.final ? el('div', { class: 'final' },
      el('video', { src: videoUrl(a, 'final'), controls: true, playsinline: true, preload: 'metadata' }),
      el('div', { class: 'row' }, el('div', {}, el('h3', { text: 'The finished video' }), el('p', { class: 'hint', text: `${Math.round(a.final.seconds)} seconds${a.final.captions ? ', with captions' : ''}${a.final.label ? `, labelled "${state.labelText}"` : ', no label'}.` }),
        el('div', { class: 'row' }, el('a', { class: 'btn primary', href: videoUrl(a, 'final', true), download: '' }, 'Download'), DEMO ? null : el('a', { class: 'btn', href: new URL(`api/ads/${a.id}/captions.srt`, ROOT).href }, 'Captions (.srt)'))))) : null,
    el('div', { class: 'clips' }, ...a.clips.map((c) => el('div', { class: 'clip' },
      c.status === 'done' ? el('video', { src: videoUrl(a, c.index), controls: true, playsinline: true, preload: 'metadata' }) : el('div', { class: 'ph', text: c.status === 'failed' ? 'Failed' : `${c.progress || 0}%` }),
      el('div', { class: 'line', text: a.scenes[c.index]?.line }),
      c.status === 'running' || c.status === 'queued' || c.status === 'downloading' ? el('div', { class: 'bar' }, (() => { const s = el('span'); s.style.width = `${Math.max(4, c.progress || 0)}%`; return s; })()) : null,
      c.error && c.status === 'failed' ? el('div', { class: 'err', text: c.error }) : null,
      el('div', { class: 'row' },
        el('span', { class: 'mute mono', text: `${c.seconds}s` }),
        c.status === 'done' ? el('a', { class: 'btn small', href: videoUrl(a, c.index, true), download: '' }, 'Download') : null,
        c.status === 'done' || c.status === 'failed' ? el('button', { class: 'btn small', type: 'button', onclick: async () => { if (!confirm(`Make clip ${c.index + 1} again? It counts ${c.seconds} seconds toward this month.`)) return; try { await api(`/ads/${a.id}/clips/${c.index}/redo`, { method: 'POST' }); refresh(); } catch (e) { toast(e.message); } } }, 'Make again') : null)))),
    join);
}
async function refresh() { try { state = await api('/state'); renderUsage(); renderAds(); } catch (e) { toast(e.message); } }

// ---------- products ----------
function renderProducts() {
  $('product-list').replaceChildren(...state.products.map((p) => el('button', { class: `item${editingProduct?.id === p.id ? ' on' : ''}`, type: 'button', onclick: () => editProduct(p) }, el('b', { text: p.product }), el('span', { text: p.what }))));
  if (!state.products.length) $('product-list').append(el('p', { class: 'mute', text: 'No products yet.' }));
}
function editProduct(p) {
  editingProduct = p;
  const f = $('product-form');
  f.hidden = false; f.reset();
  $('product-title').textContent = p ? p.product : 'New product';
  $('product-error').hidden = true;
  if (p) for (const k of ['product', 'category', 'what', 'audience', 'problem', 'offer', 'cta', 'url', 'language']) field(f, k).value = p[k] ?? '';
  if (p) field(f, 'points').value = p.points.join('\n');
  $('product-delete').hidden = !p;
  $('photo-box').hidden = !p;
  $('photo-img').hidden = !p?.image;
  $('photo-remove').hidden = !p?.image;
  if (p?.image) $('photo-img').src = DEMO ? new URL('demo/product.png', ROOT).href : new URL(`api/products/${p.id}/image?v=${encodeURIComponent(p.image.at)}`, ROOT).href;
  renderProducts();
  f.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
$('new-product').addEventListener('click', () => editProduct(null));
$('product-cancel').addEventListener('click', () => { editingProduct = null; $('product-form').hidden = true; renderProducts(); });
$('product-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = Object.fromEntries(['product', 'category', 'what', 'audience', 'problem', 'offer', 'cta', 'url', 'language'].map((k) => [k, field(f, k).value]));
  body.points = field(f, 'points').value.split('\n');
  try {
    const r = editingProduct ? await api(`/products/${editingProduct.id}`, { method: 'PUT', body }) : await api('/products', { method: 'POST', body });
    state = await api('/state');
    renderAll();
    editProduct(state.products.find((p) => p.id === r.product.id));
    toast('Saved.');
  } catch (err) { $('product-error').textContent = err.message; $('product-error').hidden = false; }
});
$('product-delete').addEventListener('click', async () => {
  if (!confirm(`Delete ${editingProduct.product}? Videos already made stay.`)) return;
  await api(`/products/${editingProduct.id}`, { method: 'DELETE' });
  editingProduct = null; $('product-form').hidden = true; await load();
});
$('photo-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || !editingProduct) return;
  if (DEMO) return toast('In the demo, photos aren\'t uploaded.');
  try {
    await api(`/products/${editingProduct.id}/image`, { method: 'PUT', raw: file, headers: { 'X-Filename': encodeURIComponent(file.name), 'Content-Type': file.type || 'application/octet-stream' } });
    state = await api('/state'); renderAll(); editProduct(state.products.find((p) => p.id === editingProduct.id));
  } catch (err) { toast(err.message); }
});
$('photo-remove').addEventListener('click', async () => { await api(`/products/${editingProduct.id}/image`, { method: 'DELETE' }); state = await api('/state'); renderAll(); editProduct(state.products.find((p) => p.id === editingProduct.id)); });

// ---------- presenters ----------
function renderPresenters() {
  $('presenter-list').replaceChildren(...state.presenters.map((p) => el('button', { class: `item${editingPresenter?.id === p.id ? ' on' : ''}`, type: 'button', onclick: () => editPresenter(p) }, el('b', { text: p.name }), el('span', { text: p.description }))));
  if (!state.presenters.length) $('presenter-list').append(el('p', { class: 'mute', text: 'No presenters yet.' }));
}
function editPresenter(p) {
  editingPresenter = p;
  const f = $('presenter-form');
  f.hidden = false; f.reset();
  $('presenter-title').textContent = p ? p.name : 'New presenter';
  $('presenter-error').hidden = true;
  if (p) for (const k of ['name', 'description', 'voice', 'setting']) field(f, k).value = p[k] ?? '';
  $('presenter-delete').hidden = !p;
  checkPresenterWords();
  renderPresenters();
}
function checkPresenterWords() {
  const flags = checkClaims(field($('presenter-form'), 'description').value).filter((x) => x.kind === 'person');
  $('presenter-warn').hidden = !flags.length;
  $('presenter-warn').textContent = flags.length ? `"${flags[0].match}": ${flags[0].why}` : '';
}
field($('presenter-form'), 'description').addEventListener('input', checkPresenterWords);
$('new-presenter').addEventListener('click', () => editPresenter(null));
$('presenter-cancel').addEventListener('click', () => { editingPresenter = null; $('presenter-form').hidden = true; renderPresenters(); });
$('presenter-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(['name', 'description', 'voice', 'setting'].map((k) => [k, field(e.target, k).value]));
  try {
    const r = editingPresenter ? await api(`/presenters/${editingPresenter.id}`, { method: 'PUT', body }) : await api('/presenters', { method: 'POST', body });
    state = await api('/state'); renderAll(); editPresenter(state.presenters.find((p) => p.id === r.presenter.id)); toast('Saved.');
  } catch (err) { $('presenter-error').textContent = err.message; $('presenter-error').hidden = false; }
});
$('presenter-delete').addEventListener('click', async () => { if (!confirm(`Delete ${editingPresenter.name}?`)) return; await api(`/presenters/${editingPresenter.id}`, { method: 'DELETE' }); editingPresenter = null; $('presenter-form').hidden = true; await load(); });

// ---------- settings ----------
let modelRows = [];
function renderSettings() {
  const f = $('settings-form');
  field(f, 'monthlyLimitSeconds').value = state.usage.limit;
  field(f, 'labelText').value = state.labelText;
  $('keys').replaceChildren(...Object.entries(state.providers).map(([k, p]) => {
    const input = el('input', { type: 'password', name: `key-${k}`, autocomplete: 'off', placeholder: p.keySet ? 'Saved. Type a new key to replace it.' : p.keyHelp, disabled: p.keyFromEnv });
    return el('div', { class: 'key' }, el('b', { text: p.name }), input,
      p.keySet && !p.keyFromEnv ? el('button', { class: 'btn small danger', type: 'button', onclick: async () => { if (!confirm(`Remove your ${p.name} key from Offhand?`)) return; await api('/settings', { method: 'PUT', body: { keys: { [k]: null } } }); await load(); } }, 'Remove') : el('span'),
      el('span', { class: 'state', text: p.keyFromEnv ? `Set on the server (ends in ${p.keyEnds}).` : p.keySet ? `Saved, ends in ${p.keyEnds}.` : 'No key yet.' }));
  }));
  modelRows = state.models.map((m) => ({ provider: m.provider, model: m.model, label: m.label, costPerSecond: m.costPerSecond ?? '', lengths: m.lengths?.join(', ') ?? '', extra: Object.keys(m.extra ?? {}).length ? JSON.stringify(m.extra) : '' }));
  drawModels();
}
function drawModels() {
  $('models').replaceChildren(...modelRows.map((r, i) => {
    const p = state.providers[r.provider];
    const set = (k) => (e) => { r[k] = e.target.value; if (k === 'provider') { r.model = state.providers[r.provider].models[0] ?? ''; drawModels(); } };
    const modelInput = p.custom ? el('input', { value: r.model, placeholder: p.example, oninput: set('model') }) : el('select', { onchange: set('model') }, ...p.models.map((x) => el('option', { value: x, text: x, selected: x === r.model })));
    return el('div', { class: 'model' },
      el('label', {}, 'Service', el('select', { onchange: set('provider') }, ...Object.entries(state.providers).map(([k, x]) => el('option', { value: k, text: x.name, selected: k === r.provider })))),
      el('label', {}, 'Model', modelInput),
      el('label', {}, 'Name in Offhand', el('input', { value: r.label, oninput: set('label') })),
      el('label', {}, 'Lengths (s)', p.custom ? el('input', { value: r.lengths, placeholder: '5, 10', oninput: set('lengths') }) : el('input', { value: '4, 8, 12', disabled: true })),
      el('label', {}, 'Cost per second', el('input', { value: r.costPerSecond, inputmode: 'decimal', placeholder: 'optional', oninput: set('costPerSecond') })),
      el('button', { class: 'btn small danger', type: 'button', onclick: () => { modelRows.splice(i, 1); drawModels(); } }, 'Remove'),
      p.custom ? el('label', { class: 'extra' }, 'Extra settings for this model (JSON, optional)', el('input', { class: 'mono', value: r.extra, placeholder: '{"generate_audio": true}', oninput: set('extra') })) : null);
  }));
}
$('add-model').addEventListener('click', () => { modelRows.push({ provider: 'fal', model: '', label: '', costPerSecond: '', lengths: '', extra: '' }); drawModels(); });
$('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  $('settings-error').hidden = true;
  const keys = Object.fromEntries(Object.keys(state.providers).map((k) => [k, field(f, `key-${k}`).value]));
  try {
    await api('/settings', { method: 'PUT', body: { keys, models: modelRows, monthlyLimitSeconds: Number(field(f, 'monthlyLimitSeconds').value), labelText: field(f, 'labelText').value } });
    toast('Settings saved.');
    await load();
  } catch (err) { $('settings-error').textContent = err.message; $('settings-error').hidden = false; }
});

// ---------- demo ----------
let demo = null;
function demoState() {
  const product = { id: 'p1', product: 'Dewdrop Serum', category: 'face serum', what: 'keeps dry skin hydrated all day', audience: 'people with dry skin', problem: 'your skin feels tight by lunch', points: ['It has hyaluronic acid and squalane', 'It sinks in in under a minute', 'A bottle lasts about two months'], offer: '20% off your first bottle this week', cta: 'Tap the link to try it.', url: '', language: 'English', image: { name: 'serum.png', type: 'image/png', at: '2027-03-01' } };
  const presenters = [
    { id: 'm1', name: 'Maya', description: 'A woman in her late twenties with curly dark hair, casual knit sweater, warm and upbeat', voice: 'friendly, relaxed', setting: 'a bright apartment kitchen' },
    { id: 'm2', name: 'Theo', description: 'A man in his early thirties with short hair and a light beard, plain t-shirt, calm and direct', voice: 'calm, conversational', setting: 'a home office with plants' },
  ];
  const scenes = [{ line: 'If your skin feels tight by lunch, watch this. Dewdrop Serum keeps dry skin hydrated all day.', seconds: 8 }, { line: 'It has hyaluronic acid and squalane. It sinks in in under a minute.', seconds: 8 }, { line: 'Tap the link to try it.', seconds: 4 }];
  return {
    products: [product], presenters,
    models: [{ provider: 'openai', model: 'sora-2', label: 'Sora 2', costPerSecond: 0.1, lengths: [4, 8, 12], aspects: ['9:16', '16:9'], keySet: true, extra: {} }, { provider: 'fal', model: 'fal-ai/veo3/fast', label: 'Veo 3 Fast on fal', costPerSecond: null, lengths: [8], aspects: ['9:16', '1:1', '16:9'], keySet: true, extra: { generate_audio: true } }],
    providers: { openai: { name: 'OpenAI', keyHelp: '', custom: false, models: ['sora-2', 'sora-2-pro'], keySet: true, keyFromEnv: false, keyEnds: 'demo' }, fal: { name: 'fal', keyHelp: '', custom: true, example: 'fal-ai/veo3/fast', models: [], keySet: true, keyFromEnv: false, keyEnds: 'demo' }, replicate: { name: 'Replicate', keyHelp: 'A Replicate API token.', custom: true, example: 'google/veo-3-fast', models: [], keySet: false, keyFromEnv: false, keyEnds: '' } },
    ads: [{ id: 'a1', name: 'Dewdrop Serum: Problem first', status: 'ready', modelLabel: 'Sora 2', aspect: '9:16', seconds: 20, costPerSecond: 0.1, scenes, final: { seconds: 20, captions: true, label: true }, clips: scenes.map((s, i) => ({ index: i, seconds: s.seconds, status: 'done', progress: 100 })) }],
    usage: { month: '2027-03', seconds: 20, limit: 120 }, labelText: 'AI-generated', setup: { passwordSet: false, ffmpeg: true },
  };
}
async function demoApi(path, method, body) {
  demo ??= demoState();
  const copy = () => JSON.parse(JSON.stringify(demo));
  if (path === '/state') return copy();
  if (path === '/scripts') {
    const p = demo.products.find((x) => x.id === body.productId);
    const m = demo.models.find((x) => x.provider === body.provider && x.model === body.model);
    return { scripts: makeScripts(p, { lengths: m?.lengths }) };
  }
  if (path === '/ads' && method === 'POST') {
    const flagged = body.scenes.some((s) => checkClaims(s.line).some((x) => BLOCKING.includes(x.kind)));
    if (flagged && !body.acceptWarnings) { const e = new Error('Flagged'); e.status = 409; e.data = { problems: body.scenes.map((s) => ({ line: s.line, problems: checkClaims(s.line) })).filter((x) => x.problems.length) }; throw e; }
    const secs = totalSeconds(body.scenes);
    if (demo.usage.seconds + secs > demo.usage.limit) throw new Error(`This video is ${secs} seconds, and ${demo.usage.seconds} of your ${demo.usage.limit} seconds this month are used.`);
    demo.usage.seconds += secs;
    const m = demo.models.find((x) => x.provider === body.provider && x.model === body.model);
    const ad = { id: `a${Date.now()}`, name: body.name, status: 'making', modelLabel: m.label, aspect: body.aspect, seconds: secs, costPerSecond: m.costPerSecond, scenes: body.scenes, final: null, clips: body.scenes.map((s, i) => ({ index: i, seconds: s.seconds, status: 'running', progress: 5 })) };
    demo.ads.unshift(ad);
    const step = () => {
      for (const c of ad.clips) { c.progress = Math.min(100, c.progress + 20 + Math.round(Math.random() * 20)); if (c.progress >= 100) c.status = 'done'; }
      if (ad.clips.every((c) => c.status === 'done')) ad.status = 'ready'; else setTimeout(step, 1200);
    };
    setTimeout(step, 1200);
    return { ad };
  }
  let m;
  if ((m = /^\/ads\/(\w+)\/join$/.exec(path))) { const ad = demo.ads.find((a) => a.id === m[1]); ad.final = { seconds: ad.seconds, captions: body.captions, label: body.label }; return { ad }; }
  if ((m = /^\/ads\/(\w+)$/.exec(path)) && method === 'DELETE') { demo.ads = demo.ads.filter((a) => a.id !== m[1]); return { ok: true }; }
  if (/\/redo$/.test(path)) throw new Error('In the demo, clips can\'t be made again.');
  if (path === '/products' && method === 'POST') { const p = { id: `p${Date.now()}`, ...body, points: body.points.filter(Boolean), image: null }; if (!p.product || !p.what || p.points.length < 2) throw new Error('Give it a name, what it does and at least two things worth knowing.'); demo.products.push(p); return { product: p }; }
  if ((m = /^\/products\/(\w+)$/.exec(path))) { const p = demo.products.find((x) => x.id === m[1]); if (method === 'DELETE') { demo.products = demo.products.filter((x) => x !== p); return { ok: true }; } Object.assign(p, body, { points: body.points.filter(Boolean) }); return { product: p }; }
  if (path === '/presenters' && method === 'POST') { const p = { id: `m${Date.now()}`, ...body }; demo.presenters.push(p); return { presenter: p }; }
  if ((m = /^\/presenters\/(\w+)$/.exec(path))) { const p = demo.presenters.find((x) => x.id === m[1]); if (method === 'DELETE') { demo.presenters = demo.presenters.filter((x) => x !== p); return { ok: true }; } Object.assign(p, body); return { presenter: p }; }
  if (path === '/settings') { if (body.monthlyLimitSeconds != null) demo.usage.limit = body.monthlyLimitSeconds; if (body.labelText) demo.labelText = body.labelText; toast('In the demo, keys and models aren\'t saved.'); return { ok: true }; }
  throw new Error('That isn\'t part of the demo.');
}

load();
