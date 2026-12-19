// Turns a product brief into hooks and short scripts, split into scenes.
// Runs on the server and in the browser, so it uses nothing from Node.
//
// Every script is written for a presenter talking about the product, not as a
// made-up customer: an AI presenter has never used anything, so lines like
// "I tried this for a week" would be a fake testimonial.

const clean = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const lower1 = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);
const upper1 = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const stop = (s) => (s && !/[.!?]$/.test(s) ? `${s}.` : s);
const bare = (s) => String(s ?? '').replace(/[.!?]+$/, '');

/** Checks and tidies a brief. Throws an Error with a plain message when something needed is missing. */
export function checkBrief(input = {}) {
  const b = {
    product: clean(input.product, 80),
    category: clean(input.category, 60),
    what: clean(input.what, 240).replace(new RegExp('^' + clean(input.product, 80).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+', 'i'), ''),
    audience: clean(input.audience, 120),
    problem: clean(input.problem, 160),
    points: (Array.isArray(input.points) ? input.points : String(input.points ?? '').split('\n')).map((p) => clean(p, 160)).filter(Boolean).slice(0, 5),
    offer: clean(input.offer, 120),
    cta: clean(input.cta, 100) || 'Tap the link to take a look.',
    url: clean(input.url, 300),
    language: clean(input.language, 30) || 'English',
  };
  if (!b.product) throw new Error('Give the product a name.');
  if (!b.what) throw new Error('Say in a sentence what the product does.');
  if (b.points.length < 2) throw new Error('Add at least two things worth knowing about the product, one per line.');
  if (b.url && !/^https?:\/\//i.test(b.url)) throw new Error('The product link should start with https://');
  return b;
}

/** The angles Offhand writes. Each gets the brief and returns a hook and the lines that follow it. */
export const ANGLES = [
  { id: 'problem', name: 'Problem first', needs: ['problem'],
    write: (b) => ({ hook: `If ${lower1(bare(b.problem))}, watch this.`, lines: [stop(`${b.product} ${lower1(bare(b.what))}`), stop(b.points[0]), stop(b.points[1])] }) },
  { id: 'reasons', name: 'Three reasons',
    write: (b) => ({ hook: `${Math.min(3, b.points.length)} things to know about ${b.product}.`, lines: b.points.slice(0, 3).map((p, i) => stop(`${['One', 'Two', 'Three'][i]}: ${lower1(bare(p))}`)) }) },
  { id: 'stop', name: 'Stop scrolling', needs: ['audience'],
    write: (b) => ({ hook: `Stop scrolling if you're ${lower1(bare(b.audience)).replace(/^(people|anyone|someone) (who|with)/, (m, a, w) => (w === 'who' ? 'someone who' : 'someone with'))}.`, lines: [stop(`This is ${b.product}. It ${lower1(bare(b.what)).replace(/^(it )?/, '')}`), stop(b.points[0])] }) },
  { id: 'question', name: 'Question', needs: ['problem'],
    write: (b) => ({ hook: `Ever notice ${lower1(bare(b.problem))}?`, lines: [stop(`That's what ${b.product} is for`), stop(b.points[0]), stop(b.points[1])] }) },
  { id: 'demo', name: 'How it works',
    write: (b) => ({ hook: `Here's how ${b.product} works.`, lines: [stop(`It ${lower1(bare(b.what)).replace(/^it /, '')}`), ...b.points.slice(0, 2).map(stop)] }) },
  { id: 'before', name: 'Before you buy', needs: ['category'],
    write: (b) => ({ hook: `Before you buy another ${lower1(bare(b.category))}, look at this.`, lines: [stop(`${b.product} ${lower1(bare(b.what))}`), stop(b.points[0]), stop(b.points[1])] }) },
  { id: 'pov', name: 'POV', needs: ['audience'],
    write: (b) => ({ hook: `POV: you're ${lower1(bare(b.audience)).replace(/^(people|anyone) /, 'someone ')}, and you just found ${b.product}.`, lines: [stop(b.points[0]), stop(b.points[1])] }) },
  { id: 'nobody', name: 'Nobody mentions',
    write: (b) => ({ hook: `Nobody mentions this about ${b.product}.`, lines: [stop(b.points[b.points.length - 1]), stop(b.points[0])] }) },
  { id: 'offer', name: 'Offer', needs: ['offer'],
    write: (b) => ({ hook: stop(b.offer), lines: [stop(`Here's why ${b.product} is worth a look`), stop(b.points[0]), stop(b.points[1])] }) },
  { id: 'quick', name: 'In ten seconds',
    write: (b) => ({ hook: `${b.product} in ten seconds.`, lines: [stop(`It ${lower1(bare(b.what)).replace(/^it /, '')}`), stop(b.points[0])] }) },
];

/** Roughly how long a line takes to say, at about two and a half words a second. */
export function speakingSeconds(text) {
  const words = String(text ?? '').split(/\s+/).filter(Boolean).length;
  return Math.max(1.5, words / 2.5);
}

/**
 * Groups lines into scenes that fit the clip lengths a model can make.
 * lengths: the clip lengths allowed, like [4, 8, 12]. Each scene gets the
 * shortest allowed length its lines fit into; a line too long for any clip
 * gets the longest one and a warning.
 */
export function planScenes(lines, lengths = [4, 8, 12]) {
  const sizes = [...new Set(lengths.map(Number).filter((n) => n > 0))].sort((a, b) => a - b);
  const max = sizes.at(-1);
  const scenes = [];
  let cur = null;
  for (const line of lines.filter(Boolean)) {
    const need = speakingSeconds(line) + 0.5;
    if (cur && speakingSeconds(cur.lines.join(' ')) + need <= max && cur.lines.length < 2) { cur.lines.push(line); continue; }
    cur = { lines: [line] };
    scenes.push(cur);
  }
  return scenes.map((s, i) => {
    const need = speakingSeconds(s.lines.join(' ')) + 0.5;
    const seconds = sizes.find((n) => n >= need) ?? max;
    return { line: s.lines.join(' '), seconds, tooLong: need > max, shot: i === 0 ? 'hook' : 'talk' };
  });
}

/** Writes a script for every angle the brief has what it needs for. */
export function makeScripts(input, { lengths = [4, 8, 12], angles } = {}) {
  const b = checkBrief(input);
  const ids = angles?.length ? angles : ANGLES.map((a) => a.id);
  const out = [];
  for (const a of ANGLES) {
    if (!ids.includes(a.id)) continue;
    if ((a.needs ?? []).some((k) => !b[k])) continue;
    const { hook, lines } = a.write(b);
    const all = [hook, ...lines.filter(Boolean), stop(b.cta)];
    out.push({ angle: a.id, name: a.name, hook, lines: all, scenes: planScenes(all, lengths) });
  }
  return out;
}

/** Total length of a list of scenes, in seconds. */
export const totalSeconds = (scenes) => scenes.reduce((n, s) => n + Number(s.seconds || 0), 0);
