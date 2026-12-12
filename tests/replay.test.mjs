import test from 'node:test';
import assert from 'node:assert/strict';
import { data, Sim, Bot, makeArena } from './harness.mjs';
import { Recorder, quantize, quantizeView, finalScore, packReplay, unpackReplay, replayToText, replayFromText,
  verifyReplay, replaySetup, rulesFingerprint, Player, MAX_STEPS } from '../src/sim/replay.js';
import * as D from '../src/sim/dmath.js';
import { daySeed } from '../src/save.js';

// Play a run the way the live game does (quantized input, recorded steps, a few resizes and a
// Big Splash request each frame), and return the recording with the live result.
function playLive(stage, seed, mode, key, opts = {}, maxSeconds = 300) {
  const startOpts = { pressure: 0, tank: 0, hearts: 3, magnet: 0, opened: [], ...opts };
  const viewW = quantizeView(16.3);
  const sim = new Sim(stage, { ...startOpts, mode, seed, viewW, autoFire: false });
  const rec = new Recorder({ mode: { story: 's', daily: 'd', endless: 'e' }[mode], key, stage, opts: { ...startOpts, viewW, autoFire: false } });
  const bot = new Bot();
  let wobble = 0;
  for (let frame = 0; frame < maxSeconds * 60 && (!sim.outcome || sim.outcomeT < 2.4); frame++) {
    if (frame % 900 === 450) { sim.opts.viewW = quantizeView(14 + (wobble++ % 3) * 2.1); rec.set('viewW', sim.opts.viewW); }
    const raw = bot.decide(sim);
    // a touch stick is analog: feed it off-grid values to check they are quantized the same way
    const inp = quantize({ ...raw, mx: raw.mx * 0.93 });
    if (raw.special && sim.bigSplash()) rec.splash();
    sim.step(inp); rec.step(inp); sim.events.length = 0;
  }
  return { rec: rec.data(), live: { outcome: sim.outcome, ...finalScore(sim), chain: sim.chain.best, pushed: sim.pushed } };
}

test('dmath matches Math to a few ulps and handles the edge cases', () => {
  for (let i = 0; i < 5000; i++) {
    const x = (i - 2500) * 0.0371;
    assert.ok(Math.abs(D.sin(x) - Math.sin(x)) < 1e-15, `sin ${x}`);
    assert.ok(Math.abs(D.cos(x) - Math.cos(x)) < 1e-15, `cos ${x}`);
    const y = Math.sin(i) * 7, z = Math.cos(i * 1.3) * 5;
    assert.ok(Math.abs(D.atan2(y, z) - Math.atan2(y, z)) < 4e-15, `atan2 ${y} ${z}`);
  }
  assert.equal(D.atan2(0, -1), Math.PI);
  assert.equal(D.atan2(-0, -1), -Math.PI);
  assert.equal(D.atan2(1, 0), Math.PI / 2);
  assert.equal(D.hypot(3, 4), 5);
});

test('the simulation uses no engine-specific maths', async () => {
  const fs = await import('node:fs');
  for (const f of fs.readdirSync(new URL('../src/sim/', import.meta.url))) {
    if (f === 'dmath.js' || !f.endsWith('.js')) continue;
    const src = fs.readFileSync(new URL(`../src/sim/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /Math\.(sin|cos|tan|atan2?|asin|acos|exp|log|pow|hypot|cbrt|sinh|cosh|tanh|random)\b|\*\*\s*[^2]/, f);
  }
});

test('quantized input is what gets recorded', () => {
  const q = quantize({ mx: 0.93, my: -0.31, jump: 1, fire: 0 });
  assert.deepEqual(q, { mx: 0.875, my: -0.25, jump: true, fire: false });
  assert.deepEqual(quantize(q), q);
});

test('a daily run replays to the same score, chain and outcome', async () => {
  const key = '20261212', seed = daySeed(key);
  const { rec, live } = playLive(makeArena(seed, 'daily'), seed, 'daily', key);
  assert.equal(live.outcome, 'win');
  const text = await replayToText(rec);
  const back = await replayFromText(text);
  assert.deepEqual(back, rec);
  const setup = replaySetup(back, data, daySeed, makeArena);
  const v = verifyReplay(setup.stage, setup.seed, back);
  assert.equal(v.status, 'ok');
  assert.equal(v.score, live.score);
  assert.equal(v.chain, live.chain);
  assert.equal(v.pushed, live.pushed);
  assert.ok(text.length < 4000, `daily link part is ${text.length} characters`);
});

test('a story stage with upgrades and opened cages replays exactly', async () => {
  const st = data.stages['2-3'];
  const { rec, live } = playLive(st, st.seed, 'story', '2-3', { pressure: 2, tank: 1, hearts: 4, magnet: 1, opened: [st.kittenBase] });
  assert.equal(live.outcome, 'win');
  const back = await replayFromText(await replayToText(rec));
  assert.deepEqual(back.head.opts.opened, [st.kittenBase]);
  const setup = replaySetup(back, data, daySeed, makeArena);
  const v = verifyReplay(setup.stage, setup.seed, back);
  assert.equal(v.score, live.score);
  assert.ok(v.timeBonus > 0);
});

test('an edited score is caught: the replay scores what was really played', async () => {
  const key = '20261201', seed = daySeed(key);
  const { rec, live } = playLive(makeArena(seed, 'daily'), seed, 'daily', key);
  // a forged run: same header, but the player claims to have held fire for the whole run
  const forged = { ...rec, runs: [[(8 * 17 + 8) * 4 + 1, rec.steps]] };
  const setup = replaySetup(forged, data, daySeed, makeArena);
  assert.notEqual(verifyReplay(setup.stage, setup.seed, forged).score, live.score);
});

test('a replay from other rules is reported as such, not as a cheat', () => {
  const key = '20261212', seed = daySeed(key);
  const { rec } = playLive(makeArena(seed, 'daily'), seed, 'daily', key, {}, 5);
  const other = { ...rec, head: { ...rec.head, rules: (rec.head.rules + 1) >>> 0 } };
  assert.equal(verifyReplay(makeArena(seed, 'daily'), seed, other).status, 'other-rules');
});

test('the rules fingerprint does not change when the stage is played', () => {
  const st = data.stages['1-2'], before = rulesFingerprint(st);
  playLive(st, st.seed, 'story', '1-2', {}, 30);
  assert.equal(rulesFingerprint(st), before);
});

test('malformed replays are rejected without throwing anything but errors', async () => {
  const key = '20261212', seed = daySeed(key);
  const { rec } = playLive(makeArena(seed, 'daily'), seed, 'daily', key, {}, 5);
  const bytes = packReplay(rec);
  for (const bad of ['', 'x', 'rAAA', 'z' + 'A'.repeat(9), 'r!!', 'r' + 'A'.repeat(70000)]) {
    await assert.rejects(replayFromText(bad), /replay|Invalid|incorrect|data/i, JSON.stringify(bad.slice(0, 10)));
  }
  assert.throws(() => unpackReplay(bytes.slice(0, bytes.length - 3)), /replay/);
  const huge = { ...rec, runs: [[0, MAX_STEPS + 1]] };
  assert.throws(() => unpackReplay(packReplay(huge)), /too long/);
});

test('a ghost player steps alongside the live run', () => {
  const key = '20261212', seed = daySeed(key);
  const { rec } = playLive(makeArena(seed, 'daily'), seed, 'daily', key, {}, 20);
  const p = new Player(makeArena(seed, 'daily'), seed, rec);
  let n = 0;
  while (p.step()) n++;
  assert.equal(n, rec.steps);
  assert.equal(p.done, true);
});

test('a challenge link is verified, corrected or left as a claim', async () => {
  const { checkChallenge } = await import('../src/share.js');
  const key = '20261212', seed = daySeed(key);
  const { rec, live } = playLive(makeArena(seed, 'daily'), seed, 'daily', key, {}, 120);
  const text = await replayToText(rec);
  const dare = (score) => ({ mode: 'd', key, score, chain: 1, pushed: 1, name: 7, jet: 'blue' });

  const honest = await checkChallenge(dare(live.score), text, data, daySeed, makeArena);
  assert.equal(honest.proof, 'ok');
  assert.ok(honest.ghost);

  const inflated = await checkChallenge(dare(live.score + 50000), text, data, daySeed, makeArena);
  assert.equal(inflated.proof, 'fixed');
  assert.equal(inflated.score, live.score);
  assert.equal(inflated.claimed, live.score + 50000);

  assert.equal((await checkChallenge(dare(5), null, data, daySeed, makeArena)).proof, 'none');
  assert.equal((await checkChallenge(dare(5), 'r!!!', data, daySeed, makeArena)).proof, 'none');
  // a replay of another day cannot vouch for this one
  assert.equal((await checkChallenge({ ...dare(live.score), key: '20261213' }, text, data, daySeed, makeArena)).proof, 'none');
});
