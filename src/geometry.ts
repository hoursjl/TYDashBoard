export type Bounds = { x: number; y: number; width: number; height: number };
export type Edges = { left?: boolean; top?: boolean; right?: boolean; bottom?: boolean };
export const resizeDirections = [
  ["n", { top: true }], ["ne", { top: true, right: true }], ["e", { right: true }],
  ["se", { right: true, bottom: true }], ["s", { bottom: true }], ["sw", { bottom: true, left: true }],
  ["w", { left: true }], ["nw", { left: true, top: true }],
] as const;

export function resizeStep(start: Bounds, edges: Edges, dx: number, dy: number, minimum: { width: number; height: number }): Bounds {
  // Clamp the moving side independently so the opposite side stays anchored.
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  const left = edges.left ? Math.min(right - minimum.width, start.x + dx) : start.x;
  const top = edges.top ? Math.min(bottom - minimum.height, start.y + dy) : start.y;
  return {
    x: Math.round(left), y: Math.round(top),
    width: Math.round((edges.right ? Math.max(left + minimum.width, right + dx) : right) - left),
    height: Math.round((edges.bottom ? Math.max(top + minimum.height, bottom + dy) : bottom) - top),
  };
}
