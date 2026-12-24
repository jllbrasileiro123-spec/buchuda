// Música de fundo e gravações reais das pedras. Nada é baixado antes do primeiro toque na tela.
// Autores e licenças em SOUND-CREDITS.txt.

const NAMES = ['play', 'deal', 'win'];
const VOLUME = { play: 0.9, deal: 0.5, win: 0.55 };
const MUSIC = 0.16; // só de fundo

export const MODES = ['tudo', 'efeitos', 'mudo'];
let mode = 'tudo';
try { mode = MODES.find((m) => m === localStorage.getItem('som')) ?? mode; } catch { /* segue com tudo ligado */ }
let ctx = null;
let song;
const clips = {};

// Os áudios ficam na raiz do site, fora das pastas de versão, para não baixar de novo a cada atualização.
const url = (file) => new URL(file, document.baseURI).href;

function refresh() {
  if (!ctx) return;
  if (mode === 'tudo' && document.visibilityState === 'visible') song.play().catch(() => { /* tenta no próximo toque */ });
  else song.pause();
}

// O navegador só libera som depois de um toque, e o iPhone volta a bloquear quando o app some.
function unlock() {
  if (mode === 'mudo') return;
  if (!ctx) {
    const Context = window.AudioContext ?? window.webkitAudioContext;
    if (!Context) return;
    ctx = new Context();
    song = new Audio(url('music.mp3'));
    song.loop = true;
    // O iPhone ignora audio.volume, então o volume passa pelo Web Audio.
    const gain = ctx.createGain();
    gain.gain.value = MUSIC;
    ctx.createMediaElementSource(song).connect(gain).connect(ctx.destination);
    for (const name of NAMES) {
      fetch(url(`sound-${name}.mp3`)).then((r) => r.arrayBuffer())
        .then((data) => ctx.decodeAudioData(data, (clip) => { clips[name] = clip; }, () => {}))
        .catch(() => { /* joga sem esse som */ });
    }
  }
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  if (song.paused) refresh();
}
if (typeof document !== 'undefined') {
  for (const type of ['pointerup', 'keydown']) document.addEventListener(type, unlock, { passive: true });
  document.addEventListener('visibilitychange', refresh);
}

export const soundMode = () => mode;
export function nextSoundMode() {
  mode = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
  try { localStorage.setItem('som', mode); } catch { /* vale só nesta visita */ }
  unlock();
  refresh();
  return mode;
}

export function effect(name, delay = 0) {
  if (mode === 'mudo' || ctx?.state !== 'running' || !clips[name]) return;
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  source.buffer = clips[name];
  gain.gain.value = VOLUME[name];
  source.connect(gain).connect(ctx.destination);
  source.start(ctx.currentTime + delay);
}

// Compara dois estados seguidos do servidor e toca o que aconteceu entre eles.
export function soundsBetween(before, after) {
  const [a, b] = [before?.game, after.game];
  if (!b || before.code !== after.code) return [];
  const list = [];
  if (!a || a.deal !== b.deal) list.push(['deal', 0]);
  else if (b.chain.length > a.chain.length) list.push(['play', 0]);
  if (b.result && a && (!a.result || a.deal !== b.deal) && b.result.team === after.you % 2) list.push(['win', 0.6]);
  return list;
}
