import { AVATARS, avatarSvg } from './avatars.js';
import { effect, nextSoundMode, soundMode, soundsBetween } from './sound.js';
import { MODE } from './config.js';
import { fitChain } from './layout.js';
import { P2PSocket, isHosting, loadPeer } from './p2p.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

// Armazenamento pode estar bloqueado (aba anônima); o jogo segue sem ele.
const store = {
  get(area, key) { try { return window[area].getItem(key); } catch { return null; } },
  set(area, key, value) { try { window[area].setItem(key, value); } catch { /* segue sem salvar */ } },
  drop(area, key) { try { window[area].removeItem(key); } catch { /* idem */ } },
};

let ws = null;
let state = null;
let session = null; // { code, token }
let dealt = null; // última distribuição animada na mão
let selected = null; // peça escolhida que encaixa nas duas pontas
let turnEndsAt = null;
let timed = false;
const TURN = 30_000; // o mesmo de DEFAULT_TIMING.turn
let clockKey = '';
let retry = 0;
let resultTimer = null;
let pending = null; // mensagem a enviar assim que conectar
const tileNodes = new Map();

const urlCode = () => (new URLSearchParams(location.search).get('sala') ?? '').trim().toUpperCase().slice(0, 5);
const saved = (area, code) => store.get(area, `sala:${code}`);

/* ---------- Conexão ---------- */

function connect(first) {
  pending = first;
  ws = MODE === 'p2p' ? new P2PSocket() : new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { retry = 0; ws.send(JSON.stringify(pending)); };
  ws.onmessage = (e) => receive(JSON.parse(e.data));
  ws.onclose = (e) => {
    ws = null;
    if (e.code === 4001) return toast('Este lugar foi aberto em outra aba.', true);
    if (!session) return pending && toast('Sem conexão com o servidor. Tente de novo.');
    toast('Conexão perdida. Reconectando…', true);
    setTimeout(() => session && !ws && connect({ t: 'resume', ...session }), Math.min(8000, 500 * 2 ** retry++));
  };
}

function send(msg) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function enter(msg) {
  if (ws?.readyState === WebSocket.OPEN) send(msg);
  else if (!ws) connect(msg);
}

function receive(msg) {
  if (msg.t === 'joined') {
    pending = null;
    session = { code: msg.code, token: msg.token };
    store.set('sessionStorage', `sala:${msg.code}`, msg.token);
    store.set('localStorage', `sala:${msg.code}`, msg.token);
    history.replaceState(null, '', `?sala=${msg.code}`);
    $('toast').hidden = true;
  } else if (msg.t === 'state') {
    const before = state;
    state = msg;
    if (before) for (const [name, delay] of soundsBetween(before, state)) effect(name, delay);
    turnEndsAt = msg.msLeft === null ? null : Date.now() + msg.msLeft;
    if (msg.game) {
      // O relógio é uma animação só por vez, que o navegador toca sozinho; aqui só entra o tempo já gasto.
      const key = [msg.code, msg.game.deal, msg.game.chain.length, msg.game.turn].join();
      if (key !== clockKey) $('table').style.setProperty('--since', `${msg.msLeft - TURN}ms`);
      clockKey = key;
    }
    timed = msg.msLeft > 2000; // bot e passada são rápidos demais para mostrar relógio
    selected = null;
    render();
    const passed = whoPassed(before, state);
    if (passed !== null) speak(passed, 'Passou!', 2200);
  } else if (msg.t === 'say') {
    const text = msg.text ?? PHRASES[msg.n];
    if (!text || !state) return;
    addTalk({ ...msg, name: state.seats[msg.seat]?.name });
    if (msg.seat !== state.you && $('say').parentNode === $('table') && !chatShown()) unread(+$('unread').textContent + 1);
    if (state.game) speak(msg.seat, text, Math.min(9000, 3000 + text.length * 60));
  } else if (msg.t === 'drawn') {
    const us = teamOf(state.you);
    toast(`Duplas sorteadas: ${duo(us)} contra ${duo(1 - us)}`, false, 6000);
  } else if (msg.t === 'chat') {
    $('log').replaceChildren();
    msg.log.forEach(addTalk);
  } else if (msg.t === 'left') {
    forget();
    history.replaceState(null, '', location.pathname);
    render();
  } else if (msg.t === 'info') {
    toast(msg.msg, true);
  } else if (msg.t === 'error') {
    pending = null;
    // `keep`: a sala pode voltar, então o lugar guardado fica para o botão "Voltar ao meu lugar".
    if (msg.during === 'resume') { if (msg.keep) session = state = null; else forget(); render(); }
    else if (msg.during === 'say' && !$('talk-text').value) $('talk-text').value = lastTalk; // devolve o texto para corrigir
    else if (state?.game) render(); // a jogada não valeu: devolve a pedra para a mão
    toast(msg.msg);
  }
}

function forget() {
  const code = session?.code ?? urlCode();
  store.drop('sessionStorage', `sala:${code}`);
  store.drop('localStorage', `sala:${code}`);
  $('log').replaceChildren();
  unread(0);
  session = state = null;
}

let toastTimer;
function toast(text, sticky = false, ms = 3500) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  if (!sticky) toastTimer = setTimeout(() => { $('toast').hidden = true; }, ms);
}

/* ---------- Peças ---------- */

const PIPS = {
  0: [], 1: [[0, 0]], 2: [[-1, -1], [1, 1]], 3: [[-1, -1], [0, 0], [1, 1]],
  4: [[-1, -1], [1, 1], [-1, 1], [1, -1]], 5: [[-1, -1], [1, 1], [-1, 1], [1, -1], [0, 0]],
  6: [[-1, -1], [1, 1], [-1, 1], [1, -1], [-1, 0], [1, 0]],
};

function tileSvg([a, b], vertical = false) {
  const NS = 'http://www.w3.org/2000/svg';
  const make = (tag, attrs) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };
  const svg = make('svg', { viewBox: vertical ? '0 0 100 208' : '0 0 200 100', class: 'tile', 'aria-hidden': 'true' });
  if (vertical) svg.append(make('rect', { x: 3, y: 11, width: 94, height: 194, rx: 16, class: 'edge' })); // espessura da pedra
  const g = make('g', vertical ? { transform: 'translate(100 0) rotate(90)' } : {});
  g.append(make('rect', { x: 3, y: 3, width: 194, height: 94, rx: 16 }), make('line', { x1: 100, y1: 16, x2: 100, y2: 84 }), make('circle', { cx: 100, cy: 50, r: 7, class: 'pin' }));
  [a, b].forEach((n, half) => {
    // As fileiras de três do 6 acompanham o comprimento da peça.
    for (const [px, py] of PIPS[n]) {
      const [dx, dy] = n === 6 ? [py, px] : [px, py];
      g.append(make('circle', { cx: 50 + half * 100 + dx * 25, cy: 50 + dy * 25, r: 10.5 }));
    }
  });
  svg.append(g);
  return svg;
}

// O placar é uma pedra: cada metade mostra os pontos de uma dupla, de 0 a 6. A buchuda é a 6|0.
function scoreTile() {
  const us = teamOf(state.you);
  const { points } = state.game;
  const side = (team, label) => {
    const node = el('span', { className: 'side' }, `${label} `, el('b', { textContent: points[team] }));
    node.style.setProperty('--team', `var(--team-${team})`);
    return node;
  };
  return el('div', { className: 'score' }, side(us, 'Nós'), tileSvg([points[us], points[1 - us]]), side(1 - us, 'Eles'));
}

const tileName = ([a, b]) => `${a} e ${b}`;
const endName = (n) => n || 'branco';
const tileKey = ([a, b]) => (a < b ? `${a}${b}` : `${b}${a}`);
const teamOf = (seat) => seat % 2;
const teamColor = (seat) => `var(--team-${teamOf(seat)})`;
const duo = (team) => state.seats.filter((_, i) => teamOf(i) === team).map((s) => s.name).join(' e ');

/* ---------- Telas ---------- */

let awake = null; // trava que mantém a tela do celular acesa
async function keepAwake() {
  const want = !!state && document.visibilityState === 'visible';
  if (!want) { awake?.release?.(); awake = null; return; }
  if (awake || !navigator.wakeLock) return;
  awake = {}; // evita dois pedidos ao mesmo tempo
  try {
    awake = await navigator.wakeLock.request('screen');
    awake.addEventListener('release', () => { awake = null; });
  } catch { awake = null; }
}

function render() {
  keepAwake();
  const screen = !state ? 'home' : state.game ? 'table' : 'lobby';
  for (const id of ['home', 'lobby', 'table']) $(id).hidden = id !== screen;
  if (screen !== 'table') closeResult();
  if (screen !== 'lobby') seated = [];
  if (screen !== 'table') dealt = null;
  if (screen !== 'table') document.title = 'Buchuda';
  if (screen === 'home') renderHome();
  if (screen === 'lobby') renderLobby();
  if (screen === 'table') renderTable();
  placeChat();
}

function renderHome() {
  const code = urlCode();
  $('join-box').hidden = !code;
  $('create-box').hidden = !!code;
  $('join-code').textContent = code;
  $('resume-old').hidden = !code || !saved('localStorage', code);
  renderAvatar();
}

let avatar = store.get('localStorage', 'avatar');
if (!AVATARS.some((a) => a.id === avatar)) avatar = AVATARS[Math.floor(Math.random() * AVATARS.length)].id;

function renderAvatar() {
  const { name } = AVATARS.find((a) => a.id === avatar);
  $('avatar').replaceChildren(avatarSvg(avatar), el('span', { textContent: 'trocar' }));
  $('avatar').setAttribute('aria-label', `Seu avatar: ${name}. Trocar`);
  for (const b of $('avatars').children) b.setAttribute('aria-pressed', b.dataset.id === avatar);
}

function openAvatars(open) {
  if (open && !$('avatars').children.length) {
    $('avatars').append(...AVATARS.map(({ id, name }) => {
      const b = el('button', { type: 'button', title: name, onclick: () => {
        avatar = id;
        store.set('localStorage', 'avatar', id);
        openAvatars(false);
        renderAvatar();
        $('avatar').focus();
      } }, avatarSvg(id));
      b.dataset.id = id;
      b.setAttribute('aria-label', name);
      return b;
    }));
  }
  $('avatars').hidden = !open;
  $('avatar').setAttribute('aria-expanded', open);
  renderAvatar();
}

const canShare = matchMedia('(pointer: coarse)').matches && !!navigator.share;
let seated = []; // quem já estava na mesa, para animar só quem acabou de chegar

function renderLobby() {
  const { seats, you, code } = state;
  const isHost = seats[you].host;
  $('lobby-code').textContent = code;
  // Mesma disposição da partida: você embaixo, sua dupla de frente.
  $('lobby-seats').replaceChildren(...[2, 3, 1, 0].map((pos) => {
    const i = (you + pos) % 4;
    const s = seats[i];
    const role = pos === 0 ? 'você' : pos === 2 ? 'sua dupla' : 'adversário';
    const node = s
      ? el('div', { className: 'seat' }, avatarSvg(s.avatar), el('span', {}, el('b', { textContent: s.name }), el('small', { textContent: s.online ? role : 'sem conexão' })))
      : el('button', { className: 'seat', onclick: () => send({ t: 'seat', seat: i }) }, el('b', { textContent: 'Vago' }), el('small', { textContent: 'sentar aqui' }));
    if (s?.host) node.lastChild.append(el('small', { textContent: 'comanda a sala' }));
    node.classList.toggle('offline', !!s && !s.online);
    node.classList.toggle('arrived', !!s && !seated.includes(s.name));
    node.dataset.pos = pos;
    node.style.setProperty('--team', teamColor(i));
    return node;
  }));
  seated = seats.filter(Boolean).map((s) => s.name);
  const missing = seats.filter((s) => !s).length;
  $('lobby-hint').textContent = missing
    ? `Quem senta de frente joga em dupla. ${missing === 1 ? 'Falta 1 pessoa' : `Faltam ${missing} pessoas`}: mande o link.`
    : 'Mesa completa. Quem senta de frente joga em dupla.';
  // O botão em destaque é o próximo passo: chamar gente ou começar.
  $('share').className = missing ? 'primary' : '';
  $('share').textContent = canShare ? 'Mandar link para os amigos' : 'Copiar link da sala';
  $('start').className = missing ? '' : 'primary';
  $('start').disabled = !isHost;
  $('start').textContent = !isHost ? `Esperando ${seats.find((s) => s?.host)?.name ?? 'alguém'} começar`
    : missing ? `Começar com ${missing} ${missing === 1 ? 'bot' : 'bots'}` : 'Começar';
}

function renderTable() {
  const { game, seats, you } = state;
  const myTurn = game.canAct && game.moves.length > 0;
  if (myTurn && !$('table').classList.contains('my-turn') && navigator.userActivation?.hasBeenActive) navigator.vibrate?.(40);
  $('table').classList.toggle('my-turn', myTurn);
  $('table').classList.remove('sent');
  document.title = myTurn ? 'Sua vez! Buchuda' : 'Buchuda';

  $('scores').replaceChildren(scoreTile(),
    ...(game.stake > 1 ? [el('span', { className: 'stake', textContent: 'Vale dobrado' })] : []),
    el('span', { className: 'tally', textContent: tallyText() }));

  for (const node of document.querySelectorAll('.player')) {
    // O próximo a jogar fica à direita, como na mesa de verdade.
    const seat = (you + Number(node.dataset.pos)) % 4;
    const active = game.phase === 'playing' && (game.turn === seat || game.openers.includes(seat));
    const last = game.lastAction[seat];
    const note = el('span', { className: 'note' });
    if (!seats[seat].online) note.append('offline');
    else if (active) note.append('na vez');
    else if (last?.kind === 'pass') note.append('passou');
    else if (last) {
      note.append(tileSvg(last.tile));
      note.setAttribute('role', 'img');
      note.setAttribute('aria-label', `jogou ${tileName(last.tile)}`);
    }
    node.classList.toggle('turn', active);
    node.style.setProperty('--team', teamColor(seat));
    const backs = el('span', { className: 'backs' }, ...Array.from({ length: game.counts[seat] }, () => el('i')));
    backs.setAttribute('role', 'img');
    backs.setAttribute('aria-label', `${game.counts[seat]} peças`);
    node.replaceChildren(avatarSvg(seats[seat].avatar), el('span', { className: 'who', textContent: seats[seat].name }), backs, note);
    showBubble(seat);
  }
  renderMe();

  renderChain();
  renderHand(myTurn);
  renderStatus();
  renderResult();
}

// Meu canto da mesa, só em tela larga: quem sou eu e as rodadas desta partida.
function renderMe() {
  const { game, seats, you } = state;
  const mine = el('div', { className: 'mine' }, avatarSvg(seats[you].avatar), el('span', {}, el('b', { textContent: seats[you].name }), el('small', { textContent: 'você' })));
  mine.style.setProperty('--team', teamColor(you));
  const rounds = game.rounds.map(({ team, value }) => {
    const chip = el('i', { textContent: `+${value}` });
    chip.style.setProperty('--team', `var(--team-${team})`);
    chip.title = duo(team);
    return chip;
  });
  $('me').replaceChildren(mine, el('div', { className: 'rounds' },
    el('small', { textContent: rounds.length ? 'Rodadas até agora' : 'Primeira rodada' }), ...rounds));
}

/* ---------- Conversa ---------- */

const PHRASES = ['Boa!', 'Eita!', 'Kkkkk', 'Foi mal', 'Bora, joga!', 'Vai dar buchuda!'];
const said = new Map(); // lugar -> { text, until }

function speak(seat, text, ms = 3500) {
  if (!text) return;
  said.set(seat, { text, until: Date.now() + ms });
  showBubble(seat, true);
  setTimeout(() => showBubble(seat), ms + 100);
}

// Quem acabou de passar, para avisar em destaque: no dominó isso diz o que a pessoa não tem.
function whoPassed(before, after) {
  const [a, b] = [before?.game, after.game];
  if (!a || !b || before.code !== after.code || a.deal !== b.deal || a.turn === b.turn || a.chain.length !== b.chain.length) return null;
  return a.turn !== after.you && b.lastAction[a.turn]?.kind === 'pass' ? a.turn : null;
}

function showBubble(seat, fresh = false) {
  if (!state?.game) return;
  const pos = (seat - state.you + 4) % 4;
  const spot = pos === 0 ? $('say') : document.querySelector(`.player[data-pos="${pos}"]`);
  spot.querySelector('.bubble')?.remove();
  const last = said.get(seat);
  if (last && last.until > Date.now()) spot.append(el('span', { className: fresh ? 'bubble fresh' : 'bubble', textContent: last.text }));
}

// Uma conversa só, que acompanha a pessoa: sala, mesa e resultado da rodada.
function placeChat() {
  const home = $('result').open ? $('result') : state && !state.game ? $('lobby-chat') : $('table');
  if ($('say').parentNode === home) return;
  const typing = document.activeElement === $('talk-text');
  home.append($('say'));
  openChat(false);
  unread(0);
  if (typing) $('talk-text').focus({ preventScroll: true });
  $('log').scrollTop = $('log').scrollHeight;
}

let lastTalk = '';
const chatShown = () => $('chat').offsetParent !== null || $('say').classList.contains('open');

function addTalk({ seat, name, n, text = PHRASES[n] }) {
  const log = $('log');
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40; // não puxa quem está lendo as antigas
  const who = el('b', { textContent: name });
  who.style.setProperty('--team', teamColor(seat));
  log.append(el('p', {}, who, ` ${text}`));
  while (log.children.length > 80) log.firstChild.remove();
  if (atEnd || seat === state?.you) log.scrollTop = log.scrollHeight;
}

function unread(n) {
  $('unread').textContent = n || '';
  $('unread').hidden = !n;
  $('say-toggle').setAttribute('aria-label', n ? `Abrir a conversa, ${n} sem ler` : 'Abrir a conversa');
}

function openChat(open) {
  $('say').classList.toggle('open', open);
  $('say-toggle').setAttribute('aria-expanded', open);
  if (!open) return;
  unread(0);
  $('log').scrollTop = $('log').scrollHeight;
}

let tips = []; // onde cada pedra da mesa está desenhada
const endTags = ['L', 'R'].map((side) => el('span', { className: 'end', ariaHidden: 'true', onclick: () => selected && playTile(selected.tile, side) }));
let lastUnit = 0;
let hint = null; // por que a pedra tocada não cabe
function renderChain() {
  const { game } = state;
  const area = $('chain');
  const seen = new Set();
  if (game.chain.length) {
    const { clientWidth: w, clientHeight: h } = area;
    const { placed, ends, box, unit: free } = fitChain(game.chain, game.first, w, h, 48);
    // Encaixa tudo no pixel da tela: com o Windows em 125%, medida quebrada deixa a pedra borrada.
    const dpr = devicePixelRatio || 1;
    const unit = Math.max(2, Math.floor(free * dpr / 2) * 2) / dpr;
    // Quando a mesa inteira muda de tamanho, tudo vai direto para o lugar: animar 20 pedras pesa no celular.
    area.classList.toggle('still', unit !== lastUnit);
    lastUnit = unit;
    const at = area.getBoundingClientRect();
    const snap = (v, start) => Math.round((v + start) * dpr) / dpr - start;
    tips = placed;
    const ox = snap(w / 2 - unit * (box.left + box.right) / 2, at.left);
    const oy = snap(h / 2 - unit * (box.top + box.bottom) / 2, at.top);
    const lastTile = tileKey(game.lastTile);
    game.chain.forEach((tile, i) => {
      const key = tileKey(tile);
      seen.add(key);
      let node = tileNodes.get(key);
      if (!node) {
        node = tileSvg(placed[i].values);
        tileNodes.set(key, node);
        area.append(node);
      }
      const { x, y, angle } = placed[i];
      node.classList.toggle('last', key === lastTile);
      node.style.width = `${2 * unit}px`;
      node.style.height = `${unit}px`;
      node.style.transform = `translate(${ox + unit * (x - 1)}px, ${oy + unit * (y - 0.5)}px) rotate(${angle}deg)`;
    });
    ends.forEach(({ value, x, y, w: half, h: tall }, i) => {
      const tag = endTags[i];
      tag.textContent = endName(value);
      tag.style.cssText = `width: ${2 * half * unit}px; height: ${2 * tall * unit}px; font-size: ${0.66 * unit}px; transform: translate(${ox + unit * (x - half)}px, ${oy + unit * (y - tall)}px)`;
      if (!tag.isConnected) area.append(tag);
    });
  } else for (const tag of endTags) tag.remove();
  for (const [key, node] of tileNodes) if (!seen.has(key)) { node.remove(); tileNodes.delete(key); }
}

function renderHand(myTurn) {
  const { game } = state;
  hint = null;
  $('hand').classList.toggle('dealing', dealt !== game.deal && !game.chain.length);
  dealt = game.deal;
  $('hand').replaceChildren(...game.hand.map((tile) => {
    const move = game.moves.find((m) => tileKey(m.tile) === tileKey(tile));
    const b = el('button', { type: 'button', disabled: !move && !myTurn, onclick: () => (move ? choose(move) : explain()) }, tileSvg(tile, true));
    b.setAttribute('aria-label', `Peça ${tileName(tile)}`);
    if (!move) b.setAttribute('aria-disabled', 'true');
    if (move) b.setAttribute('aria-pressed', selected !== null && tileKey(selected.tile) === tileKey(tile));
    return b;
  }));
  $('sides').hidden = !(myTurn && selected);
  if (selected) {
    const { chain } = game;
    // A fila dobra na mesa: o nome do lado vem de onde cada ponta está desenhada.
    const [l, r] = [tips[0], tips.at(-1)];
    const names = Math.abs(l.y - r.y) >= 1 ? ['em cima', 'embaixo'] : ['na esquerda', 'na direita'];
    const flip = Math.abs(l.y - r.y) >= 1 ? l.y > r.y : l.x > r.x;
    const side = (s, n, name) => el('button', { type: 'button', className: 'primary', textContent: `${n || 'Branco'} ${name}`, onclick: () => playTile(selected.tile, s) });
    const buttons = [side('L', chain[0][0], names[Number(flip)]), side('R', chain.at(-1)[1], names[Number(!flip)])];
    $('sides').replaceChildren(...(flip ? buttons.reverse() : buttons));
  }
  // Com a pedra escolhida, também dá para tocar direto na ponta da mesa.
  const picking = myTurn && selected !== null && game.chain.length > 1;
  for (const node of tileNodes.values()) { node.classList.remove('tip'); node.onclick = null; }
  for (const tag of endTags) tag.classList.toggle('tip', myTurn && selected !== null);
  if (picking) [['L', game.chain[0]], ['R', game.chain.at(-1)]].forEach(([s, t]) => {
    const node = tileNodes.get(tileKey(t));
    node.classList.add('tip');
    node.onclick = () => playTile(selected.tile, s);
  });
}

function explain() {
  const { chain, openWith } = state.game;
  if (chain.length) {
    const [l, r] = [chain[0][0], chain.at(-1)[1]];
    hint = `Não cabe: ${l === r ? `as duas pontas são ${endName(l)}` : `as pontas são ${endName(l)} e ${endName(r)}`}`;
  } else hint = openWith !== null ? `Você precisa sair com a carroça de ${openWith}` : 'Você precisa sair com uma carroça';
  clearTimeout(explain.timer);
  explain.timer = setTimeout(() => { hint = null; if (state?.game) renderStatus(); }, 4000);
  renderStatus();
}

function choose(move) {
  if (move.sides.length === 1) return playTile(move.tile, move.sides[0]);
  selected = selected && tileKey(selected.tile) === tileKey(move.tile) ? null : move;
  renderHand(true);
  renderStatus();
}

// A pedra responde ao toque na hora, sem esperar a internet confirmar.
function playTile(tile, side) {
  if ($('table').classList.contains('sent')) return;
  $('table').classList.add('sent');
  const i = state.game.hand.findIndex((t) => tileKey(t) === tileKey(tile));
  $('hand').children[i]?.classList.add('going');
  send({ t: 'play', tile, side });
}

function renderStatus() {
  const { game, seats, you } = state;
  const mine = game.canAct;
  const opening = game.phase === 'playing' && !game.chain.length;
  const secs = turnEndsAt === null ? null : Math.max(0, Math.ceil((turnEndsAt - Date.now()) / 1000));
  $('table').classList.toggle('timed', timed && secs !== null && game.phase === 'playing');
  let text = '';
  if (mine && hint) text = hint;
  else if (mine && !game.moves.length) text = 'Você não tem peça para jogar. Passando…';
  else if (mine && selected) text = 'Em qual ponta?';
  else if (mine && opening && game.openWith !== null) text = `Você sai com a carroça de ${game.openWith}`;
  else if (mine && opening) text = game.moves[0].tile[0] === game.moves[0].tile[1] ? 'Sua dupla ganhou: saia com a carroça que quiser' : 'Ninguém da dupla tem carroça: saia com qualquer pedra';
  else if (mine) text = 'Sua vez';
  else if (opening) text = `${game.openers.map((s) => seats[s].name).join(' ou ')} ${game.openers.length > 1 ? 'podem sair' : 'vai sair'}`;
  else if (game.phase === 'playing') text = `Vez de ${seats[game.turn].name}`;
  if (opening && game.openWith !== null && game.openWith !== 6) {
    text = `A carroça de 6 está no dorme. ${mine ? text : `${seats[game.turn].name} sai com a de ${game.openWith}`}`;
  }
  if (mine && game.moves.length && secs !== null && secs <= 20) text += ` (${secs}s)`;
  $('status').classList.toggle('mine', mine);
  if ($('status').textContent !== text) $('status').textContent = text;
  const clock = document.getElementById('clock');
  if (clock && secs !== null) clock.textContent = `${game.phase === 'matchEnd' ? 'Nova partida' : 'Próxima rodada'} em ${secs}s.`;
}

function closeResult() {
  clearTimeout(resultTimer);
  resultTimer = null;
  if ($('result').open) $('result').close();
}

function tallyText() {
  const { matches } = state.tally;
  const us = teamOf(state.you);
  return matches[0] + matches[1] ? `Partidas: ${matches[us]} a ${matches[1 - us]}` : '';
}

function renderResult() {
  const { game, seats, you, tally } = state;
  const dialog = $('result');
  if (!game.result) return closeResult();
  const { how, seat, team, value, stake, nextStake, tied, outcome, left, teamLeft } = game.result;
  const over = game.phase === 'matchEnd';
  const us = teamOf(you);
  const score = `${Math.max(...game.points)} a ${Math.min(...game.points)}`;

  const redeal = team === null; // 4 buchas: ninguém pontua e as pedras voltam
  const won = team === us;
  const winners = won ? 'Vocês' : redeal ? '' : duo(team);
  const title = redeal ? 'Rodada reiniciada' : {
    buchuda: 'Buchuda!',
    partida: `${winners} ${won ? 'venceram' : 'ganharam'} a partida${won ? '!' : ''}`,
  }[outcome] ?? `${winners} ganharam a rodada${won ? '!' : ''}`;

  const who = seat === you ? 'Você' : seats[seat].name;
  const deed = {
    simples: 'bateu', bucha: 'bateu de carroça', 'la-e-lo': 'bateu lá e lô', 'la-e-lo-bucha': 'bateu lá e lô de carroça', trancado: 'trancou o jogo',
    'quatro-buchas': 'recebeu 4 carroças', 'cinco-buchas': 'recebeu 5 carroças ou mais',
  }[how];
  const gained = redeal ? 'Ninguém pontua e as pedras são dadas de novo.' : `+${value} ${value === 1 ? 'ponto' : 'pontos'} para ${won ? 'vocês' : duo(team)}${stake > 1 ? ', porque a rodada valia dobrado' : ''}.`;
  const reason = how !== 'trancado' ? ''
    : tied ? `Empate em ${teamLeft[0]} pintas: perde a dupla de quem trancou. `
      : `${won ? 'Vocês tinham' : `${duo(team)} tinham`} menos pintas na mão: ${teamLeft[team]} contra ${teamLeft[1 - team]}. `;
  const hero = el('div', { className: 'deed' }, avatarSvg(seats[seat].avatar),
    el('div', {}, el('strong', { textContent: `${who} ${deed}` }), el('span', { textContent: reason + gained })));
  hero.style.setProperty('--team', teamColor(seat));

  let next = '';
  if (!over && nextStake > 1) {
    const why = tied ? 'o jogo trancou empatado' : `${seat === you ? 'você' : who} recebeu 4 carroças`;
    next = el('div', { className: 'next' }, el('strong', { textContent: 'A próxima vale dobrado' }), el('span', { textContent: `Porque ${why}.` }));
  } else if (over) {
    const n = tally.buchudas[team];
    next = el('p', { textContent: [`Terminou em ${score}.`, n ? `${n} ${n === 1 ? 'buchuda' : 'buchudas'} dessa dupla nesta sala.` : ''].join(' ') });
  }

  const actions = el('div', { className: 'actions' });
  if (over && seats[you].host) {
    actions.append(
      el('button', { className: 'primary', textContent: 'Começar nova partida', onclick: () => send({ t: 'start' }) }),
      el('button', { className: 'draw', textContent: 'Sortear as duplas', onclick: () => send({ t: 'draw' }) }),
      el('button', { textContent: 'Voltar à sala', onclick: () => send({ t: 'lobby' }) }),
    );
  } else if (!over) {
    const done = seats[you].ready;
    const waiting = seats.filter((s) => s.online && !s.ready).map((s) => s.name);
    actions.append(
      el('button', { className: done ? '' : 'primary', disabled: done, textContent: done ? 'Você está pronto' : 'Pronto', onclick: () => send({ t: 'ready' }) }),
      el('span', { className: 'waiting', textContent: done ? `Esperando ${waiting.join(', ')}.` : redeal ? '' : `${team === us ? 'Sua dupla sai' : `${duo(team)} saem`} na próxima.` }),
    );
  }
  actions.append(el('small', { id: 'clock' }));

  const row = (label, tiles, face) => el('div', { className: 'left' }, el('b', {}, ...(face ? [avatarSvg(face)] : []), label), ...tiles.map((t) => tileSvg(t, true)));
  // Uma coluna por dupla, na cor dela, com a soma do que sobrou.
  const pair = (t) => {
    const node = el('div', { className: 'duo' },
      el('h3', {}, t === us ? 'Sua dupla' : 'Adversários', el('span', { textContent: `${left[t] + left[t + 2]} ${left[t] + left[t + 2] === 1 ? 'pinta' : 'pintas'}` })),
      ...(t === us ? [you, (you + 2) % 4] : [t, t + 2]).map((i) => row(`${i === you ? 'Você' : seats[i].name}: ${game.reveal[i].length ? left[i] : 'bateu'}`, game.reveal[i], seats[i].avatar)));
    node.style.setProperty('--team', teamColor(t));
    return node;
  };
  dialog.classList.toggle('buchuda', outcome === 'buchuda');
  for (const node of [...dialog.children]) if (node.id !== 'say') node.remove(); // quem está escrevendo não perde o texto
  dialog.prepend(
    el('div', {}, el('h2', { textContent: title, className: outcome === 'buchuda' ? 'fat' : '' }), hero, scoreTile(), next, actions),
    el('div', { className: 'hands' },
      pair(us), pair(1 - us),
      row('Dorme', game.dorme)),
  );
  renderStatus();
  // A pausa deixa ver a última peça cair na mesa.
  if (!dialog.open) resultTimer ??= setTimeout(() => { dialog.showModal(); placeChat(); }, 1100);
}

/* ---------- Eventos ---------- */

$('home-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('name').value.trim();
  store.set('localStorage', 'nome', name);
  store.set('localStorage', 'avatar', avatar);
  // Enter no campo de código deve entrar na sala, não criar outra.
  const typed = $('code').value.trim();
  const action = urlCode() ? 'join' : typed ? 'code' : e.submitter?.value;
  if (action === 'join') return enter({ t: 'join', name, avatar, code: urlCode() });
  if (e.submitter?.value === 'code' && !typed) return toast('Digite o código da sala.');
  if (action === 'code') return enter({ t: 'join', name, avatar, code: typed });
  enter({ t: 'create', name, avatar });
});
$('go-create').onclick = () => { history.replaceState(null, '', location.pathname); renderHome(); };
$('resume-old').onclick = () => enter({ t: 'resume', code: urlCode(), token: saved('localStorage', urlCode()) });
$('start').onclick = () => send({ t: 'start' });
$('share').onclick = async () => {
  const url = `${location.origin}${location.pathname}?sala=${state.code}`;
  if (canShare) {
    try { return await navigator.share({ title: 'Buchuda', text: 'Bora jogar dominó? Entra na minha sala:', url }); }
    catch (err) { if (err.name === 'AbortError') return; } // sem folha de compartilhar: copia
  }
  try {
    await navigator.clipboard.writeText(url);
    $('share').textContent = 'Link copiado';
    setTimeout(() => { $('share').textContent = 'Copiar link da sala'; }, 2000);
  } catch {
    prompt('Copie o link da sala:', url); // sem HTTPS o navegador bloqueia a área de transferência
  }
};
for (const b of document.querySelectorAll('.leave')) {
  b.onclick = () => {
    if (state.game && state.game.phase !== 'matchEnd' && !confirm(isHosting() ? 'Sair da partida? Você criou a sala, então ela fecha para todos.' : 'Sair da partida? Um bot fica no seu lugar.')) return;
    send({ t: 'leave' });
  };
}
$('rules-toggle').onclick = () => {
  $('rules').hidden = !$('rules').hidden;
  $('rules-toggle').setAttribute('aria-expanded', !$('rules').hidden);
};
$('result').addEventListener('cancel', (e) => e.preventDefault());
new ResizeObserver(() => { if (state?.game) renderChain(); }).observe($('board'));
setInterval(() => { if (state?.game) renderStatus(); }, 500);

$('avatar').onclick = () => openAvatars($('avatars').hidden);
const SOUND = {
  tudo: ['Música e sons ligados', 'M9 18V6l10-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM19 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
  efeitos: ['Só os sons do jogo', 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5ZM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11'],
  mudo: ['Tudo mudo', 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5ZM16 9.5l5 5M21 9.5l-5 5'],
};
function renderSound() {
  const [label, path] = SOUND[soundMode()];
  for (const b of document.querySelectorAll('.sound')) {
    b.querySelector('path').setAttribute('d', path);
    b.setAttribute('aria-label', `Som: ${label}. Trocar`);
  }
}
for (const b of document.querySelectorAll('.theme')) {
  b.onclick = () => window.toggleTheme();
  const sound = b.cloneNode();
  sound.className = 'theme sound';
  const svg = b.querySelector('svg').cloneNode();
  svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
  sound.append(svg);
  sound.onclick = () => { nextSoundMode(); renderSound(); toast(SOUND[soundMode()][0]); };
  b.before(sound);
}
renderSound();
document.addEventListener('visibilitychange', keepAwake);
function renderEnds() {
  const on = store.get('localStorage', 'pontas') !== 'nao';
  $('table').classList.toggle('no-ends', !on);
  $('ends-toggle').setAttribute('aria-pressed', on);
  return on;
}
$('ends-toggle').onclick = () => {
  store.set('localStorage', 'pontas', $('table').classList.contains('no-ends') ? 'sim' : 'nao');
  toast(renderEnds() ? 'Números das pontas ligados' : 'Números das pontas desligados');
};
renderEnds();
$('say-toggle').onclick = () => openChat(!$('say').classList.contains('open'));
$('chat-close').onclick = () => { openChat(false); $('say-toggle').focus(); };
$('talk').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('talk-text').value.trim();
  if (!text) return;
  if (ws?.readyState !== WebSocket.OPEN || ws.offline) return toast('Sem conexão agora. Sua mensagem continua escrita.');
  send({ t: 'say', text });
  lastTalk = text;
  $('talk-text').value = '';
});
$('phrases').append(...PHRASES.map((textContent, n) => el('button', { type: 'button', textContent, onclick: () => { send({ t: 'say', n }); openChat(false); } })));
const HITS = [
  { name: 'Simples', how: 'Pedra comum numa ponta', tile: [5, 2], ends: [5] },
  { name: 'De carroça', how: 'Carroça numa ponta', tile: [5, 5], ends: [5] },
  { name: 'Lá e lô', how: 'Pedra que serve nas duas pontas', tile: [3, 5], ends: [3, 5] },
  { name: 'Lá e lô de carroça', how: 'Carroça que serve nas duas pontas', tile: [4, 4], ends: [4, 4] },
];
for (const node of document.querySelectorAll('.points')) {
  node.append(el('h2', { textContent: 'Quanto vale cada batida' }), el('ul', {}, ...HITS.map(({ name, how, tile, ends }, i) => {
    const value = el('b', { textContent: i + 1 });
    value.setAttribute('aria-label', i ? `${i + 1} pontos` : '1 ponto');
    // A última pedra entre as pontas da mesa em que ela serve.
    const end = (n) => el('i', { textContent: n });
    const art = el('div', { className: 'hit', ariaHidden: 'true' }, end(ends[0]), tileSvg(tile, tile[0] === tile[1]), ...(ends.length > 1 ? [end(ends[1])] : []));
    return el('li', {}, art, el('span', { textContent: name }), value, el('small', { textContent: how }));
  })));
}
// Duas duplas sorteadas a cada visita.
$('crew').append(...[...AVATARS].sort(() => Math.random() - 0.5).slice(0, 4).map((a) => avatarSvg(a.id)));
$('felt-tiles').append(...[[4, 1], [1, 6], [6, 6], [6, 3], [3, 5]].map((t) => tileSvg(t, t[0] === t[1])));
$('emblem').append(tileSvg([6, 0]));
$('name').value = store.get('localStorage', 'nome') ?? '';
const mine = urlCode() && saved('sessionStorage', urlCode());
if (mine) {
  session = { code: urlCode(), token: mine };
  connect({ t: 'resume', ...session });
  toast('Voltando para a sua partida…', true);
  // A sala pode demorar ou não existir mais: a tela nunca fica vazia esperando por ela.
  setTimeout(() => { if (!state) render(); }, 1500);
} else {
  render();
}
if (MODE === 'p2p') loadPeer().catch(() => { /* tenta de novo ao entrar numa sala */ });
