// Posição das peças na mesa. Unidade: metade de uma peça (peça = 2 x 1). Eixo y para baixo.
// O braço direito serpenteia para baixo; o esquerdo é o mesmo desenho girado 180 graus.

function arm(tiles, startX, halfWidth) {
  const out = [];
  let x = startX; // ponto médio da borda aberta
  let y = 0;
  let dir = 1; // 1 direita, -1 esquerda
  let reach = 0.5; // meia altura da última peça da fileira
  for (const [near, far] of tiles) {
    const double = near === far;
    const length = double ? 1 : 2;
    if ((x + dir * length) * dir > halfWidth) {
      // Curva: uma peça na vertical pendurada na última casa da fileira.
      const cx = x - dir * 0.5;
      const top = y + reach;
      out.push({ x: cx, y: top + 1, angle: 90, values: [near, far] });
      dir = -dir;
      x = cx + dir * 0.5;
      y = top + 1.5;
      reach = 0.5;
      continue;
    }
    out.push({
      x: x + dir * length / 2,
      y,
      angle: (dir === 1 ? 0 : 180) + (double ? 90 : 0),
      values: [near, far],
    });
    x += dir * length;
    reach = double ? 1 : 0.5;
  }
  return out;
}

export function layoutChain(chain, first, halfWidth) {
  if (!chain.length) return [];
  const opener = chain[first];
  const double = opener[0] === opener[1];
  const start = double ? 0.5 : 1;
  const right = arm(chain.slice(first + 1), start, halfWidth);
  const left = arm(chain.slice(0, first).reverse().map(([l, r]) => [r, l]), start, halfWidth)
    .map((p) => ({ ...p, x: -p.x, y: -p.y, angle: p.angle + 180 }));
  return [...left.reverse(), { x: 0, y: 0, angle: double ? 90 : 0, values: opener }, ...right];
}

export function bounds(placed) {
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const { x, y, angle } of placed) {
    const [w, h] = angle % 180 === 0 ? [1, 0.5] : [0.5, 1];
    box.left = Math.min(box.left, x - w);
    box.right = Math.max(box.right, x + w);
    box.top = Math.min(box.top, y - h);
    box.bottom = Math.max(box.bottom, y + h);
  }
  return box;
}

// Escolhe a largura de fileira que deixa as peças maiores; no empate, a fileira mais longa.
export function fitChain(chain, first, width, height, maxUnit) {
  let best = null;
  for (let half = 4; half <= 20; half += 0.5) {
    const placed = layoutChain(chain, first, half);
    const box = bounds(placed);
    const unit = Math.min(maxUnit, width / (box.right - box.left), height / (box.bottom - box.top));
    if (!best || unit >= best.unit - 0.01) best = { placed, box, unit };
  }
  return best;
}
