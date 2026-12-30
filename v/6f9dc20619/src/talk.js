// Com a rodada correndo, a conversa não pode dar dica: nada de número, pedra, ponta ou jogada.
// É um filtro de palavras: segura a dica direta, não quem inventar um código.
const HINTS = new RegExp([
  '\\d', '[\\u2680-\\u2685]', '[\\u{1F030}-\\u{1F093}]', // algarismos, dados e pedras em emoji
  '\\b(?:' + [
    'zero', 'dois', 'duas', 'tres', 'quatro', 'cinco', 'seis', 'duque', 'terno', 'quadra', 'quina', 'sena', 'branc[oa]s?', 'lis[oa]s?',
    '(?:tenho|tem|joga|jogue|bota|bote|solta|solte|puxa|puxe) uma?',
    'carroc(?:as?|ao|oes)', 'buchas?', 'pedras?', 'pecas?', 'pintas?', 'pontas?', 'dorme', 'mao', 'esquerd[oa]', 'direit[oa]',
    'tranc\\w*', 'fech\\w*', 'pass(?:a|o|e|ei|ou|ar|ando)', 'bat(?:e|o|a|i|er|eu|ida|endo)', 'la ?[ei] ?lo', 'lailo',
  ].join('|') + ')\\b',
].join('|'), 'u');

const plain = (text) => text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}\p{S}]+/gu, ' ');

export const isHint = (text) => HINTS.test(plain(text));
