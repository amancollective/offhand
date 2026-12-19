// Joins finished clips into one video with ffmpeg: same size and frame rate,
// captions from the script, and an "AI-generated" label.
// ffmpeg must be installed on the computer running Offhand (the Docker image includes it).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FONT = path.join(here, '..', 'assets', 'fonts', 'Figtree-ExtraBold.ttf');
export const SIZES = { '9:16': [720, 1280], '1:1': [720, 720], '16:9': [1280, 720] };

function run(cmd, args, { timeoutMs = 10 * 60e3 } = {}) {
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    let p;
    try { p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return reject(e); }
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(err.split('\n').filter(Boolean).slice(-3).join(' ') || `${cmd} stopped with code ${code}`)); });
  });
}

let available;
/** True if ffmpeg and ffprobe can be run. */
export async function hasFfmpeg(bin = 'ffmpeg') {
  if (available !== undefined) return available;
  try { await run(bin, ['-hide_banner', '-version'], { timeoutMs: 10e3 }); await run(bin.replace(/ffmpeg$/, 'ffprobe'), ['-version'], { timeoutMs: 10e3 }); available = true; } catch { available = false; }
  return available;
}

/** Length in seconds and whether the file has sound. */
export async function probe(file, bin = 'ffprobe') {
  const j = JSON.parse(await run(bin, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file], { timeoutMs: 30e3 }));
  return { seconds: Number(j.format?.duration) || 0, audio: (j.streams ?? []).some((s) => s.codec_type === 'audio') };
}

/** Splits a spoken line into caption chunks of a few words, timed across the clip. */
export function captionChunks(line, start, seconds, wordsPer = 5) {
  const words = String(line).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const chunks = [];
  for (let i = 0; i < words.length; i += wordsPer) chunks.push(words.slice(i, i + wordsPer).join(' '));
  const speak = Math.min(seconds, Math.max(1, words.length / 2.5));
  const each = speak / chunks.length;
  return chunks.map((text, i) => ({ text, start: +(start + i * each).toFixed(2), end: +(start + (i + 1) * each).toFixed(2) }));
}

/** Writes captions as an SRT file's text. */
export function toSrt(captions) {
  const t = (s) => {
    const ms = Math.round(s * 1000);
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  return captions.map((c, i) => `${i + 1}\n${t(c.start)} --> ${t(c.end)}\n${c.text}\n`).join('\n');
}

/** Captions for a set of clips: [{line, seconds}] in order, where seconds is the clip's real length. */
export function captionsFor(clips) {
  let at = 0;
  const all = [];
  for (const c of clips) { all.push(...captionChunks(c.line, at, c.seconds)); at += c.seconds; }
  return all;
}

const esc = (p) => p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

/**
 * Joins clips into out. clips: [{file, line}]. options: {aspect, captions, label, labelText, font}.
 * Returns {seconds, captions}.
 */
export async function join(clips, out, { aspect = '9:16', captions = true, label = true, labelText = 'AI-generated', font = process.env.OFFHAND_CAPTION_FONT || DEFAULT_FONT, bin = 'ffmpeg' } = {}) {
  if (!clips.length) throw new Error('There are no clips to join.');
  const [w, h] = SIZES[aspect] ?? SIZES['9:16'];
  const probeBin = bin.replace(/ffmpeg$/, 'ffprobe');
  const info = [];
  for (const c of clips) info.push({ ...c, ...(await probe(c.file, probeBin)) });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'offhand-'));
  try {
    const args = ['-hide_banner', '-y'];
    for (const c of info) args.push('-i', c.file);
    const chains = [];
    const concatIn = [];
    info.forEach((c, i) => {
      chains.push(`[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,fps=30,setsar=1,format=yuv420p[v${i}]`);
      if (c.audio) chains.push(`[${i}:a]aresample=44100,aformat=channel_layouts=stereo,apad,atrim=0:${c.seconds.toFixed(3)}[a${i}]`);
      else chains.push(`anullsrc=r=44100:cl=stereo,atrim=0:${c.seconds.toFixed(3)}[a${i}]`);
      concatIn.push(`[v${i}][a${i}]`);
    });
    chains.push(`${concatIn.join('')}concat=n=${info.length}:v=1:a=1[cv][ca]`);
    const caps = captionsFor(info.map((c) => ({ line: c.line ?? '', seconds: c.seconds })));
    const draws = [];
    const fontArg = `fontfile='${esc(font)}'`;
    if (captions) caps.forEach((c, i) => {
      const f = path.join(tmp, `c${i}.txt`);
      fs.writeFileSync(f, c.text);
      draws.push(`drawtext=${fontArg}:textfile='${esc(f)}':fontsize=${Math.round(w * 0.06)}:fontcolor=white:borderw=${Math.max(2, Math.round(w * 0.006))}:bordercolor=black:x=(w-text_w)/2:y=h*0.72:enable='between(t,${c.start},${c.end})'`);
    });
    if (label) {
      const f = path.join(tmp, 'label.txt');
      fs.writeFileSync(f, labelText);
      draws.push(`drawtext=${fontArg}:textfile='${esc(f)}':fontsize=${Math.round(w * 0.032)}:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=${Math.round(w * 0.012)}:x=${Math.round(w * 0.04)}:y=${Math.round(w * 0.05)}`);
    }
    chains.push(draws.length ? `[cv]${draws.join(',')}[ov]` : '[cv]null[ov]');
    const script = path.join(tmp, 'filter.txt');
    fs.writeFileSync(script, chains.join(';\n'));
    args.push('-filter_complex_script', script, '-map', '[ov]', '-map', '[ca]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out);
    await run(bin, args);
    return { seconds: info.reduce((n, c) => n + c.seconds, 0), captions: caps };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Fits a picture into width x height (padding with white) and returns it as PNG, for models that need an exact size. */
export async function fitImage(image, w, h, bin = 'ffmpeg') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'offhand-img-'));
  try {
    const inp = path.join(tmp, 'in');
    const out = path.join(tmp, 'out.png');
    fs.writeFileSync(inp, image.data);
    await run(bin, ['-hide_banner', '-loglevel', 'error', '-y', '-i', inp, '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=white`, '-frames:v', '1', out], { timeoutMs: 60e3 });
    return { name: 'product.png', type: 'image/png', data: fs.readFileSync(out) };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
