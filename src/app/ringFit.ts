import { Point2D } from '../draw/Point2D';

/*
 * Fitting a new ring to the atoms it joins. A ring is laid out as a regular polygon; where it meets atoms that are
 * already drawn, the whole ring is moved, turned or resized to meet them, rather than pulling single corners over.
 */

/** Move, turn and resize points so that `points[i]` lands on `a` and `points[j]` on `b`. The shape is kept. */
export function fitToPair(points: Point2D[], i: number, a: Point2D, j: number, b: Point2D): Point2D[] {
  const [p, q] = [points[i], points[j]];
  const [ux, uy, vx, vy] = [q.x - p.x, q.y - p.y, b.x - a.x, b.y - a.y];
  const size = ux * ux + uy * uy;
  if (size < 1e-12) return shiftTo(points, i, a);
  // Multiplying by the complex number v / u turns and scales p-q onto a-b.
  const re = (vx * ux + vy * uy) / size;
  const im = (vy * ux - vx * uy) / size;
  return points.map((r) => {
    const [dx, dy] = [r.x - p.x, r.y - p.y];
    return new Point2D(a.x + dx * re - dy * im, a.y + dx * im + dy * re);
  });
}

/** Move points together so that `points[i]` lands on `a`. */
export function shiftTo(points: Point2D[], i: number, a: Point2D): Point2D[] {
  const [dx, dy] = [a.x - points[i].x, a.y - points[i].y];
  return points.map((r) => new Point2D(r.x + dx, r.y + dy));
}

/**
 * Corners of a ring of which some are fixed (corner -> place) and cannot all lie on a regular polygon, as when a ring
 * closes a gap between two others. The free corners between two fixed ones are spaced evenly on an arc,
 * `side` apart, bulging outward.
 */
export function fillBetween(points: Point2D[], fixed: Map<number, Point2D>, side: number): Point2D[] {
  const n = points.length;
  const area = points.reduce((s, p, i) => s + p.x * points[(i + 1) % n].y - points[(i + 1) % n].x * p.y, 0);
  const turn = area >= 0 ? 1 : -1;
  const out = points.map((p, i) => fixed.get(i) ?? p);
  const corners = [...fixed.keys()].sort((p, q) => p - q);
  corners.forEach((from, k) => {
    const steps = (corners[(k + 1) % corners.length] - from + n) % n || n;
    if (steps < 2) return;
    const [a, b] = [out[from], out[(from + steps) % n]];
    const span = Math.hypot(b.x - a.x, b.y - a.y);
    // Each step turns by `bend`: sin(steps * bend / 2) / sin(bend / 2) steps of length `side` reach from a to b.
    let [low, high] = [1e-6, (2 * Math.PI) / steps - 1e-6];
    for (let t = 0; t < 50; t++) {
      const middle = (low + high) / 2;
      if (Math.sin((steps * middle) / 2) / Math.sin(middle / 2) > span / side) low = middle;
      else high = middle;
    }
    const bend = (low + high) / 2;
    const step = (span * Math.sin(bend / 2)) / Math.sin((steps * bend) / 2);
    let direction = Math.atan2(b.y - a.y, b.x - a.x) - (turn * (steps - 1) * bend) / 2;
    let at = a;
    for (let s = 1; s < steps; s++) {
      at = new Point2D(at.x + step * Math.cos(direction), at.y + step * Math.sin(direction));
      out[(from + s) % n] = at;
      direction += turn * bend;
    }
  });
  return out;
}

/** How far the corners of a ring are from those of a regular polygon: the largest difference in angle, in radians. */
export function ringBend(points: Point2D[]): number {
  const n = points.length;
  const regular = Math.PI - (2 * Math.PI) / n;
  return Math.max(
    ...points.map((p, i) => {
      const [q, r] = [points[(i + n - 1) % n], points[(i + 1) % n]];
      const [ax, ay, bx, by] = [q.x - p.x, q.y - p.y, r.x - p.x, r.y - p.y];
      return Math.abs(Math.atan2(Math.abs(ax * by - ay * bx), ax * bx + ay * by) - regular);
    })
  );
}
