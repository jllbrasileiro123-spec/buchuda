// Pensar na frente: o bot inventa mãos possíveis para os outros, respeitando o que já saiu e quem
// passou em quê, joga cada uma até o fim da rodada e vê com qual pedra ganha mais pontos.
// Ele não olha a mão de ninguém: só usa o que está em `view`.
import { SEATS, VALUE, finishKind, fullSet, pips, teamOf } from './game.js';

const same = ([a, b], [x, y]) => (a === x && b === y) || (a === y && b === x);

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// Uma distribuição possível das pedras que ninguém viu; o que sobra é o dorme.
function deal(view, seat, unseen) {
  const others = [1, 2, 3].map((k) => (seat + k) % SEATS).sort((a, b) => view.voids[b].length - view.voids[a].length);
  for (let attempt = 0; attempt < 30; attempt++) {
    let pool = shuffle([...unseen]);
    const hands = [];
    hands[seat] = view.hand;
    for (const s of others) {
      // Nas últimas tentativas aceita qualquer pedra, para nunca ficar sem resposta.
      const fits = attempt < 29 ? pool.filter((t) => !t.some((n) => view.voids[s].includes(n))) : pool;
      if (fits.length < view.counts[s]) break;
      hands[s] = fits.slice(0, view.counts[s]);
      pool = pool.filter((t) => !hands[s].includes(t));
    }
    if (others.every((s) => hands[s])) return hands;
  }
  return null;
}

// Joga até o fim da rodada e devolve os pontos: positivos para a dupla 0, negativos para a 1.
function playOut(start, seat, first, ends) {
  const hands = [...start];
  let [L, R] = ends ?? [null, null];
  let turn = seat;
  let next = first;
  let passes = 0;
  let last = seat;
  for (;;) {
    if (!next) {
      let best = -1;
      for (const tile of hands[turn]) {
        const [a, b] = tile;
        const l = a === L || b === L;
        const r = a === R || b === R;
        if (!l && !r) continue;
        const score = a + b + (a === b ? 5 : 0) + Math.random() * 6;
        if (score > best) { best = score; next = { tile, side: l && r ? (Math.random() < 0.5 ? 'L' : 'R') : l ? 'L' : 'R' }; }
      }
    }
    if (next) {
      const { tile, side } = next;
      const [a, b] = tile;
      const open = { L, R };
      if (L === null) [L, R] = tile;
      else if (side === 'L') L = a === L ? b : a;
      else R = a === R ? b : a;
      hands[turn] = hands[turn].filter((t) => t !== tile);
      last = turn;
      passes = 0;
      if (!hands[turn].length) return VALUE[finishKind(tile, open)] * (teamOf(turn) === 0 ? 1 : -1);
    } else if (++passes === SEATS) {
      const left = hands.map(pips);
      const diff = left[1] + left[3] - left[0] - left[2];
      // Empatou nas pintas: perde a dupla de quem trancou.
      return VALUE.trancado * (diff === 0 ? (teamOf(last) === 0 ? -1 : 1) : Math.sign(diff));
    }
    next = null;
    turn = (turn + 1) % SEATS;
  }
}

// Média de pontos de cada jogada possível, em `times` mãos imaginadas. As mesmas mãos valem para
// todas as jogadas, para a comparação ser justa.
export function imagine(view, seat, options, times) {
  const seen = [...view.chain, ...view.hand];
  const unseen = fullSet().filter((t) => !seen.some((s) => same(s, t)));
  const ends = view.chain.length ? [view.chain[0][0], view.chain[view.chain.length - 1][1]] : null;
  const sign = teamOf(seat) === 0 ? 1 : -1;
  const sums = options.map(() => 0);
  let done = 0;
  for (let i = 0; i < times; i++) {
    const hands = deal(view, seat, unseen);
    if (!hands) continue;
    done++;
    options.forEach((o, k) => { sums[k] += sign * playOut(hands, seat, o, ends); });
  }
  return sums.map((s) => (done ? s / done : 0));
}
