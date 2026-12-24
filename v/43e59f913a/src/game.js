// Regras do dominó em duplas. Sem rede e sem timers: só estado e transições.
import { randomInt } from './random.js';

export const SEATS = 4;
export const HAND = 6; // pedras por jogador; as 4 que sobram ficam no dorme
export const GOAL = 6; // pontos que fecham a partida
// Valor de cada fim de rodada.
export const VALUE = { simples: 1, bucha: 2, 'la-e-lo': 3, 'la-e-lo-bucha': 4, trancado: 1 };
export const MANY_DOUBLES = 4; // buchas na mesma mão que fazem a próxima rodada valer dobrado

export class RuleError extends Error {}

export const teamOf = (seat) => seat % 2;
export const pips = (hand) => hand.reduce((sum, [a, b]) => sum + a + b, 0);
const sameTile = (x, y) => (x[0] === y[0] && x[1] === y[1]) || (x[0] === y[1] && x[1] === y[0]);

export function fullSet() {
  const tiles = [];
  for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) tiles.push([a, b]);
  return tiles;
}

function shuffle(tiles) {
  for (let i = tiles.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  return tiles;
}

export function newMatch() {
  const game = {
    points: [0, 0],
    wins: [0, 0], // rodadas vencidas desde o início ou desde a última quebra
    deal: 0, // distribuições feitas; nunca volta
    chooser: null, // dupla que escolhe a bucha da próxima rodada
    opening: 6, // bucha pedida para abrir a rodada
    stake: 1, // multiplicador da rodada: 1 ou 2
  };
  dealRound(game);
  return game;
}

// Entre rodadas. `double` é a bucha escolhida pela dupla vencedora.
export function nextRound(game, double) {
  if (game.phase !== 'roundEnd') throw new RuleError('A rodada ainda não terminou.');
  if (!Number.isInteger(double) || double < 0 || double > 6) throw new RuleError('Escolha uma bucha.');
  game.opening = double;
  game.stake = game.result.nextStake;
  if (game.result.outcome === 'quebra') {
    game.points = [0, 0];
    game.wins = [0, 0];
  }
  dealRound(game);
}

export function dealRound(game, deck = shuffle(fullSet())) {
  game.deal++;
  game.phase = 'playing';
  game.hands = Array.from({ length: SEATS }, (_, s) => deck.slice(s * HAND, (s + 1) * HAND));
  game.dorme = deck.slice(SEATS * HAND);
  // Quem recebeu 4 buchas ou mais. Fica em segredo até a rodada acabar.
  game.manyDoubles = game.hands.findIndex((h) => h.filter(([a, b]) => a === b).length >= MANY_DOUBLES);
  game.chain = []; // peças orientadas [esquerda, direita]
  game.first = 0; // índice, em chain, da peça que abriu a mesa
  game.lastAction = Array(SEATS).fill(null);
  game.lastTile = null;
  game.voids = Array.from({ length: SEATS }, () => []); // números que cada um provou não ter
  game.result = null;
  // Se a bucha pedida caiu no dorme, vale a próxima abaixo (depois da 0 vem a 6).
  // O dorme só tem 4 pedras e as buchas são 7, então sempre há alguma na mão de alguém.
  game.openWith = game.opening;
  while ((game.turn = holderOf(game, game.openWith)) < 0) game.openWith = (game.openWith + 6) % 7;
}

const holderOf = (game, n) => game.hands.findIndex((h) => h.some((t) => t[0] === n && t[1] === n));

export function ends(game) {
  if (game.chain.length === 0) return null;
  return { L: game.chain[0][0], R: game.chain[game.chain.length - 1][1] };
}

export function legalMoves(game, seat) {
  if (game.phase !== 'playing') return [];
  const hand = game.hands[seat];
  const open = ends(game);
  if (!open) {
    return hand
      .filter((t) => sameTile(t, [game.openWith, game.openWith]))
      .map((tile) => ({ tile, sides: ['R'] }));
  }
  const moves = [];
  for (const tile of hand) {
    let sides = ['L', 'R'].filter((side) => tile.includes(open[side]));
    if (sides.length === 2 && open.L === open.R) {
      // Pontas iguais: a escolha não muda o jogo, então vai no braço mais curto da mesa.
      sides = [game.first < game.chain.length - 1 - game.first ? 'L' : 'R'];
    }
    if (sides.length) moves.push({ tile, sides });
  }
  return moves;
}

export function play(game, seat, tile, side) {
  if (game.phase !== 'playing') throw new RuleError('A rodada não está em andamento.');
  if (game.turn !== seat) throw new RuleError('Não é a sua vez.');
  const move = legalMoves(game, seat).find((m) => sameTile(m.tile, tile));
  if (!move) throw new RuleError('Essa peça não pode ser jogada agora.');
  if (!move.sides.includes(side)) throw new RuleError('A peça não encaixa nessa ponta.');

  const [a, b] = move.tile;
  const open = ends(game);
  if (!open) {
    game.chain.push([a, b]);
  } else if (side === 'R') {
    game.chain.push(a === open.R ? [a, b] : [b, a]);
  } else {
    game.chain.unshift(b === open.L ? [a, b] : [b, a]);
    game.first++;
  }
  game.hands[seat] = game.hands[seat].filter((t) => t !== move.tile);
  game.lastAction[seat] = { kind: 'play', tile: [a, b] };
  game.lastTile = [a, b];

  if (game.hands[seat].length === 0) return finishRound(game, finishKind([a, b], open), seat);
  const blocked = game.hands.every((_, s) => legalMoves(game, s).length === 0);
  if (blocked) return finishRound(game, 'trancado', seat);
  advance(game);
}

export function pass(game, seat) {
  if (game.phase !== 'playing' || game.turn !== seat) throw new RuleError('Não é a sua vez.');
  if (legalMoves(game, seat).length) throw new RuleError('Você tem peça para jogar.');
  const open = ends(game);
  for (const n of [open.L, open.R]) if (!game.voids[seat].includes(n)) game.voids[seat].push(n);
  game.lastAction[seat] = { kind: 'pass' };
  advance(game);
}

function advance(game) {
  game.turn = (game.turn + 1) % SEATS;
}

// `open` são as pontas da mesa antes da última pedra.
export function finishKind([a, b], open) {
  if (a === b) return open.L === open.R ? 'la-e-lo-bucha' : 'bucha';
  return open.L !== open.R && [a, b].includes(open.L) && [a, b].includes(open.R) ? 'la-e-lo' : 'simples';
}

// `seat` é quem jogou a última pedra: quem bateu ou quem trancou.
function finishRound(game, how, seat) {
  const left = game.hands.map(pips);
  const teamLeft = [left[0] + left[2], left[1] + left[3]];
  let team = teamOf(seat);
  if (how === 'trancado') {
    // No empate de pintas perde a dupla de quem trancou.
    team = teamLeft[0] === teamLeft[1] ? 1 - team : teamLeft[0] < teamLeft[1] ? 0 : 1;
  }
  const value = VALUE[how] * game.stake;
  game.points[team] = Math.min(GOAL, game.points[team] + value);
  game.wins[team]++;

  let outcome = 'segue';
  if (game.points[team] === GOAL) outcome = game.points[1 - team] === 0 ? 'buchuda' : 'partida';
  else if (Math.max(...game.wins) === 2 && Math.min(...game.wins) === 1) outcome = 'quebra';
  game.phase = ['buchuda', 'partida'].includes(outcome) ? 'matchEnd' : 'roundEnd';
  game.chooser = team;
  const tied = how === 'trancado' && teamLeft[0] === teamLeft[1];
  const manyDoubles = game.manyDoubles < 0 ? null : game.manyDoubles;
  // Os dois motivos juntos não acumulam: a próxima rodada vale no máximo o dobro.
  const nextStake = tied || manyDoubles !== null ? 2 : 1;
  game.result = { how, seat, team, value, stake: game.stake, nextStake, tied, manyDoubles, outcome, left, teamLeft };
}

// O que um assento pode saber. As mãos alheias e o dorme só saem do servidor com a rodada encerrada.
export function viewFor(game, seat) {
  const over = game.phase !== 'playing';
  return {
    points: game.points,
    deal: game.deal,
    stake: game.stake,
    wins: game.wins,
    opening: game.opening,
    openWith: game.openWith,
    chooser: game.phase === 'roundEnd' ? game.chooser : null,
    phase: game.phase,
    turn: game.turn,
    chain: game.chain,
    first: game.first,
    counts: game.hands.map((h) => h.length),
    lastAction: game.lastAction,
    lastTile: game.lastTile,
    voids: game.voids,
    hand: game.hands[seat],
    moves: !over && game.turn === seat ? legalMoves(game, seat) : [],
    reveal: over ? game.hands : null,
    dorme: over ? game.dorme : null,
    result: game.result,
  };
}
