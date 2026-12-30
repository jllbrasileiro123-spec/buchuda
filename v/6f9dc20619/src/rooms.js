// Salas: assentos, reconexão, temporizadores e distribuição do estado.
import { randomInt, randomToken } from './random.js';
import { RuleError, SEATS, legalMoves, newMatch, nextRound, pass, play, viewFor } from './game.js';
import { chooseMove } from './bot.js';
import { isHint } from './talk.js';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sem I, L, O, 0 e 1
const BOT_NAMES = ['Tião', 'Zefa', 'Nando', 'Cida'];
const DEFAULT_AVATAR = 'moleque';
const PHRASES = 6; // frases prontas; o texto fica no client.js
const TALK = 120; // tamanho máximo de uma mensagem
const TALK_LOG = 50; // mensagens guardadas para quem chega ou volta
const BURST = 6; // mensagens por pessoa a cada 5 s
const MAX_ROOMS = 500;

export const DEFAULT_TIMING = {
  bot: 800,
  pass: 900,
  turn: 30_000, // humano conectado; depois disso o bot joga por ele
  offline: 8_000, // humano desconectado
  nextRound: 30_000, // limite para todos darem Pronto; depois disso a rodada começa
  nextMatch: 30_000, // dá tempo de escolher se sorteia as duplas
  lobbyGrace: 3 * 60_000,
  emptyRoom: 10 * 60_000,
};

export const randomCode = () => Array.from({ length: 5 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');

export class Rooms {
  // `onChange` recebe a sala a cada mudança; o modo p2p usa para salvar a partida.
  constructor(timing = {}, onChange = null) {
    this.onChange = onChange;
    this.timing = { ...DEFAULT_TIMING, ...timing };
    this.rooms = new Map();
  }

  // Porta de entrada das mensagens, vindas do WebSocket ou de outro navegador.
  receive(client, msg, code) {
    try {
      if (client.room) client.room.handle(client, msg);
      else if (msg.t === 'create') this.create(client, msg, code);
      else if (msg.t === 'join') this.join(client, msg);
      else if (msg.t === 'resume') this.resume(client, msg);
      else throw new RuleError('Entre em uma sala primeiro.');
    } catch (err) {
      if (!(err instanceof RuleError)) throw err;
      client.send({ t: 'error', msg: err.message, during: String(msg.t) });
    }
  }

  create(client, { name, avatar }, code) {
    if (this.rooms.size >= MAX_ROOMS) throw new RuleError('Servidor cheio. Tente mais tarde.');
    const who = cleanName(name);
    code ??= randomCode();
    while (this.rooms.has(code)) code = randomCode();
    this.open(code).sit(client, who, cleanAvatar(avatar));
  }

  open(code) {
    const room = new Room(code, this.timing, () => this.rooms.delete(code), this.onChange);
    this.rooms.set(code, room);
    return room;
  }

  restore(data) {
    this.open(data.code).load(data);
  }

  close() {
    for (const room of [...this.rooms.values()]) room.destroy();
  }

  join(client, { code, name, avatar }) {
    this.find(code).sit(client, cleanName(name), cleanAvatar(avatar));
  }

  resume(client, { code, token }) {
    this.find(code).resume(client, token);
  }

  find(code) {
    const room = typeof code === 'string' && this.rooms.get(code.trim().toUpperCase());
    if (!room) throw new RuleError('Sala não encontrada. Confira o código.');
    return room;
  }
}

const cleanText = (text, max) => (typeof text === 'string'
  ? [...text.normalize('NFC').replace(/[\p{Cc}\p{Cs}\p{Co}\p{Cn}\u202A-\u202E\u2066-\u2069\s]+/gu, ' ').trim()].slice(0, max).join('') : '');

function cleanName(name) {
  const text = cleanText(typeof name === 'string' ? name.replace(/\p{C}+/gu, ' ') : '', 16);
  if (!text) throw new RuleError('Digite seu nome.');
  return text;
}

// Só o formato: quem não conhece o avatar desenha o padrão. Os dos bots têm hífen e não passam.
const cleanAvatar = (id) => (typeof id === 'string' && /^[a-z]{2,16}$/.test(id) ? id : DEFAULT_AVATAR);

class Room {
  constructor(code, timing, onEmpty, onChange) {
    Object.assign(this, { code, timing, onEmpty, onChange });
    this.seats = Array(SEATS).fill(null); // { name, avatar, token, client, bot, graceTimer }
    this.host = null; // token
    this.owner = null; // token de quem criou a sala; não muda
    this.game = null;
    this.ready = new Set(); // tokens de quem deu Pronto para a próxima rodada
    this.tally = { matches: [0, 0], buchudas: [0, 0] }; // partidas vencidas nesta sala
    this.chat = []; // { seat, name, text } ou { seat, name, n } para frase pronta
    this.timer = null;
    this.deadline = null;
    this.emptyTimer = null;
  }

  sit(client, name, avatar) {
    let seat = this.seats.indexOf(null);
    if (seat < 0) seat = this.seats.findIndex((s) => s.bot); // quem chega atrasado assume um bot
    if (seat < 0) throw new RuleError('A mesa já tem 4 jogadores.');
    const player = { name, avatar, token: randomToken(), client: null, bot: false };
    this.seats[seat] = player;
    this.host ??= player.token;
    this.owner ??= player.token;
    this.attach(client, player);
  }

  resume(client, token) {
    const player = typeof token === 'string' && this.seats.find((s) => s && !s.bot && s.token === token);
    if (!player) throw new RuleError('Seu lugar nesta sala não existe mais.');
    this.attach(client, player);
  }

  attach(client, player) {
    clearTimeout(player.graceTimer);
    clearTimeout(this.emptyTimer);
    this.emptyTimer = null;
    const old = player.client;
    player.client = client;
    client.room = this;
    client.player = player;
    if (old && old !== client) {
      old.room = old.player = null;
      old.close(4001, 'Aberto em outra aba');
    }
    client.send({ t: 'joined', code: this.code, token: player.token });
    client.send({ t: 'chat', log: this.chat });
    this.update();
  }

  snapshot() {
    const { code, host, owner, game, tally, chat } = this;
    return { code, host, owner, game, tally, chat, seats: this.seats.map((s) => s && { name: s.name, avatar: s.avatar, token: s.token, bot: s.bot }) };
  }

  // Volta de um snapshot com todo mundo desconectado, esperando cada um retomar o lugar.
  load({ host, owner, game, tally, seats, chat = [] }) {
    Object.assign(this, { host, owner, game, tally, chat });
    this.seats = seats.map((s) => s && { ...s, client: null });
    if (game) return;
    for (const s of this.seats) if (s) s.graceTimer = setTimeout(() => this.remove(s), this.timing.lobbyGrace);
  }

  // Conexão caiu: o lugar continua reservado.
  detach(client) {
    const { player } = client;
    if (!player || player.client !== client) return;
    player.client = null;
    client.room = client.player = null;
    if (!this.game) {
      player.graceTimer = setTimeout(() => this.remove(player), this.timing.lobbyGrace);
    }
    this.update();
  }

  leave(client) {
    const { player } = client;
    client.room = client.player = null;
    client.send({ t: 'left' });
    this.remove(player);
  }

  remove(player) {
    const seat = this.seats.indexOf(player);
    if (seat < 0) return;
    clearTimeout(player.graceTimer);
    this.seats[seat] = this.game ? makeBot(this.freeBot(seat)) : null;
    this.update();
  }

  handle(client, msg) {
    const seat = this.seats.indexOf(client.player);
    switch (msg.t) {
      case 'leave':
        return this.leave(client);
      case 'play':
        if (!this.game) throw new RuleError('A partida ainda não começou.');
        if (!isTile(msg.tile) || !['L', 'R'].includes(msg.side)) throw new RuleError('Jogada inválida.');
        this.playTile(seat, msg.tile, msg.side);
        return this.update();
      case 'say': {
        const text = cleanText(msg.text, TALK);
        const ready = Number.isInteger(msg.n) && msg.n >= 0 && msg.n < PHRASES;
        if (!text && !ready) return;
        if (text && this.game?.phase === 'playing' && isHint(text)) {
          throw new RuleError('Durante a rodada não vale falar do jogo. Entre as rodadas pode.');
        }
        const { player } = client;
        const recent = (player.said ?? []).filter((at) => Date.now() - at < 5000);
        if (recent.length >= BURST) throw new RuleError('Muitas mensagens seguidas. Espere uns segundos.');
        player.said = [...recent, Date.now()];
        const what = text ? { text } : { n: msg.n };
        this.chat = [...this.chat, { seat, name: player.name, ...what }].slice(-TALK_LOG);
        for (const s of this.seats) s?.client?.send({ t: 'say', seat, ...what });
        this.onChange?.(this);
        return;
      }
      case 'ready':
        if (this.game?.phase !== 'roundEnd') return;
        this.ready.add(client.player.token);
        return this.update();
      case 'seat':
        if (this.game) throw new RuleError('Não dá para trocar de lugar durante a partida.');
        if (!Number.isInteger(msg.seat) || msg.seat < 0 || msg.seat >= SEATS) throw new RuleError('Lugar inválido.');
        if (this.seats[msg.seat]) throw new RuleError('Esse lugar já está ocupado.');
        this.seats[msg.seat] = this.seats[seat];
        this.seats[seat] = null;
        return this.update();
      case 'start':
        this.requireHost(client);
        if (this.game && this.game.phase !== 'matchEnd') return;
        this.seats = this.seats.map((s, i) => s ?? makeBot(i));
        for (const s of this.seats) clearTimeout(s.graceTimer);
        this.game = newMatch();
        return this.update();
      case 'draw': {
        this.requireHost(client);
        if (this.game?.phase !== 'matchEnd') return;
        // Quem está no lugar 0 troca de parceiro com um dos dois adversários: a dupla nunca se repete.
        const other = randomInt(2) ? 1 : 3;
        [this.seats[2], this.seats[other]] = [this.seats[other], this.seats[2]];
        this.tally = { matches: [0, 0], buchudas: [0, 0] }; // a contagem era das duplas antigas
        this.game = newMatch();
        this.update();
        for (const s of this.seats) s?.client?.send({ t: 'drawn' });
        return;
      }
      case 'lobby':
        this.requireHost(client);
        if (this.game?.phase !== 'matchEnd') return;
        this.game = null;
        this.seats = this.seats.map((s) => (s.bot || !s.client ? null : s));
        return this.update();
      default:
        throw new RuleError('Comando desconhecido.');
    }
  }

  // Depois de um sorteio o bot deste lugar pode estar sentado em outro.
  freeBot(seat) {
    const taken = (i) => this.seats.some((s) => s?.bot && s.name === BOT_NAMES[i]);
    return [seat, 0, 1, 2, 3].find((i) => !taken(i));
  }

  playTile(seat, tile, side) {
    play(this.game, seat, tile, side);
  }

  // A partida também pode acabar na distribuição, com 5 buchas na mão.
  countMatch() {
    if (this.game?.phase !== 'matchEnd' || this.game.counted) return;
    this.game.counted = true;
    const { result } = this.game;
    this.tally.matches[result.team]++;
    if (result.outcome === 'buchuda') this.tally.buchudas[result.team]++;
  }

  requireHost(client) {
    if (client.player.token !== this.host) throw new RuleError('Só quem comanda a sala pode fazer isso.');
  }

  update() {
    const humans = this.seats.filter((s) => s && !s.bot);
    const online = humans.filter((s) => s.client);
    if (humans.length === 0) return this.destroy();
    if (online.length && !online.some((s) => s.token === this.host)) this.host = online[0].token;
    if (online.length === 0) {
      // Ninguém olhando: congela a partida e descarta a sala se ninguém voltar.
      clearTimeout(this.timer);
      this.deadline = null;
      this.emptyTimer ??= setTimeout(() => this.destroy(), this.timing.emptyRoom);
      return;
    }
    // Bots e quem caiu não seguram a mesa.
    if (this.game?.phase !== 'roundEnd') this.ready.clear();
    else if (online.every((s) => this.ready.has(s.token))) {
      nextRound(this.game);
      this.ready.clear();
    }
    this.countMatch();
    this.schedule();
    this.broadcast();
  }

  destroy() {
    clearTimeout(this.timer);
    clearTimeout(this.emptyTimer);
    for (const s of this.seats) if (s) clearTimeout(s.graceTimer);
    this.onEmpty();
  }

  // Um único timer por sala, amarrado à situação atual. Só reinicia quando ela muda de fato,
  // para que uma reconexão alheia não dê tempo extra a quem está na vez.
  schedule() {
    const g = this.game;
    let key = null;
    let delay = 0;
    let action = null;
    if (g?.phase === 'playing') {
      // Na saída, a pessoa da dupla tem preferência sobre o bot.
      const seat = g.chain.length ? g.turn
        : g.openers.find((i) => this.seats[i].client) ?? g.turn;
      const s = this.seats[seat];
      if (legalMoves(g, seat).length === 0) {
        [key, delay, action] = ['pass', this.timing.pass, () => pass(g, seat)];
      } else {
        const kind = s.bot ? 'bot' : s.client ? 'turn' : 'offline';
        [key, delay, action] = [kind, this.timing[kind], () => {
          const move = chooseMove(viewFor(g, seat), seat);
          this.playTile(seat, move.tile, move.side);
        }];
      }
      key += `:${g.deal}:${g.chain.length}:${seat}`;
    } else if (g?.phase === 'roundEnd') {
      [key, delay, action] = [`next:${g.deal}`, this.timing.nextRound, () => nextRound(g)];
    } else if (g?.phase === 'matchEnd') {
      [key, delay, action] = [`match:${g.deal}`, this.timing.nextMatch, () => { this.game = newMatch(); }];
    }
    if (key !== null && key === this.timerKey && this.deadline !== null) return;
    clearTimeout(this.timer);
    this.timerKey = key;
    this.deadline = key === null ? null : Date.now() + delay;
    if (key === null) return;
    this.timer = setTimeout(() => {
      this.deadline = null;
      action();
      this.update();
    }, delay);
  }

  broadcast() {
    this.onChange?.(this);
    const seats = this.seats.map((s) => s && {
      name: s.name, avatar: s.avatar, bot: s.bot, online: s.bot || !!s.client, ready: s.bot || this.ready.has(s.token), host: s.token === this.host,
    });
    this.seats.forEach((s, seat) => {
      s?.client?.send({
        t: 'state',
        code: this.code,
        tally: this.tally,
        you: seat,
        seats,
        msLeft: this.deadline === null ? null : Math.max(0, this.deadline - Date.now()),
        game: this.game && viewFor(this.game, seat),
      });
    });
  }
}

function makeBot(seat) {
  return { name: BOT_NAMES[seat], avatar: `robo-${seat}`, token: null, client: null, bot: true };
}

const isTile = (t) => Array.isArray(t) && t.length === 2 && t.every((n) => Number.isInteger(n) && n >= 0 && n <= 6);
