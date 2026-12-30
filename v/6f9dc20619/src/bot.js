// O bot recebe a mesma visão que um jogador humano recebe: não enxerga a mão de ninguém.
import { SEATS, fullSet, teamOf } from './game.js';
import { imagine } from './imagina.js';

// AJUSTES DO BOT. Mude os números e rode `npm run bots` para ver se ele ficou mais difícil.
// Quanto maior o número, mais ele liga para aquilo. Explicação de cada um em COMO-FUNCIONA.md.
export const PESOS = {
  pintas: 0.12, // por pinta da pedra: soltar as pesadas
  bucha: 1.2, // soltar bucha cedo
  variedade: 0.9, // por ponta que ele ainda consegue jogar depois
  dupla: 1.2, // o parceiro conseguir jogar
  proximo: -2.4, // o adversário que joga logo depois conseguir jogar (negativo: evita)
  outro: -1, // o outro adversário conseguir jogar
};

// PENSAR NA FRENTE. Quantas mãos ele imagina antes de cada jogada. É o que mais deixa difícil.
//   0 = desligado, só usa os PESOS. 800 = difícil. Abaixo de 100 o palpite vira sorte e ele piora.
export const PENSAR = { maos: 800, peso: 10 }; // peso: quanto vale 1 ponto imaginado perto dos PESOS

// REGRAS SUAS. Devolva um número: positivo faz o bot querer a jogada, negativo faz evitar.
//   view: tudo que o bot pode saber (mão, mesa, pedras de cada um, quem passou em quê, placar)
//   seat: o lugar dele; tile: a pedra; rest: a mão que sobra; open: as duas pontas depois da jogada
//   ends: as pontas antes da jogada, { L, R }, ou null se ele está saindo
//   canPlay(lugar): chance, de 0 a 1, de aquela pessoa conseguir jogar depois
function minhasRegras({ view, seat, tile, rest, open, ends, canPlay }) {
  return 0;
}

export function chooseMove(view, seat) {
  const options = view.moves.flatMap(({ tile, sides }) => sides.map((side) => ({ tile, side })));
  const think = PENSAR.maos > 0 && options.length > 1;
  const points = think ? imagine(view, seat, options, PENSAR.maos) : null;
  let best = null;
  options.forEach(({ tile, side }, i) => {
    const score = rate(view, seat, tile, side) + (points ? points[i] * PENSAR.peso : 0);
    if (!best || score > best.score) best = { tile, side, score };
  });
  return best;
}

function rate(view, seat, tile, side) {
  const { chain, hand } = view;
  let open;
  if (chain.length === 0) {
    open = tile;
  } else {
    const L = chain[0][0];
    const R = chain[chain.length - 1][1];
    const joint = side === 'L' ? L : R;
    const fresh = tile[0] === joint ? tile[1] : tile[0];
    open = side === 'L' ? [fresh, R] : [L, fresh];
  }

  const rest = hand.filter((t) => t !== tile);
  const seen = [...chain, ...hand];
  const unseen = fullSet().filter(([a, b]) =>
    !seen.some(([x, y]) => (x === a && y === b) || (x === b && y === a)));

  // Chance de cada um conseguir jogar nas pontas que esta jogada deixa. O bot também não sabe
  // o que está no dorme: essas pedras entram na conta como qualquer outra não vista.
  const canPlay = (s) => {
    const known = view.voids[s];
    const pool = unseen.filter((t) => !t.some((n) => known.includes(n)));
    const fits = pool.filter((t) => open.some((n) => t.includes(n))).length;
    if (!pool.length || !fits) return 0;
    return 1 - (1 - fits / pool.length) ** view.counts[s];
  };

  let score = (tile[0] + tile[1]) * PESOS.pintas;
  if (tile[0] === tile[1]) score += PESOS.bucha;
  score += new Set(open.filter((n) => rest.some((t) => t.includes(n)))).size * PESOS.variedade;
  for (let step = 1; step < SEATS; step++) {
    const other = (seat + step) % SEATS;
    const ally = teamOf(other) === teamOf(seat);
    score += canPlay(other) * (ally ? PESOS.dupla : step === 1 ? PESOS.proximo : PESOS.outro);
  }
  const ends = chain.length ? { L: chain[0][0], R: chain[chain.length - 1][1] } : null;
  return score + minhasRegras({ view, seat, tile, rest, open, ends, canPlay });
}
