// Replays: a run is its seed plus the buttons pressed on every simulation step. The simulation
// is deterministic (seeded RNG, fixed step, bit-exact maths in dmath.js), so anyone can play the
// buttons back and get the same score, in any browser, with no server. A challenge link that
// carries its replay is therefore a proof, not a claim.
import { Sim } from './sim.js';
import { hashStr } from './rng.js';
import * as TUNE from './tune.js';

export const REPLAY_VERSION = 1;
const STICK = 8;                       // analog stick is fed to the sim in steps of 1/8
const VIEW_Q = 64;                     // view width is fed to the sim in steps of 1/64 unit
export const MAX_STEPS = 60 * 60 * 15; // 15 minutes; longer runs are not replayed
const MODES = ['s', 'd', 'e'];

const clampStick = (v) => Math.max(-STICK, Math.min(STICK, Math.round((Number(v) || 0) * STICK)));
// The live game feeds the simulation exactly what the recorder keeps.
export function quantize(inp) {
  return { mx: clampStick(inp.mx) / STICK, my: clampStick(inp.my) / STICK, jump: !!inp.jump, fire: !!inp.fire };
}
export const quantizeView = (w) => Math.max(1, Math.round(w * VIEW_Q)) / VIEW_Q;

function code(inp) { return ((clampStick(inp.mx) + STICK) * 17 + (clampStick(inp.my) + STICK)) * 4 + (inp.jump ? 2 : 0) + (inp.fire ? 1 : 0); }
function uncode(c) {
  const b = c & 3, s = c >> 2, my = (s % 17) - STICK, mx = Math.floor(s / 17) - STICK;
  return { mx: mx / STICK, my: my / STICK, jump: !!(b & 2), fire: !!(b & 1) };
}

// Everything about the rules a run was played under. A replay made under other rules (a new
// version of the game with retuned numbers or stages) is reported as such, never as a cheat.
export function rulesFingerprint(stage) {
  const tune = {};
  for (const k of Object.keys(TUNE).sort()) tune[k] = TUNE[k];
  return hashStr(JSON.stringify(stage) + JSON.stringify(tune) + REPLAY_VERSION);
}

export class Recorder {
  // head: { mode: 's' | 'd' | 'e', key, stage, opts: { pressure, tank, hearts, magnet, opened, viewW, autoFire } }
  constructor(head) {
    this.head = {
      mode: head.mode, key: String(head.key), rules: rulesFingerprint(head.stage),
      opts: { pressure: head.opts.pressure | 0, tank: head.opts.tank | 0, hearts: head.opts.hearts | 0, magnet: head.opts.magnet | 0,
        opened: (head.opts.opened || []).map((n) => n | 0), viewW: quantizeView(head.opts.viewW || 16), autoFire: !!head.opts.autoFire },
    };
    this.cur = { viewW: this.head.opts.viewW, autoFire: this.head.opts.autoFire };
    this.runs = [];                     // [code, count] pairs
    this.marks = [];                    // [step, kind, value] in the order they happened
    this.steps = 0;
    this.full = false;
  }
  set(kind, value) {
    if (this.cur[kind] === value) return;
    this.cur[kind] = value;
    this.marks.push([this.steps, kind, value]);
  }
  splash() { this.marks.push([this.steps, 'splash', 1]); }
  step(inp) {
    if (this.steps >= MAX_STEPS) { this.full = true; return; }
    const c = code(inp), last = this.runs[this.runs.length - 1];
    if (last && last[0] === c) last[1]++; else this.runs.push([c, 1]);
    this.steps++;
  }
  data() { return { head: this.head, runs: this.runs, marks: this.marks, steps: this.steps, ...(this.full ? { full: true } : {}) }; }
}

// ---- binary form ------------------------------------------------------------------------

function writer() {
  const b = [];
  return {
    u(n) { n = Math.floor(n); do { let x = n % 128; n = Math.floor(n / 128); if (n) x |= 128; b.push(x); } while (n); },
    bytes: () => Uint8Array.from(b),
  };
}
function reader(bytes) {
  let i = 0;
  return {
    u() {
      let n = 0, mul = 1, x;
      do { if (i >= bytes.length || mul > 4398046511104) throw new Error('replay: truncated'); x = bytes[i++]; n += (x & 127) * mul; mul *= 128; } while (x & 128);
      return n;
    },
    done: () => i === bytes.length,
  };
}
const MARK = ['viewW', 'autoFire', 'splash'];

export function packReplay(r) {
  const w = writer(), o = r.head.opts;
  w.u(REPLAY_VERSION); w.u(MODES.indexOf(r.head.mode));
  const key = r.head.key.replace(/[^0-9]/g, ''); w.u(key.length); for (const ch of key) w.u(+ch);
  w.u(r.head.rules >>> 0);
  w.u(o.pressure); w.u(o.tank); w.u(o.hearts); w.u(o.magnet); w.u(Math.round(o.viewW * VIEW_Q)); w.u(o.autoFire ? 1 : 0);
  w.u(o.opened.length); for (const n of o.opened) w.u(n);
  w.u(r.runs.length); for (const [c, n] of r.runs) { w.u(c); w.u(n); }
  w.u(r.marks.length);
  let prev = 0;
  for (const [at, kind, v] of r.marks) {
    w.u(at - prev); prev = at; w.u(MARK.indexOf(kind));
    w.u(kind === 'viewW' ? Math.round(v * VIEW_Q) : v ? 1 : 0);
  }
  return w.bytes();
}

export function unpackReplay(bytes, storyKey) {
  const r = reader(bytes);
  if (r.u() !== REPLAY_VERSION) throw new Error('replay: unknown version');
  const mode = MODES[r.u()];
  if (!mode) throw new Error('replay: bad mode');
  const klen = r.u(); if (klen > 10) throw new Error('replay: bad key');
  let key = ''; for (let i = 0; i < klen; i++) { const d = r.u(); if (d > 9) throw new Error('replay: bad key'); key += d; }
  if (mode === 's') key = storyKey || (key.length === 2 ? `${key[0]}-${key[1]}` : key);
  const rules = r.u();
  const opts = { pressure: r.u(), tank: r.u(), hearts: r.u(), magnet: r.u(), viewW: r.u() / VIEW_Q, autoFire: r.u() === 1, opened: [] };
  if (opts.hearts > 20 || opts.pressure > 20 || opts.tank > 20 || opts.magnet > 20 || opts.viewW < 4 || opts.viewW > 64) throw new Error('replay: bad loadout');
  const no = r.u(); if (no > 200) throw new Error('replay: bad cages');
  for (let i = 0; i < no; i++) opts.opened.push(r.u());
  const nr = r.u(); if (nr > MAX_STEPS) throw new Error('replay: too long');
  const runs = []; let steps = 0;
  for (let i = 0; i < nr; i++) {
    const c = r.u(), n = r.u();
    if (c >= 17 * 17 * 4 || n < 1) throw new Error('replay: bad input');
    steps += n; if (steps > MAX_STEPS) throw new Error('replay: too long');
    runs.push([c, n]);
  }
  const nm = r.u(); if (nm > MAX_STEPS) throw new Error('replay: too many marks');
  const marks = []; let at = 0;
  for (let i = 0; i < nm; i++) {
    at += r.u(); const kind = MARK[r.u()], v = r.u();
    if (!kind || at > steps) throw new Error('replay: bad mark');
    marks.push([at, kind, kind === 'viewW' ? v / VIEW_Q : kind === 'autoFire' ? v === 1 : 1]);
  }
  if (!r.done()) throw new Error('replay: trailing bytes');
  return { head: { mode, key, rules, opts }, runs, marks, steps };
}

// ---- text form (for links) ----------------------------------------------------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '') + (i + 2 < bytes.length ? B64[n & 63] : '');
  }
  return s;
}
function fromB64(str) {
  if (!/^[A-Za-z0-9_-]*$/.test(str) || str.length % 4 === 1) throw new Error('replay: bad text');
  const out = [];
  for (let i = 0; i < str.length; i += 4) {
    const c = [0, 1, 2, 3].map((j) => (i + j < str.length ? B64.indexOf(str[i + j]) : 0));
    const n = (c[0] << 18) | (c[1] << 12) | (c[2] << 6) | c[3];
    out.push((n >> 16) & 255);
    if (i + 2 < str.length) out.push((n >> 8) & 255);
    if (i + 3 < str.length) out.push(n & 255);
  }
  return Uint8Array.from(out);
}

async function pipe(bytes, stream) {
  const buf = await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(buf);
}
const canZip = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
const MAX_TEXT = 60000;

// "z" + deflate when the browser can compress, "r" + raw bytes otherwise
export async function replayToText(rec) {
  const raw = packReplay(rec);
  if (canZip()) {
    try { const z = await pipe(raw, new CompressionStream('deflate-raw')); if (z.length < raw.length) return 'z' + toB64(z); } catch (e) { /* fall through */ }
  }
  return 'r' + toB64(raw);
}
export async function replayFromText(text, storyKey) {
  if (typeof text !== 'string' || text.length < 2 || text.length > MAX_TEXT) throw new Error('replay: bad text');
  let bytes = fromB64(text.slice(1));
  if (text[0] === 'z') {
    if (!canZip()) throw new Error('replay: cannot unzip here');
    const stream = new DecompressionStream('deflate-raw');
    bytes = await pipe(bytes, stream);
    if (bytes.length > 400000) throw new Error('replay: too big');
  } else if (text[0] !== 'r') throw new Error('replay: bad text');
  return unpackReplay(bytes, storyKey);
}

// ---- playing a replay back --------------------------------------------------------------------

// What a finished run is worth. The live game and the verifier both use this.
export function finalScore(sim) {
  const st = sim.stage, win = sim.outcome === 'win';
  const timeBonus = win && sim.mode === 'story' ? Math.max(0, Math.round((st.par_seconds - sim.time) * 20)) : 0;
  const noKo = win && sim.mode === 'story' && sim.kos === 0 ? 1500 : 0;
  return { score: sim.score + timeBonus + noKo, base: sim.score, timeBonus, noKo };
}

const SIM_MODE = { s: 'story', d: 'daily', e: 'endless' };

// A Sim that plays the replay forward one step at a time: used to verify and to draw a ghost.
export class Player {
  constructor(stage, seed, rec) {
    const o = rec.head.opts;
    this.sim = new Sim(stage, { pressure: o.pressure, tank: o.tank, hearts: o.hearts, magnet: o.magnet, opened: o.opened.slice(),
      mode: SIM_MODE[rec.head.mode], seed, viewW: o.viewW, autoFire: o.autoFire });
    this.rec = rec; this.i = 0; this.run = 0; this.left = rec.runs.length ? rec.runs[0][1] : 0; this.mark = 0;
  }
  get done() { return this.i >= this.rec.steps; }
  step() {
    if (this.done) return false;
    const sim = this.sim, marks = this.rec.marks;
    while (this.mark < marks.length && marks[this.mark][0] === this.i) {
      const [, kind, v] = marks[this.mark++];
      if (kind === 'splash') sim.bigSplash(); else sim.opts[kind] = v;
    }
    sim.step(uncode(this.rec.runs[this.run][0]));
    sim.events.length = 0;
    this.i++;
    if (--this.left === 0 && ++this.run < this.rec.runs.length) this.left = this.rec.runs[this.run][1];
    return true;
  }
}

// Play the whole replay and report what it scores. `stage` and `seed` must be the ones the
// run was played on; `rules` says whether the replay was recorded under these rules at all.
export function verifyReplay(stage, seed, rec) {
  if (rec.head.rules !== rulesFingerprint(stage)) return { status: 'other-rules' };
  const p = new Player(stage, seed, rec);
  while (p.step()) { /* play it all */ }
  const sim = p.sim;
  return { status: 'ok', outcome: sim.outcome, time: sim.time, chain: sim.chain.best, pushed: sim.pushed, ...finalScore(sim) };
}

// The stage and seed a replay was played on, rebuilt from its mode and key.
// daySeed comes from save.js and is passed in so this module stays free of the DOM.
export function replaySetup(rec, data, daySeed, makeArena) {
  const { mode, key } = rec.head;
  if (mode === 's') { const st = data.stages[key]; return st ? { stage: st, seed: st.seed } : null; }
  if (mode === 'd') { if (!/^20\d{6}$/.test(key)) return null; const seed = daySeed(key); return { stage: makeArena(seed, 'daily'), seed }; }
  const seed = parseInt(key, 10) || 1;
  return { stage: makeArena(seed, 'endless'), seed };
}
