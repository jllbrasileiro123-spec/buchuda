// Sorteio e tokens com a Web Crypto, que existe no Node e no navegador.
export function randomInt(max) {
  const limit = 2 ** 32 - (2 ** 32 % max); // descarta a sobra para não favorecer nenhum número
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % max;
}

export const randomToken = () =>
  [...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(16).padStart(2, '0')).join('');
