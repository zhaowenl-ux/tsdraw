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

/**
 * Where to draw the hydrogen of a stereocentre: in a gap between its bonds, clear of the other atoms and bonds,
 * and outside the rings if there is room there (steroids need some inside). A little shorter than a normal bond
 * where space is tight; null if there is no room.
 */
export function hydrogenSpot(doc: Sketch, centre: number, rings: number[][], bondLength: number): Point2D | null {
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
        const boxed = polygons.some((p) => pointInPolygon(spot, p));
        let clear = Infinity;
        for (const a of doc.atoms) if (a.id !== centre) clear = Math.min(clear, Math.hypot(a.x - spot.x, a.y - spot.y) / bondLength - 0.2);
        for (const b of doc.bonds) {
          if (b.a === centre || b.b === centre) continue;
          const [p, q] = [at.get(b.a)!, at.get(b.b)!].map((a) => new Point2D(a.x, a.y));
          clear = Math.min(clear, distanceToSegment(spot, p, q) / bondLength);
          if (crosses(new Point2D(c.x, c.y), spot, p, q)) clear = 0;
        }
        if (clear < 0.4) continue;
        const score = Math.min(clear, 0.8) + gap / 10 - (share === 0.5 ? 0 : 0.05) - (1 - length) / 2 - (boxed ? 1 : 0);
        if (!best || score > best.score) best = { spot, score };
      }
    }
  });
  return (best as { spot: Point2D } | null)?.spot ?? null;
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
