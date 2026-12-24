// Música e efeitos feitos na hora com Web Audio: nenhum arquivo para baixar.

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

function tone(ctx, out, t, { freq, to = freq, type = 'sine', gain = 0.2, attack = 0.004, decay = 0.2, cut = 0 }) {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (to !== freq) osc.frequency.exponentialRampToValueAtTime(to, t + decay);
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(gain, t + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  let last = osc;
  if (cut) {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cut;
    last = osc.connect(filter);
  }
  last.connect(env).connect(out);
  osc.start(t);
  osc.stop(t + attack + decay + 0.03);
}

function noise(ctx, out, t, { gain, decay, freq, q = 1 }) {
  const size = Math.ceil(ctx.sampleRate * decay);
  const buffer = ctx.createBuffer(1, size, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < size; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / size) ** 3;
  const src = ctx.createBufferSource();
  const filter = ctx.createBiquadFilter();
  const env = ctx.createGain();
  src.buffer = buffer;
  filter.type = 'bandpass';
  filter.frequency.value = freq;
  filter.Q.value = q;
  env.gain.value = gain;
  src.connect(filter).connect(env).connect(out);
  src.start(t);
}

// Pedra na madeira: estalo seco e o corpo da mesa por baixo.
function clack(ctx, out, t, force = 1) {
  noise(ctx, out, t, { gain: 0.9 * force, decay: 0.035, freq: 2600, q: 0.8 });
  tone(ctx, out, t, { freq: 1450, to: 1100, type: 'triangle', gain: 0.16 * force, attack: 0.001, decay: 0.05 });
  tone(ctx, out, t, { freq: 190, to: 95, gain: 0.4 * force, attack: 0.002, decay: 0.12 });
}
const notes = (ctx, out, t, list, step, options) => list.forEach((n, i) => tone(ctx, out, t + i * step, { freq: hz(n), type: 'triangle', gain: 0.2, decay: 0.45, cut: 3200, ...options }));

export const EFFECTS = {
  pick: (ctx, out, t) => tone(ctx, out, t, { freq: 720, to: 980, type: 'triangle', gain: 0.16, decay: 0.07 }),
  play: (ctx, out, t) => clack(ctx, out, t),
  pass: (ctx, out, t) => { for (const d of [0, 0.13]) tone(ctx, out, t + d, { freq: 170, to: 120, gain: 0.3, decay: 0.08 }); },
  turn: (ctx, out, t) => notes(ctx, out, t, [76, 81], 0.1, { gain: 0.11, decay: 0.3 }),
  deal: (ctx, out, t) => { for (let i = 0; i < 6; i++) clack(ctx, out, t + i * 0.07, 0.28 + 0.06 * (i % 2)); },
  win: (ctx, out, t) => notes(ctx, out, t, [67, 72, 76, 79, 84], 0.11),
  lose: (ctx, out, t) => notes(ctx, out, t, [67, 63, 60], 0.2, { gain: 0.16, decay: 0.5, cut: 1500 }),
  // Trancou: duas batidas surdas, como quem bate na mesa.
  lock: (ctx, out, t) => { clack(ctx, out, t, 0.9); tone(ctx, out, t + 0.16, { freq: 130, to: 70, gain: 0.5, decay: 0.35 }); },
  tie: (ctx, out, t) => { EFFECTS.lock(ctx, out, t); notes(ctx, out, t + 0.5, [69, 70, 69, 70], 0.14, { gain: 0.15, decay: 0.2 }); },
  match: (ctx, out, t) => {
    notes(ctx, out, t, [60, 64, 67, 72, 76, 79, 84], 0.09);
    for (const n of [60, 67, 72, 76]) tone(ctx, out, t + 0.75, { freq: hz(n), type: 'triangle', gain: 0.12, attack: 0.02, decay: 1.4, cut: 2400 });
  },
};

/* ---------- Música: bossa lenta, sem fim e sem emenda ---------- */

const BEAT = 60 / 74;
// [baixo, notas do acorde]
const CHORDS = [
  [48, [64, 67, 71, 74]], [45, [64, 67, 69, 72]], [50, [65, 69, 72, 76]], [43, [65, 69, 71, 76]],
  [52, [62, 67, 71, 74]], [45, [61, 67, 70, 76]], [50, [65, 69, 72, 77]], [43, [65, 68, 71, 74]],
];
const STRUM = [0, 1.5, 2.5, 3.5];
const TUNE = [79, 76, 74, 72, 71, 67, 69, 72];

export function musicBar(ctx, out, t, bar) {
  const [bass, chord] = CHORDS[bar % CHORDS.length];
  tone(ctx, out, t, { freq: hz(bass), gain: 0.2, attack: 0.02, decay: BEAT * 1.8 });
  tone(ctx, out, t + BEAT * 2, { freq: hz(bass + 7 > 55 ? bass - 5 : bass + 7), gain: 0.15, attack: 0.02, decay: BEAT * 1.7 });
  STRUM.forEach((beat, i) => chord.forEach((n, k) => tone(ctx, out, t + beat * BEAT + k * 0.014, {
    freq: hz(n), type: 'triangle', gain: i ? 0.032 : 0.045, attack: 0.006, decay: 0.7, cut: 1300,
  })));
  // Uma frase curta de vez em quando, sempre com as notas do acorde.
  if (bar % 4 < 2 || Math.random() < 0.35) {
    for (const beat of [0.5, 2, 3]) {
      if (Math.random() < 0.3) continue;
      const near = TUNE[(bar * 3 + Math.floor(beat * 2)) % TUNE.length];
      const n = chord.map((c) => c + 12).reduce((a, b) => (Math.abs(b - near) < Math.abs(a - near) ? b : a));
      tone(ctx, out, t + beat * BEAT, { freq: hz(n), gain: 0.06, attack: 0.03, decay: 1.1 });
    }
  }
}

/* ---------- Controle ---------- */

export const MODES = ['tudo', 'efeitos', 'mudo'];
let mode = 'tudo';
try { mode = MODES.find((m) => m === localStorage.getItem('som')) ?? mode; } catch { /* segue com tudo ligado */ }
let ctx = null;
let effects;
let music;
let timer = null;
let nextBar = 0;
let bar = 0;

function schedule() {
  if (ctx.state !== 'running') return;
  if (nextBar < ctx.currentTime) nextBar = ctx.currentTime + 0.1;
  while (nextBar < ctx.currentTime + 2.5) {
    musicBar(ctx, music, nextBar, bar++);
    nextBar += BEAT * 4;
  }
}

function refresh() {
  if (!ctx) return;
  const on = mode === 'tudo' && document.visibilityState === 'visible';
  music.gain.setTargetAtTime(on ? 0.5 : 0, ctx.currentTime, 0.25);
  if (on && !timer) { schedule(); timer = setInterval(schedule, 700); }
  if (!on) { clearInterval(timer); timer = null; }
}

// O navegador só libera som depois de um toque, e o iPhone volta a bloquear quando o app some.
function unlock() {
  if (mode === 'mudo') return;
  if (!ctx) {
    const Context = window.AudioContext ?? window.webkitAudioContext;
    if (!Context) return;
    ctx = new Context();
    const limit = ctx.createDynamicsCompressor();
    limit.connect(ctx.destination);
    effects = ctx.createGain();
    effects.gain.value = 0.8;
    effects.connect(limit);
    music = ctx.createGain();
    music.gain.value = 0;
    music.connect(limit);
  }
  if (ctx.state === 'running') refresh();
  else ctx.resume().then(refresh, () => { /* tenta de novo no próximo toque */ });
}
for (const type of ['pointerup', 'keydown']) document.addEventListener(type, unlock, { passive: true });
document.addEventListener('visibilitychange', refresh);

export const soundMode = () => mode;
export function nextSoundMode() {
  mode = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
  try { localStorage.setItem('som', mode); } catch { /* vale só nesta visita */ }
  unlock();
  refresh();
  return mode;
}

export function effect(name, delay = 0) {
  if (mode === 'mudo' || ctx?.state !== 'running') return;
  EFFECTS[name](ctx, effects, ctx.currentTime + 0.01 + delay);
}

// Compara dois estados seguidos do servidor e toca o que aconteceu entre eles.
export function soundsBetween(before, after) {
  const [a, b] = [before?.game, after.game];
  if (!b || before.code !== after.code) return [];
  const list = [];
  if (!a || a.deal !== b.deal) list.push(['deal', 0]);
  else if (b.chain.length > a.chain.length) list.push(['play', 0]);
  else if (a.phase === 'playing' && a.turn !== b.turn && b.lastAction[a.turn]?.kind === 'pass') list.push(['pass', 0]);
  if (b.result && a && !a.result) {
    const won = b.result.team === after.you % 2;
    const locked = b.result.how === 'trancado';
    if (locked) list.push([b.result.tied ? 'tie' : 'lock', 0.35]);
    const over = b.phase === 'matchEnd';
    list.push([won ? (over ? 'match' : 'win') : 'lose', locked ? 1.5 : 0.5]);
  } else if (b.canAct && b.moves.length && (!a?.canAct || a.deal !== b.deal)) {
    list.push(['turn', list.length ? 0.35 : 0]);
  }
  return list;
}
