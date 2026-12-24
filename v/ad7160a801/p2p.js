// Jogo sem servidor: o navegador de quem cria a sala roda as regras (src/rooms.js) e os outros
// se conectam direto nele por WebRTC. O serviço da PeerJS só apresenta um navegador ao outro.
// P2PSocket imita a parte do WebSocket que client.js usa.

const PREFIX = 'buchuda-mesa-';
const PING = 5000;
const SILENCE = 16_000; // sem sinal por esse tempo, a conexão é dada como perdida
const DIAL = 12_000;
const JOIN_LIMIT = 40_000;
const RESUME_LIMIT = 90_000;
const SAVE_LIMIT = 2 * 60 * 60_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const saveKey = (code) => `mesa2:${code}`;
const storage = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* segue sem salvar */ } },
  drop(key) { try { localStorage.removeItem(key); } catch { /* idem */ } },
};

let library = null;
export function loadPeer() {
  library ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('peerjs.min.js', import.meta.url).href;
    script.onload = () => resolve(window.Peer);
    script.onerror = () => { library = null; script.remove(); reject(new Error('peerjs')); };
    document.head.append(script);
  });
  return library;
}

// Resolve quando o nome fica registrado no serviço de apresentação.
async function openPeer(id) {
  const Peer = await loadPeer();
  return new Promise((resolve, reject) => {
    const peer = new Peer(id, { debug: 0 });
    const fail = (err) => { clearTimeout(timer); peer.destroy(); reject(err); };
    const timer = setTimeout(() => fail(new Error('timeout')), DIAL);
    peer.once('open', () => { clearTimeout(timer); peer.off('error', fail); resolve(peer); });
    peer.on('error', fail);
  });
}

/* ---------- Quem cria a sala ---------- */

let hosting = null; // { peer, code, rooms, close }
export const isHosting = () => hosting !== null;

async function startHost(code, open) {
  const [{ Rooms }, peer] = await Promise.all([import('./src/rooms.js'), openPeer(PREFIX + code)]);
  const guests = new Set();
  const rooms = new Rooms({}, (room) => storage.set(saveKey(code), { at: Date.now(), room: room.snapshot() }));

  peer.on('error', () => { /* falha ao apresentar alguém não afeta quem já está na mesa */ });
  // Sem o serviço de apresentação a partida continua, mas ninguém novo entra: volta a registrar.
  peer.on('disconnected', async () => {
    await sleep(2000);
    if (!peer.destroyed && peer.disconnected) peer.reconnect();
  });
  peer.on('connection', (conn) => {
    const client = {
      room: null,
      player: null,
      seen: Date.now(),
      send: (msg) => { if (conn.open) conn.send(msg); },
      close: (closeCode) => { client.send({ t: 'close', code: closeCode }); setTimeout(() => conn.close(), 300); },
      drop: () => { guests.delete(client); client.room?.detach(client); conn.close(); },
    };
    guests.add(client);
    conn.on('data', (msg) => {
      client.seen = Date.now();
      if (msg === null || typeof msg !== 'object' || msg.t === 'pong' || msg.t === 'create') return;
      rooms.receive(client, msg);
    });
    conn.on('close', client.drop);
    conn.on('error', client.drop);
  });

  // No celular, ir ao WhatsApp mandar o link congela esta aba, e o registro da sala pode morrer
  // sem aviso. Na volta, registra de novo na hora; quem já está na mesa não é afetado.
  let hiddenAt = 0;
  const wake = () => {
    if (document.visibilityState !== 'visible') { hiddenAt = Date.now(); return; }
    if (peer.destroyed || !hiddenAt || Date.now() - hiddenAt < 5000) return;
    if (!peer.disconnected) peer.disconnect();
    peer.reconnect();
  };
  document.addEventListener('visibilitychange', wake);

  let lastTick = Date.now();
  const beat = setInterval(() => {
    const now = Date.now();
    // O celular congelou esta aba: o silêncio foi nosso, não dos convidados.
    const slept = now - lastTick > 2 * PING;
    lastTick = now;
    for (const client of [...guests]) {
      if (slept) client.seen = now;
      if (now - client.seen > SILENCE) client.drop();
      else client.send({ t: 'ping' });
    }
  }, PING);

  hosting = {
    peer, code, rooms,
    close() {
      hosting = null;
      clearInterval(beat);
      document.removeEventListener('visibilitychange', wake);
      storage.drop(saveKey(code));
      for (const client of guests) {
        client.send({ t: 'left' });
        client.send({ t: 'error', msg: 'Quem criou a sala saiu, e ela fechou.' });
      }
      rooms.close();
      setTimeout(() => peer.destroy(), 800); // dá tempo de o aviso chegar
    },
  };
  open(rooms);
}

/* ---------- Conexão vista pelo client.js ---------- */

export class P2PSocket {
  constructor() {
    this.readyState = 0;
    this.link = null; // { send, close }
    this.attempt = 0;
    setTimeout(() => { this.readyState = 1; this.onopen?.(); });
  }

  emit(msg) { setTimeout(() => this.onmessage?.({ data: JSON.stringify(msg) })); }

  end(code = 1006) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.unlink();
    this.onclose?.({ code });
  }

  unlink() {
    this.attempt++;
    const { link } = this;
    this.link = null;
    link?.close();
  }

  send(text) {
    const msg = JSON.parse(text);
    if (['create', 'join', 'resume'].includes(msg.t)) {
      this.unlink();
      this.enter(msg, this.attempt).catch(() => this.end());
    } else if (this.link) {
      this.link.send(msg);
    } else if (msg.t === 'leave') {
      this.unlink();
      this.emit({ t: 'left' });
    }
  }

  async enter(msg, attempt) {
    if (msg.t === 'create') return this.host(msg);
    const code = String(msg.code ?? '').trim().toUpperCase();
    if (hosting?.code === code) return this.sitLocal(hosting.rooms, msg);
    // Quem criou a sala recarregou a página: retoma a partida de onde parou.
    const saved = msg.t === 'resume' && storage.get(saveKey(code));
    if (saved && Date.now() - saved.at < SAVE_LIMIT && saved.room.owner === msg.token) {
      for (let i = 0; i < 4 && attempt === this.attempt; i++) {
        try {
          return await startHost(code, (rooms) => { rooms.restore(saved.room); this.sitLocal(rooms, msg); });
        } catch { await sleep(1500); } // o nome antigo leva um instante para ser liberado
      }
    }
    return this.join({ ...msg, code }, attempt);
  }

  async host(msg) {
    hosting?.close();
    const { randomCode } = await import('./src/rooms.js');
    const code = randomCode();
    await startHost(code, (rooms) => this.sitLocal(rooms, msg, code));
  }

  // O próprio criador da sala joga sem passar pela rede.
  sitLocal(rooms, msg, code) {
    const client = {
      room: null,
      player: null,
      send: (out) => {
        this.emit(out);
        // Depois de Room.leave terminar: fechar no meio dele deixaria a sala viva.
        if (out.t === 'left') { this.link = null; setTimeout(() => hosting?.rooms === rooms && hosting.close()); }
      },
      close: (closeCode) => this.end(closeCode),
    };
    this.link = {
      send: (m) => rooms.receive(client, m),
      close: () => client.room?.detach(client),
    };
    rooms.receive(client, msg, code);
    if (!client.room && msg.t === 'create') hosting?.close();
  }

  async join(msg, attempt) {
    const resume = msg.t === 'resume';
    const limit = Date.now() + (resume ? RESUME_LIMIT : JOIN_LIMIT);
    const current = () => attempt === this.attempt;
    if (!resume) this.emit({ t: 'info', msg: 'Entrando na sala…' });
    const hint = setTimeout(() => current() && this.emit({
      t: 'info', msg: 'Procurando a sala. Quem criou precisa estar com o jogo aberto na tela.',
    }), 6000);
    try {
      while (current() && Date.now() < limit) {
        const found = await this.dial(msg.code).catch(() => null);
        if (found && !current()) return found.peer.destroy();
        if (found) return this.useGuestLink(found, msg);
        await sleep(1200);
      }
    } finally {
      clearTimeout(hint);
    }
    if (!current()) return;
    this.emit({ t: 'error', during: msg.t, keep: true, msg: resume
      ? 'A sala não respondeu. Quem criou precisa estar com o jogo aberto.'
      : 'Sala não encontrada. Confira o código e se quem criou está com o jogo aberto.' });
  }

  async dial(code) {
    const peer = await openPeer(`buchuda-${crypto.randomUUID()}`);
    return new Promise((resolve, reject) => {
      const fail = () => { clearTimeout(timer); peer.destroy(); reject(new Error('sem resposta')); };
      const timer = setTimeout(fail, DIAL);
      peer.on('error', () => { if (!conn.open) fail(); });
      const conn = peer.connect(PREFIX + code, { reliable: true, serialization: 'json' });
      conn.once('open', () => { clearTimeout(timer); resolve({ peer, conn }); });
    });
  }

  useGuestLink({ peer, conn }, msg) {
    let seen = Date.now();
    const lost = () => { if (this.link === link) this.end(); };
    const watch = setInterval(() => { if (Date.now() - seen > SILENCE) lost(); }, 3000);
    const link = {
      send: (m) => { if (conn.open) conn.send(m); },
      close: () => { clearInterval(watch); setTimeout(() => peer.destroy(), 300); },
    };
    this.link = link;
    conn.on('data', (m) => {
      seen = Date.now();
      if (this.link !== link) return;
      if (m.t === 'ping') return link.send({ t: 'pong' });
      if (m.t === 'close') return this.end(m.code);
      this.emit(m);
    });
    conn.on('close', lost);
    conn.on('error', lost);
    link.send(msg);
  }
}
