type Bounds = { left: number; top: number; right: number; bottom: number };

export function panForSelection(pin: Bounds, card: Bounds, map: Bounds): [number, number] {
  const gap = 10;
  const dx = Math.min(0, pin.left - map.left - gap) + Math.max(0, pin.right - map.right + gap);
  const aboveCard = pin.right - dx > card.left && pin.left - dx < card.right;
  const bottom = aboveCard ? card.top : map.bottom;
  const dy = Math.min(0, pin.top - map.top - gap) + Math.max(0, pin.bottom - bottom + gap);
  return [dx, dy];
}
