/** Collision tests (GDD §5.4). Plain numbers only, no allocation. */

export function aabbOverlap(
  ax0: number, ay0: number, ax1: number, ay1: number,
  bx0: number, by0: number, bx1: number, by1: number,
): boolean {
  return ax0 < bx1 && ax1 > bx0 && ay0 < by1 && ay1 > by0;
}

/** Circle (cx, cy, r) vs AABB. */
export function circleAabb(
  cx: number, cy: number, r: number,
  x0: number, y0: number, x1: number, y1: number,
): boolean {
  const nx = cx < x0 ? x0 : cx > x1 ? x1 : cx;
  const ny = cy < y0 ? y0 : cy > y1 ? y1 : cy;
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy < r * r;
}
