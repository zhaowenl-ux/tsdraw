import { Point2D } from '../draw/Point2D';
import { crosses } from '../draw/LargeRingLayout';
import { distanceToSegment, pointInPolygon } from './geometry';

/*
 * Where to draw the hydrogen of a stereocentre whose other bonds all lie in rings or go to other stereocentres
 * (ring fusions of steroids, decalins...). IUPAC 2006 asks for that hydrogen to carry the wedge.
 */

/** Atoms with positions, and bonds: all that is needed here of a document. */
export interface Sketch {
  atoms: Array<{ id: number; x: number; y: number }>;
  bonds: Array<{ a: number; b: number }>;
}

/** Neighbours of every atom. */
export function adjacencyOf(doc: Sketch): Map<number, number[]> {
  const adjacency = new Map<number, number[]>(doc.atoms.map((a) => [a.id, []]));
  for (const b of doc.bonds) {
    adjacency.get(b.a)!.push(b.b);
    adjacency.get(b.b)!.push(b.a);
  }
  return adjacency;
}

/** Directions of an atom's bonds, sorted, leaving out some neighbours. */
export function bondAngles(doc: Sketch, centre: number, without: number[] = []): number[] {
  const at = new Map(doc.atoms.map((a) => [a.id, a]));
  const c = at.get(centre)!;
  return adjacencyOf(doc)
    .get(centre)!
    .filter((n) => !without.includes(n))
    .map((n) => Math.atan2(at.get(n)!.y - c.y, at.get(n)!.x - c.x))
    .sort((p, q) => p - q);
}

/** Widest angle between neighbouring bonds of an atom, leaving out the bonds to `without`. */
export function widestGap(doc: Sketch, centre: number, without: number[] = []): number {
  const angles = bondAngles(doc, centre, without);
  return Math.max(...angles.map((t, i) => (i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI) - t));
}

/** Whether the bonds round an atom are not a plain cross of four right angles. */
export function unevenAround(doc: Sketch, centre: number): boolean {
  return widestGap(doc, centre) > (100 * Math.PI) / 180;
}

/** What a hydrogen drawn inside a ring costs: more in a small ring, where it sits close to the bonds. */
const insideRing = (size: number): number => (size <= 5 ? 1.5 : 1);
/** What a stereocentre without room for its hydrogen counts for when orders are compared: worse than anything else. */
const NO_ROOM = -100;

/**
 * Where to draw the hydrogen of a stereocentre: in a gap between its bonds, clear of the other atoms and bonds,
 * and outside the rings if there is room there (steroids need some inside). A little shorter than a normal bond
 * where space is tight; null if there is no room.
 */
function hydrogenSpot(doc: Sketch, centre: number, rings: number[][], bondLength: number): { spot: Point2D; score: number } | null {
  const at = new Map(doc.atoms.map((a) => [a.id, a]));
  const c = at.get(centre)!;
  const angles = bondAngles(doc, centre);
  const polygons = rings.map((r) => r.map((id) => new Point2D(at.get(id)!.x, at.get(id)!.y)));
  let best: { spot: Point2D; score: number } | null = null;
  angles.forEach((from, k) => {
    const gap = (k + 1 < angles.length ? angles[k + 1] : angles[0] + 2 * Math.PI) - from;
    for (const share of [0.5, 0.4, 0.6]) {
      const t = from + gap * share;
      for (const length of [1, 0.85, 0.7]) {
        const spot = new Point2D(c.x + Math.cos(t) * length * bondLength, c.y + Math.sin(t) * length * bondLength);
        const boxed = Math.max(0, ...polygons.filter((p) => pointInPolygon(spot, p)).map((p) => insideRing(p.length)));
        let clear = Infinity;
        for (const a of doc.atoms) if (a.id !== centre) clear = Math.min(clear, Math.hypot(a.x - spot.x, a.y - spot.y) / bondLength - 0.2);
        for (const b of doc.bonds) {
          if (b.a === centre || b.b === centre) continue;
          const [p, q] = [at.get(b.a)!, at.get(b.b)!].map((a) => new Point2D(a.x, a.y));
          clear = Math.min(clear, distanceToSegment(spot, p, q) / bondLength);
          if (crosses(new Point2D(c.x, c.y), spot, p, q)) clear = 0;
        }
        if (clear < 0.4) continue;
        const score = Math.min(clear, 0.8) + gap / 10 - (share === 0.5 ? 0 : 0.05) - (1 - length) / 2 - boxed;
        if (!best || score > best.score) best = { spot, score };
      }
    }
  });
  return best;
}

/**
 * Where to draw the hydrogens of several stereocentres (centre -> spot, null if there is no room).
 * Neighbouring centres can compete for the same space: in steroids the H at C8 and the H at C14 both fit in the bay
 * between rings B and D, but only one at a time. The centres are taken in the given order and with those in
 * five-membered (or smaller) rings first, and the better result is kept: C14 gets the bay, and the H at C8 goes
 * into a six-membered ring, where there is more room than in the five-membered one.
 */
export function hydrogenSpots(doc: Sketch, centres: number[], rings: number[][], bondLength: number): Map<number, Point2D | null> {
  const tight = (id: number) => rings.some((r) => r.length <= 5 && r.includes(id));
  const place = (order: number[]) => {
    const sketch: Sketch = { atoms: [...doc.atoms], bonds: [...doc.bonds] };
    let nextId = Math.max(0, ...doc.atoms.map((a) => a.id)) + 1;
    let score = 0;
    const spots = new Map<number, Point2D | null>();
    for (const centre of order) {
      const found = hydrogenSpot(sketch, centre, rings, bondLength);
      spots.set(centre, found?.spot ?? null);
      score += found?.score ?? NO_ROOM;
      if (!found) continue;
      const id = nextId++;
      sketch.atoms.push({ id, x: found.spot.x, y: found.spot.y });
      sketch.bonds.push({ a: centre, b: id });
    }
    return { spots, score };
  };
  const first = (chosen: (id: number) => boolean) => place([...centres.filter(chosen), ...centres.filter((c) => !chosen(c))]);
  let best = place(centres);
  const keep = (other: typeof best) => {
    if (other.score > best.score + 1e-9) best = other;
  };
  keep(first(tight));
  // Centres left without room get another chance, ahead of the others.
  if ([...best.spots.values()].includes(null)) keep(first((c) => best.spots.get(c) === null));
  return best.spots;
}

/** A short bond into the widest gap between an atom's bonds, for when no spot is clear. */
export function gapSpot(doc: Sketch, centre: number, bondLength: number): Point2D {
  const c = doc.atoms.find((a) => a.id === centre)!;
  const angles = bondAngles(doc, centre);
  let best = { gap: -1, middle: 0 };
  angles.forEach((from, k) => {
    const gap = (k + 1 < angles.length ? angles[k + 1] : angles[0] + 2 * Math.PI) - from;
    if (gap > best.gap) best = { gap, middle: from + gap / 2 };
  });
  return new Point2D(c.x + Math.cos(best.middle) * 0.7 * bondLength, c.y + Math.sin(best.middle) * 0.7 * bondLength);
}
