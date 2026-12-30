// Regras do dominó em duplas. Sem rede e sem timers: só estado e transições.
import { randomInt } from './random.js';

export const SEATS = 4;
export const HAND = 6; // pedras por jogador; as 4 que sobram ficam no dorme
export const GOAL = 6; // pontos que fecham a partida
// Valor de cada fim de rodada.
export const VALUE = { simples: 1, bucha: 2, 'la-e-lo': 3, 'la-e-lo-bucha': 4, trancado: 1, 'cinco-buchas': 1, 'quatro-buchas': 0 };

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
    deal: 0, // distribuições feitas; nunca volta
    stake: 1, // multiplicador da rodada: 1 ou 2
    rounds: [], // rodadas já terminadas nesta partida: { team, value }
  };
  dealRound(game);
  return game;
}

export function nextRound(game, deck) {
  if (game.phase !== 'roundEnd') throw new RuleError('A rodada ainda não terminou.');
  game.stake = game.result.nextStake;
  dealRound(game, deck, game.result.starter);
}

// `starter` é quem representa a dupla que ganhou a rodada anterior; null na primeira da partida.
export function dealRound(game, deck = shuffle(fullSet()), starter = null) {
  game.deal++;
  game.phase = 'playing';
  game.hands = Array.from({ length: SEATS }, (_, s) => deck.slice(s * HAND, (s + 1) * HAND));
  game.dorme = deck.slice(SEATS * HAND);
  game.chain = []; // peças orientadas [esquerda, direita]
  game.first = 0; // índice, em chain, da peça que abriu a mesa
  game.lastAction = Array(SEATS).fill(null);
  game.lastTile = null;
  game.voids = Array.from({ length: SEATS }, () => []); // números que cada um provou não ter
  game.result = null;
  game.openWith = null; // bucha obrigatória na saída; só na primeira rodada
  if (starter === null) {
    // Sai a bucha de 6; se estiver no dorme, a próxima abaixo. O dorme só tem 4 pedras e as
    // buchas são 7, então sempre há alguma na mão de alguém.
    game.openWith = 6;
    while ((game.turn = holderOf(game, game.openWith)) < 0) game.openWith--;
    game.openers = [game.turn];
  } else {
    // Sai qualquer um da dupla vencedora que tenha bucha: quem jogar primeiro. Sem bucha nos
    // dois, o `starter` sai com a pedra que quiser.
    const pair = [starter, (starter + 2) % SEATS].filter((s) => game.hands[s].some(isDouble));
    game.openers = pair.length ? pair : [starter];
    game.turn = game.openers[0];
  }

  // Buchas demais na mesma mão: a rodada nem começa. Com 4, dá as cartas de novo, a mesma pessoa
  // sai e vale dobrado. Com 5 ou mais, a dupla ganha o ponto na hora.
  const buchas = game.hands.map((h) => h.filter(isDouble).length);
  const lucky = buchas.findIndex((n) => n >= 4);
  if (lucky >= 0) endRound(game, buchas[lucky] === 4
    ? { how: 'quatro-buchas', seat: lucky, team: null, starter, nextStake: 2 }
    : { how: 'cinco-buchas', seat: lucky, team: teamOf(lucky), starter: lucky, nextStake: 1 });
}

const isDouble = ([a, b]) => a === b;
export const canAct = (game, seat) => game.phase === 'playing'
  && (game.chain.length ? game.turn === seat : game.openers.includes(seat));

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
    if (!game.openers.includes(seat)) return [];
    const doubles = hand.filter(isDouble);
    const allowed = game.openWith !== null ? doubles.filter((t) => t[0] === game.openWith)
      : doubles.length ? doubles : hand;
    return allowed.map((tile) => ({ tile, sides: ['R'] }));
  }
  const moves = [];
  for (const tile of hand) {
    const sides = ['L', 'R'].filter((side) => tile.includes(open[side]));
    if (sides.length) moves.push({ tile, sides });
  }
  return moves;
}

export function play(game, seat, tile, side) {
  if (game.phase !== 'playing') throw new RuleError('A rodada não está em andamento.');
  if (!canAct(game, seat)) throw new RuleError('Não é a sua vez.');
  const move = legalMoves(game, seat).find((m) => sameTile(m.tile, tile));
  if (!move) throw new RuleError('Essa peça não pode ser jogada agora.');
  if (!move.sides.includes(side)) throw new RuleError('A peça não encaixa nessa ponta.');

  game.turn = seat; // na saída, os dois da dupla podiam jogar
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
  // Quem bateu representa a dupla na próxima saída; no trancado, o de menos pintas.
  const starter = teamOf(seat) === team ? seat : left[team] <= left[team + 2] ? team : team + 2;
  const tied = how === 'trancado' && teamLeft[0] === teamLeft[1];
  endRound(game, { how, seat, team, starter, nextStake: tied ? 2 : 1, tied, left, teamLeft });
}

// `team` null: ninguém pontua.
function endRound(game, result) {
  const { how, team } = result;
  const value = VALUE[how] * game.stake;
  let outcome = 'segue';
  if (team !== null) {
    game.points[team] = Math.min(GOAL, game.points[team] + value);
    game.rounds = [...(game.rounds ?? []), { team, value }]; // partida salva por versão antiga não tem a lista
    if (game.points[team] === GOAL) outcome = game.points[1 - team] === 0 ? 'buchuda' : 'partida';
  }
  game.phase = outcome === 'segue' ? 'roundEnd' : 'matchEnd';
  game.result = { tied: false, left: game.hands.map(pips), teamLeft: null, ...result, value, stake: game.stake, outcome };
}

// O que um assento pode saber. As mãos alheias e o dorme só saem do servidor com a rodada encerrada.
export function viewFor(game, seat) {
  const over = game.phase !== 'playing';
  return {
    points: game.points,
    deal: game.deal,
    stake: game.stake,
    rounds: game.rounds ?? [],
    openWith: game.openWith,
    openers: !over && !game.chain.length ? game.openers : [],
    canAct: canAct(game, seat),
    phase: game.phase,
    turn: game.turn,
    chain: game.chain,
    first: game.first,
    counts: game.hands.map((h) => h.length),
    lastAction: game.lastAction,
    lastTile: game.lastTile,
    voids: game.voids,
    hand: game.hands[seat],
    moves: canAct(game, seat) ? legalMoves(game, seat) : [],
    reveal: over ? game.hands : null,
    dorme: over ? game.dorme : null,
    result: game.result,
  };
}
