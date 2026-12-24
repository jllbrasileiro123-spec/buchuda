// O bot recebe a mesma visão que um jogador humano recebe: não enxerga a mão de ninguém.
import { SEATS, fullSet, teamOf } from './game.js';

export function chooseMove(view, seat) {
  let best = null;
  for (const { tile, sides } of view.moves) {
    for (const side of sides) {
      const score = rate(view, seat, tile, side);
      if (!best || score > best.score) best = { tile, side, score };
    }
  }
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

  let score = (tile[0] + tile[1]) * 0.12;
  if (tile[0] === tile[1]) score += 1.2;
  score += new Set(open.filter((n) => rest.some((t) => t.includes(n)))).size * 0.9;
  for (let step = 1; step < SEATS; step++) {
    const other = (seat + step) % SEATS;
    const ally = teamOf(other) === teamOf(seat);
    score += canPlay(other) * (ally ? 1.2 : step === 1 ? -2.4 : -1);
  }
  return score;
}
