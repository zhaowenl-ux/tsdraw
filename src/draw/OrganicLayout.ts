import { Molecule } from '../core/Molecule';
import { BondType } from '../core/Bond';
import { Point2D } from './Point2D';
import {
  CisTrans, RingDrawing, RingSystem, crosses, findLargeRings, insidePolygon, joinRings, largeRingSystems, layoutLargeRings,
} from './LargeRingLayout';
import { BridgedDrawing, hasBridge, layoutBridgedRings } from './BridgedRingLayout';
import { ChainContext, chainFaults, untangleChains } from './UntangleChains';

/**
 * Skeletal 2D layout for organic molecules.
 *
 * 1. Rings. Small rings (up to MAX_RING_SIZE atoms) are found and drawn as regular polygons
 *    of bond-length sides. The first ring is placed at the origin of its component, and each
 *    further ring is fused onto a bond it shares with placed atoms, or attached at one atom.
 *    A ring system with a larger ring in it is drawn as a whole by LargeRingLayout.ts, and one with
 *    bridges, or whose polygons do not close, by BridgedRingLayout.ts.
 * 2. Chains. Remaining atoms are placed breadth-first. Each new atom sits one bond length
 *    from its parent, in the free direction that avoids overlaps and keeps the bonds spread.
 * 3. Relaxation. Gradient descent on a small energy: bonds want the bond length, angles want
 *    their ideal value (180 for a triple bond, otherwise 120 or 109.5), and non-bonded atoms
 *    closer than REPULSION_RADIUS are pushed apart. Starting from polygons, this only fixes
 *    the small errors left by chain placement.
 * 4. Untangling. Where bonds of different branches still cross, atoms collide or a group lies in a ring,
 *    UntangleChains.ts turns branches around single bonds, and the drawing is relaxed again. Other drawings
 *    are left as they are.
 */

const MAX_RING_SIZE = 8;
const MAX_CYCLES = 300;
/** Placement rejects a direction whose new atom would be closer than this to an existing atom (x bond length). */
const COLLISION_RADIUS = 0.8;
/** Non-bonded pairs closer than this are pushed apart (x bond length). */
const REPULSION_RADIUS = 1.2;
const REPULSION_WEIGHT = 0.5;
/** Angular resolution of the placement search. */
const DIRECTION_STEP = Math.PI / 12;
/** Placement cost of putting a group inside a ring, in clashes: a crowded spot outside is still better. */
const INSIDE_RING_COST = 1.2;
const RELAX_STEPS = 600;
/** Times that crossed branches are turned and the drawing relaxed again. */
const UNTANGLE_CHAIN_ROUNDS = 3;
const TWO_PI = 2 * Math.PI;

/** Ideal angle between two bonds on an atom with the given number of neighbours. */
function idealSpread(neighbourCount: number): number {
  return neighbourCount >= 4 ? (109.5 * Math.PI) / 180 : (2 * Math.PI) / 3;
}

/** Smallest angle between two directions, in [0, pi]. */
function angularDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % TWO_PI;
  return Math.min(d, TWO_PI - d);
}

function directionOf(from: Point2D, to: Point2D): number {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

/** Circumradius of a regular n-gon whose sides equal the bond length. */
function polygonRadius(n: number, bondLength: number): number {
  return bondLength / (2 * Math.sin(Math.PI / n));
}

function centroid(ids: number[], placed: Map<number, Point2D>): Point2D {
  let cx = 0;
  let cy = 0;
  for (const id of ids) {
    const p = placed.get(id)!;
    cx += p.x;
    cy += p.y;
  }
  return new Point2D(cx / ids.length, cy / ids.length);
}

/**
 * Lay out every atom of the molecule. Disconnected pieces are placed side by side.
 * Positions are in the same units as bondLength; the caller is expected to centre them.
 *
 * `cisTrans` lists double bonds whose cis/trans arrangement is known from elsewhere (e.g. / and \ in a
 * SMILES): substituent `onA` of atom `a` and `onB` of atom `b` end up on the same side when `cis`.
 * `reference` holds the positions as currently drawn (e.g. before a clean up). When given, every
 * double bond outside a small ring keeps its drawn cis/trans (Z/E) arrangement.
 */
export function layoutOrganic(
  molecule: Molecule,
  bondLength: number,
  reference?: Map<number, Point2D>,
  cisTrans: CisTrans[] = []
): Map<number, Point2D> {
  const placed = new Map<number, Point2D>();
  const atoms = molecule.getAtoms();
  if (atoms.length === 0) return placed;

  const bonds = molecule.getBonds();
  const adjacency = new Map<number, number[]>();
  for (const atom of atoms) adjacency.set(atom.id, []);
  const tripleAtoms = new Set<number>();
  const doubleCount = new Map<number, number>();
  for (const bond of bonds) {
    adjacency.get(bond.atomId1)?.push(bond.atomId2);
    adjacency.get(bond.atomId2)?.push(bond.atomId1);
    if (bond.type === BondType.TRIPLE) {
      tripleAtoms.add(bond.atomId1);
      tripleAtoms.add(bond.atomId2);
    }
    if (bond.type === BondType.DOUBLE) {
      for (const id of [bond.atomId1, bond.atomId2]) doubleCount.set(id, (doubleCount.get(id) ?? 0) + 1);
    }
  }
  // Atoms drawn straight (180 degrees): on a triple bond, or the middle of a cumulated C=C=C (allene, CO2).
  // Every other atom with two bonds, including one with a C=C or C=O double bond, is bent at 120 degrees.
  const linearAtoms = new Set(tripleAtoms);
  for (const [id, n] of doubleCount) if (n >= 2) linearAtoms.add(id);
  const chainAtoms = acyclicAtoms(adjacency);

  const rings = selectRings(findCycles(adjacency));
  const geometry = [
    ...(reference
      ? doubleBondGeometry(
          bonds.filter((b) => b.type === BondType.DOUBLE).map((b) => [b.atomId1, b.atomId2] as [number, number]),
          adjacency,
          reference
        )
      : []),
    ...cisTrans,
  ];
  const systems: DrawnSystem[] = [];
  const complete = joinRings(independentRings(adjacency));
  const largeRings = findLargeRings(adjacency, rings, chainAtoms, MAX_RING_SIZE);
  for (const system of largeRingSystems(rings, largeRings)) {
    const drawn = layoutLargeRings(system, adjacency, bondLength, linearAtoms, geometry, (small) =>
      drawBridgedRings(joinedWith(small[0], complete), small, adjacency, linearAtoms, bondLength)?.atoms ??
      drawSmallRings(small, adjacency, linearAtoms, bondLength)
    );
    if (drawn) systems.push({ ...system, drawn });
  }
  for (const joined of complete) {
    if (joined.length < 2 || systems.some((system) => system.atoms.has(joined[0][0]))) continue;
    const drawn = drawBridgedRings(joined, rings, adjacency, linearAtoms, bondLength);
    if (drawn) systems.push({ atoms: new Set(joined.flat()), small: joined, large: [], drawn, bridged: true });
  }
  systems.sort((p, q) => q.atoms.size - p.atoms.size);
  const systemOf = new Map<number, DrawnSystem>();
  for (const system of systems) for (const id of system.atoms) systemOf.set(id, system);

  /** Places kept for the first atoms of side groups on large rings. */
  const sides = new Map<number, Point2D>();
  let originX = 0;
  for (const atom of atoms) {
    if (placed.has(atom.id)) continue;
    const component = collectComponent(atom.id, adjacency);
    const inComponent = new Set(component);
    const members: number[] = [];

    const componentRings = rings.filter((ring) => inComponent.has(ring[0]));
    const usedRings = new Set<number[]>();
    const main = systems.find((system) => inComponent.has(system.small[0]?.[0] ?? system.large[0][0]));
    if (main) {
      const left = Math.min(...[...main.drawn.atoms.values()].map((p) => p.x));
      placeSystem(main, (p) => new Point2D(p.x - left + originX, p.y), placed, members, sides);
      main.small.forEach((ring) => usedRings.add(ring));
    } else {
      placeRings(componentRings, bondLength, originX, placed, members, usedRings);
    }
    if (members.length === 0) {
      placed.set(atom.id, new Point2D(originX, 0));
      members.push(atom.id);
    }
    placeBreadthFirst(members, adjacency, placed, bondLength, linearAtoms, chainAtoms, componentRings, usedRings, systemOf, sides);
    originX = maxX(placed) + 2 * bondLength;
  }

  const flippable: DoubleBondGeometry[] = [];
  for (const g of geometry) {
    const bSide = sideAcross(g.a, g.b, adjacency);
    if (bSide) flippable.push({ ...g, bSide });
  }
  keepDoubleBondGeometry(flippable, placed);
  const doubleBonds = bonds.filter((b) => b.type === BondType.DOUBLE).map((b) => edgeKey(b.atomId1, b.atomId2));
  for (const system of systems) {
    untangleSideGroups(system, adjacency, placed, bondLength, rings, new Set(doubleBonds));
  }

  const settle = (points: Map<number, Point2D>): void => {
    relax(
      bonds.map((b) => [b.atomId1, b.atomId2] as [number, number]),
      adjacency,
      linearAtoms,
      points,
      bondLength,
      chainAtoms,
      systemOf
    );
    // The relaxation only nudges atoms, but check again so a double bond can never come out flipped.
    keepDoubleBondGeometry(flippable, points);
  };
  const before = new Map(placed);
  settle(placed);

  // Where branches still cross or collide, turn them and settle again; keep that only if it is clearer.
  const context: ChainContext = {
    adjacency,
    bondLength,
    linearAtoms,
    rings: [...rings, ...largeRings],
    doubles: bonds.filter((b) => b.type === BondType.DOUBLE).map((b) => [b.atomId1, b.atomId2]),
  };
  const pieces = piecesOf(atoms.map((atom) => atom.id), adjacency);
  const faults = pieces.map((piece) => chainFaults(piece, placed, context));
  let from = before;
  for (let round = 0; round < UNTANGLE_CHAIN_ROUNDS && faults.some((n) => n > 0); round++) {
    const turned = new Map(from);
    pieces.forEach((piece, i) => {
      if (faults[i] > 0) untangleChains(piece, turned, context);
    });
    keepDoubleBondGeometry(flippable, turned);
    spreadPieces(pieces, turned, bondLength);
    settle(turned);
    let better = false;
    pieces.forEach((piece, i) => {
      const left = faults[i] > 0 ? chainFaults(piece, turned, context) : 0;
      if (left >= faults[i]) return;
      faults[i] = left;
      better = true;
      piece.forEach((id) => placed.set(id, turned.get(id)!));
    });
    if (!better) break;
    from = placed;
  }
  if (piecesOverlap(pieces, placed, bondLength)) spreadPieces(pieces, placed, bondLength);
  return placed;
}

// ---------- separate pieces ----------

/** The atoms of each molecule in the drawing, in the order they are placed. */
function piecesOf(atoms: number[], adjacency: Map<number, number[]>): number[][] {
  const seen = new Set<number>();
  const pieces: number[][] = [];
  for (const id of atoms) {
    if (seen.has(id)) continue;
    const piece = collectComponent(id, adjacency);
    piece.forEach((other) => seen.add(other));
    pieces.push(piece);
  }
  return pieces;
}

/** Left and right end of a piece. */
function extent(piece: number[], placed: Map<number, Point2D>): [number, number] {
  const xs = piece.map((id) => placed.get(id)!.x);
  return [Math.min(...xs), Math.max(...xs)];
}

/** Whether an atom of one piece comes as close to another piece as a bonded atom would. */
function piecesOverlap(pieces: number[][], placed: Map<number, Point2D>, bondLength: number): boolean {
  return pieces.some((piece, i) =>
    pieces.slice(i + 1).some((other) =>
      piece.some((a) => other.some((b) => placed.get(a)!.distanceTo(placed.get(b)!) < bondLength))
    )
  );
}

/** Move pieces to the right, where needed, so that each starts after the one before it ends. */
function spreadPieces(pieces: number[][], placed: Map<number, Point2D>, bondLength: number): void {
  let end = -Infinity;
  for (const piece of pieces) {
    const [left, right] = extent(piece, placed);
    const shift = left < end + bondLength ? end + 2 * bondLength - left : 0;
    if (shift > 0) for (const id of piece) placed.set(id, new Point2D(placed.get(id)!.x + shift, placed.get(id)!.y));
    end = Math.max(end, right + shift);
  }
}

// ---------- cis/trans (Z/E) of double bonds ----------

/** A double bond outside rings, whether its two substituents belong on the same side, and b's side of the molecule. */
interface DoubleBondGeometry extends CisTrans {
  /** Atoms reached from b without crossing the double bond (b included). */
  bSide: number[];
}

/** Which side of the line a->b the point p lies on: +1, -1, or 0 if (nearly) on the line. */
function sideOf(a: Point2D, b: Point2D, p: Point2D): number {
  const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  const scale = a.distanceTo(b) * a.distanceTo(p);
  if (scale < 1e-9 || Math.abs(cross) < 0.05 * scale) return 0; // within ~3 degrees of straight
  return Math.sign(cross);
}

/**
 * Record the drawn cis/trans arrangement of each double bond that has a substituent on both ends.
 * Double bonds drawn straight (no defined arrangement) are skipped.
 */
function doubleBondGeometry(
  doubles: Array<[number, number]>,
  adjacency: Map<number, number[]>,
  reference: Map<number, Point2D>
): CisTrans[] {
  const result: CisTrans[] = [];
  for (const [a, b] of doubles) {
    const onA = (adjacency.get(a) ?? []).find((id) => id !== b);
    const onB = (adjacency.get(b) ?? []).find((id) => id !== a);
    if (onA === undefined || onB === undefined) continue;

    const [pa, pb, pA, pB] = [a, b, onA, onB].map((id) => reference.get(id));
    if (!pa || !pb || !pA || !pB) continue;
    const sA = sideOf(pa, pb, pA);
    const sB = sideOf(pa, pb, pB);
    if (sA === 0 || sB === 0) continue;
    result.push({ a, b, onA, onB, cis: sA === sB });
  }
  return result;
}

/** b's side of bond a-b: everything reachable from b without using that bond; null if the bond is in a ring. */
function sideAcross(a: number, b: number, adjacency: Map<number, number[]>): number[] | null {
  const side = new Set<number>([b]);
  const queue = [b];
  for (let i = 0; i < queue.length; i++) {
    for (const next of adjacency.get(queue[i]) ?? []) {
      if (queue[i] === b && next === a) continue;
      if (next === a) return null;
      if (!side.has(next)) {
        side.add(next);
        queue.push(next);
      }
    }
  }
  return [...side];
}

/** Where the layout has flipped a double bond, mirror b's side across the bond axis to restore it. */
function keepDoubleBondGeometry(geometry: DoubleBondGeometry[], placed: Map<number, Point2D>): void {
  for (const g of geometry) {
    const pa = placed.get(g.a);
    const pb = placed.get(g.b);
    const pA = placed.get(g.onA);
    const pB = placed.get(g.onB);
    if (!pa || !pb || !pA || !pB) continue;
    const sA = sideOf(pa, pb, pA);
    const sB = sideOf(pa, pb, pB);
    if (sA === 0 || sB === 0 || (sA === sB) === g.cis) continue;

    const len = Math.max(pa.distanceTo(pb), 1e-9);
    const ux = (pb.x - pa.x) / len;
    const uy = (pb.y - pa.y) / len;
    for (const id of g.bSide) {
      const p = placed.get(id);
      if (!p) continue;
      const dx = p.x - pa.x;
      const dy = p.y - pa.y;
      const along = dx * ux + dy * uy;
      placed.set(id, new Point2D(pa.x + 2 * along * ux - dx, pa.y + 2 * along * uy - dy));
    }
  }
}

/** Atoms not on any ring: every bond they have is a bridge (Tarjan's bridge search). */
function acyclicAtoms(adjacency: Map<number, number[]>): Set<number> {
  const order = new Map<number, number>();
  const low = new Map<number, number>();
  const cyclic = new Set<number>();
  let counter = 0;
  for (const root of adjacency.keys()) {
    if (order.has(root)) continue;
    // Iterative DFS: stack of [node, parent, next neighbour index].
    const stack: Array<[number, number, number]> = [[root, -1, 0]];
    order.set(root, counter);
    low.set(root, counter++);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [v, parent] = top;
      const nbs = adjacency.get(v) ?? [];
      if (top[2] < nbs.length) {
        const w = nbs[top[2]++];
        if (w === parent) continue;
        if (order.has(w)) {
          low.set(v, Math.min(low.get(v)!, order.get(w)!));
        } else {
          order.set(w, counter);
          low.set(w, counter++);
          stack.push([w, v, 0]);
        }
      } else {
        stack.pop();
        if (parent !== -1) {
          low.set(parent, Math.min(low.get(parent)!, low.get(v)!));
          // Edge parent-v is on a cycle unless it is a bridge.
          if (low.get(v)! <= order.get(parent)!) {
            cyclic.add(v);
            cyclic.add(parent);
          }
        }
      }
    }
  }
  return new Set([...adjacency.keys()].filter((id) => !cyclic.has(id)));
}

function maxX(points: Map<number, Point2D>): number {
  let max = -Infinity;
  for (const p of points.values()) max = Math.max(max, p.x);
  return max;
}

function collectComponent(seed: number, adjacency: Map<number, number[]>): number[] {
  const seen = new Set<number>([seed]);
  const queue = [seed];
  for (let i = 0; i < queue.length; i++) {
    for (const next of adjacency.get(queue[i]) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return queue;
}

// ---------- rings ----------

/** Simple cycles of at most MAX_RING_SIZE atoms, each reported once, as ordered atom ids. */
function findCycles(adjacency: Map<number, number[]>): number[][] {
  const seen = new Set<string>();
  const cycles: number[][] = [];
  const starts = [...adjacency.keys()].sort((a, b) => a - b);

  for (const start of starts) {
    const path = [start];
    const onPath = new Set<number>([start]);
    const search = (node: number): void => {
      if (cycles.length >= MAX_CYCLES) return;
      for (const next of adjacency.get(node) ?? []) {
        if (next === start && path.length >= 3) {
          const key = [...path].sort((a, b) => a - b).join(',');
          if (!seen.has(key)) {
            seen.add(key);
            cycles.push([...path]);
          }
        } else if (next > start && !onPath.has(next) && path.length < MAX_RING_SIZE) {
          path.push(next);
          onPath.add(next);
          search(next);
          path.pop();
          onPath.delete(next);
        }
      }
    };
    search(start);
  }
  return cycles;
}

/**
 * Keep the smallest cycles that each add a bond not already in a kept ring.
 * Each kept ring closes at least one bond that no other kept ring closes, so fused systems get all their rings.
 */
function selectRings(cycles: number[][]): number[][] {
  const sorted = [...cycles].sort((a, b) => a.length - b.length);
  const covered = new Set<string>();
  const kept: number[][] = [];
  for (const ring of sorted) {
    const edges = ring.map((id, i) => edgeKey(id, ring[(i + 1) % ring.length]));
    if (edges.every((e) => covered.has(e))) continue;
    edges.forEach((e) => covered.add(e));
    kept.push(ring);
  }
  return kept;
}

/** The smallest set of rings (at most MAX_RING_SIZE atoms) covering every ring bond, as ordered atom ids. */
export function smallRings(adjacency: Map<number, number[]>): number[][] {
  return selectRings(findCycles(adjacency));
}

/**
 * As many of the smallest rings as the graph has independent ones. smallRings leaves out a ring whose bonds
 * all lie in other rings, like the middle one of triphenylene.
 */
function independentRings(adjacency: Map<number, number[]>): number[][] {
  const bondIndex = new Map<string, number>();
  for (const [a, near] of adjacency) for (const b of near) if (a < b) bondIndex.set(edgeKey(a, b), bondIndex.size);
  const reduced = new Map<number, bigint>(); // sums of kept rings (as sets of bonds), by their highest bond
  const kept: number[][] = [];
  for (const ring of findCycles(adjacency).sort((a, b) => a.length - b.length)) {
    let bonds = 0n;
    ring.forEach((id, i) => (bonds |= 1n << BigInt(bondIndex.get(edgeKey(id, ring[(i + 1) % ring.length]))!)));
    while (bonds > 0n) {
      const highest = bonds.toString(2).length - 1;
      const other = reduced.get(highest);
      if (other === undefined) {
        reduced.set(highest, bonds);
        kept.push(ring);
        break;
      }
      bonds ^= other;
    }
  }
  return kept;
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

/**
 * Place rings of one component. The first ring is centred at (originX + R, 0); each later
 * ring that shares a bond with placed atoms is fused on that bond, and a ring sharing one
 * atom is attached there. Atoms placed here are appended to `members`.
 */
function placeRings(
  rings: number[][],
  bondLength: number,
  originX: number,
  placed: Map<number, Point2D>,
  members: number[],
  used: Set<number[]> = new Set()
): void {
  if (rings.length === 0) return;

  const first = rings[0];
  const r0 = polygonRadius(first.length, bondLength);
  const centre = new Point2D(originX + r0, 0);
  first.forEach((id, k) => {
    const angle = -Math.PI / 2 + (TWO_PI * k) / first.length;
    placed.set(id, new Point2D(centre.x + r0 * Math.cos(angle), centre.y + r0 * Math.sin(angle)));
    members.push(id);
  });

  used.add(first);
  growRingSystems(rings, used, bondLength, placed, members);
}

/**
 * Place every unused ring that shares a bond (fused) or an atom (spiro) with placed atoms, repeatedly,
 * so a whole ring system follows from the rings already placed.
 */
function growRingSystems(
  rings: number[][],
  used: Set<number[]>,
  bondLength: number,
  placed: Map<number, Point2D>,
  members: number[]
): void {
  let progress = true;
  while (progress) {
    progress = false;
    for (const ring of rings) {
      if (used.has(ring)) continue;
      const placedIdx = ring.map((id, i) => (placed.has(id) ? i : -1)).filter((i) => i >= 0);
      if (placedIdx.length === 2) {
        const [i, j] = placedIdx;
        const adjacent = (j - i + ring.length) % ring.length === 1 || (i - j + ring.length) % ring.length === 1;
        if (!adjacent) continue;
        fuseRingOnBond(ring, ring[i], ring[j], bondLength, placed, members);
      } else if (placedIdx.length === 1) {
        attachRingAtAtom(ring, ring[placedIdx[0]], bondLength, placed, members);
      } else {
        continue;
      }
      used.add(ring);
      progress = true;
    }
  }
}

/** Place the ring on the side of bond a-b that faces away from the rest of the component. */
function fuseRingOnBond(
  ring: number[],
  a: number,
  b: number,
  bondLength: number,
  placed: Map<number, Point2D>,
  members: number[]
): void {
  const n = ring.length;
  const pa = placed.get(a)!;
  const pb = placed.get(b)!;
  const mid = new Point2D((pa.x + pb.x) / 2, (pa.y + pb.y) / 2);
  const abLength = Math.max(pa.distanceTo(pb), 1e-9);
  const c = centroid(members, placed);

  let px = -(pb.y - pa.y) / abLength;
  let py = (pb.x - pa.x) / abLength;
  if (px * (mid.x - c.x) + py * (mid.y - c.y) < 0) {
    px = -px;
    py = -py;
  }
  const R = polygonRadius(n, bondLength);
  const apothem = Math.sqrt(Math.max(0, R * R - (abLength / 2) ** 2));
  const centreX = mid.x + px * apothem;
  const centreY = mid.y + py * apothem;
  const startAngle = Math.atan2(pa.y - centreY, pa.x - centreX);

  // Choose the polygon orientation in which the next vertex is b.
  const vertex = (k: number, sign: number): Point2D => {
    const angle = startAngle + (sign * TWO_PI * k) / n;
    return new Point2D(centreX + R * Math.cos(angle), centreY + R * Math.sin(angle));
  };
  const sign = vertex(1, 1).distanceTo(pb) <= vertex(1, -1).distanceTo(pb) ? 1 : -1;

  const ia = ring.indexOf(a);
  const direction = ring[(ia + 1) % n] === b ? 1 : -1;
  for (let k = 1; k < n; k++) {
    const id = ring[((ia + direction * k) % n + n) % n];
    if (placed.has(id)) continue;
    placed.set(id, vertex(k, sign));
    members.push(id);
  }
}

/**
 * Attach the ring at atom a, growing away from the rest of the component, or along `towards`
 * (radians) when given: the ring's centre then lies straight on from the bond that reached a.
 */
function attachRingAtAtom(
  ring: number[],
  a: number,
  bondLength: number,
  placed: Map<number, Point2D>,
  members: number[],
  towards?: number
): void {
  const n = ring.length;
  const pa = placed.get(a)!;
  const c = centroid(members, placed);
  let ux = towards !== undefined ? Math.cos(towards) : pa.x - c.x;
  let uy = towards !== undefined ? Math.sin(towards) : pa.y - c.y;
  const len = Math.hypot(ux, uy);
  if (len < 1e-6) {
    ux = 0;
    uy = -1;
  } else {
    ux /= len;
    uy /= len;
  }
  const R = polygonRadius(n, bondLength);
  const centreX = pa.x + ux * R;
  const centreY = pa.y + uy * R;
  const startAngle = Math.atan2(pa.y - centreY, pa.x - centreX);

  const ia = ring.indexOf(a);
  for (let k = 1; k < n; k++) {
    const id = ring[(ia + k) % n];
    if (placed.has(id)) continue;
    const angle = startAngle + (TWO_PI * k) / n;
    placed.set(id, new Point2D(centreX + R * Math.cos(angle), centreY + R * Math.sin(angle)));
    members.push(id);
  }
}

/** A ring system with a large ring, drawn around its own origin. */
interface DrawnSystem extends RingSystem {
  drawn: RingDrawing;
  /** Drawn by BridgedRingLayout.ts: its bonds are uneven on purpose, so the relaxation leaves its shape alone. */
  bridged?: boolean;
}

/** Joined small rings on their own: polygons, then any atom those leave out, relaxed if they do not fit. */
function drawSmallRings(
  rings: number[][],
  adjacency: Map<number, number[]>,
  linearAtoms: Set<number>,
  bondLength: number
): Map<number, Point2D> {
  const atoms = new Set(rings.flat());
  const inside = new Map([...atoms].map((id) => [id, (adjacency.get(id) ?? []).filter((n) => atoms.has(n))]));
  const placed = new Map<number, Point2D>();
  const members: number[] = [];
  placeRings(rings, bondLength, 0, placed, members);
  placeBreadthFirst(members, inside, placed, bondLength);
  const pairs = [...inside].flatMap(([a, near]) => near.filter((b) => b > a).map((b) => [a, b] as [number, number]));
  const uneven = pairs.some(([a, b]) => Math.abs(placed.get(a)!.distanceTo(placed.get(b)!) / bondLength - 1) > 0.05);
  const points = [...placed.values()];
  const crowded = points.some((p, i) => points.slice(i + 1).some((q) => p.distanceTo(q) < COLLISION_RADIUS * bondLength));
  if (uneven || crowded) relax(pairs, inside, linearAtoms, placed, bondLength);
  return placed;
}

/** The group of joined rings that has this ring's atoms. */
function joinedWith(ring: number[], groups: number[][][]): number[][] {
  return groups.find((group) => group.some((other) => other.includes(ring[0])))!;
}

/**
 * Joined small rings that do not fit together as polygons, drawn as a whole; null for rings that do fit.
 * `rings` are those that the rest of the layout goes by.
 */
function drawBridgedRings(
  joined: number[][],
  rings: number[][],
  adjacency: Map<number, number[]>,
  linearAtoms: Set<number>,
  bondLength: number
): BridgedDrawing | null {
  const atoms = new Set(joined.flat());
  const own = rings.filter((ring) => atoms.has(ring[0]));
  const used = new Set<number[]>();
  placeRings(own, bondLength, 0, new Map(), [], used);
  if (used.size === joined.length && !hasBridge(joined)) return null;
  const plain = drawSmallRings(own, adjacency, linearAtoms, bondLength);
  return layoutBridgedRings([...atoms], adjacency, bondLength, plain, independentRings);
}

/**
 * Attach a drawn ring system at atom `id`, already placed next to `parent`. Of the two mirror images and
 * the free directions around the parent, take the one with fewest clashes and crossings.
 */
function attachSystem(
  system: DrawnSystem,
  parent: number,
  id: number,
  adjacency: Map<number, number[]>,
  bondLength: number,
  placed: Map<number, Point2D>,
  members: number[],
  sides: Map<number, Point2D>
): void {
  const origin = placed.get(parent)!;
  const local = system.drawn.atoms.get(id)!;
  const way = directionOf(local, system.drawn.sides.get(parent) ?? new Point2D(local.x, local.y - 1));
  const first = directionOf(origin, placed.get(id)!);
  const others = (adjacency.get(parent) ?? [])
    .filter((n) => n !== id && placed.has(n))
    .map((n) => directionOf(origin, placed.get(n)!));
  const drawnBonds = members.flatMap((a) =>
    (adjacency.get(a) ?? []).filter((b) => b > a && b !== id && a !== id && placed.has(b)).map((b) => [placed.get(a)!, placed.get(b)!])
  );
  const systemBonds = [...system.atoms].flatMap((a) =>
    (adjacency.get(a) ?? []).filter((b) => b > a && system.atoms.has(b)).map((b) => [a, b])
  );

  let best = (p: Point2D): Point2D => p;
  let bestScore = Infinity;
  for (let step = 0; step < Math.round(TWO_PI / DIRECTION_STEP); step++) {
    const angle = first + step * DIRECTION_STEP;
    const spread = Math.min(Math.PI, ...others.map((t) => angularDistance(angle, t)));
    if (step > 0 && spread < Math.PI / 2) continue;
    const at = new Point2D(origin.x + bondLength * Math.cos(angle), origin.y + bondLength * Math.sin(angle));
    for (const mirror of [1, -1]) {
      const turn = angle + Math.PI - mirror * way;
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      const move = (p: Point2D): Point2D => {
        const dx = p.x - local.x;
        const dy = mirror * (p.y - local.y);
        return new Point2D(at.x + dx * c - dy * s, at.y + dx * s + dy * c);
      };
      const points = new Map([...system.drawn.atoms].map(([atom, p]) => [atom, move(p)]));
      let score = angularDistance(angle, first) * 0.5 + Math.max(0, (2 * Math.PI) / 3 - spread);
      for (const [other, q] of placed) {
        if (other === parent || other === id) continue;
        for (const p of points.values()) if (p.distanceTo(q) < REPULSION_RADIUS * bondLength) score += 2;
      }
      for (const [a, b] of systemBonds) {
        for (const [from, to] of drawnBonds) if (crosses(points.get(a)!, points.get(b)!, from, to)) score += 5;
      }
      if (score < bestScore) {
        bestScore = score;
        best = move;
      }
    }
  }
  placeSystem(system, best, placed, members, sides);
}

/** Place a drawn ring system, moved as a whole, and note where its side groups go. */
function placeSystem(
  system: DrawnSystem,
  move: (p: Point2D) => Point2D,
  placed: Map<number, Point2D>,
  members: number[],
  sides: Map<number, Point2D>
): void {
  for (const [id, p] of system.drawn.atoms) {
    if (!placed.has(id)) members.push(id);
    placed.set(id, move(p));
  }
  for (const [id, p] of system.drawn.sides) sides.set(id, move(p));
}

const UNTANGLE_ROUNDS = 6;

/**
 * Side groups are placed one atom at a time and can run into each other. Turn whole branches around the
 * bond that holds them, by mirroring or by a small angle, as long as that removes clashes and crossings.
 */
function untangleSideGroups(
  system: DrawnSystem,
  adjacency: Map<number, number[]>,
  placed: Map<number, Point2D>,
  bondLength: number,
  rings: number[][],
  doubleBonds: Set<string>
): void {
  // Bonds that hold a branch, from the ring outwards.
  const branches: Array<{ a: number; b: number; atoms: Set<number> }> = [];
  const seen = new Set(system.atoms);
  const queue = [...system.atoms];
  for (let i = 0; i < queue.length; i++) {
    for (const next of adjacency.get(queue[i]) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
      const side = sideAcross(queue[i], next, adjacency);
      // Turning what hangs on a double bond would swap cis and trans.
      if (side && !doubleBonds.has(edgeKey(queue[i], next))) branches.push({ a: queue[i], b: next, atoms: new Set(side) });
    }
  }
  const bonds = queue.flatMap((a) => (adjacency.get(a) ?? []).filter((b) => b > a).map((b) => [a, b]));
  const ringsHere = rings.filter((ring) => seen.has(ring[0]));

  /** Clashes, crossings and groups inside rings between a branch at these positions and everything else. */
  const conflicts = (branch: (typeof branches)[0], at: Map<number, Point2D>): number => {
    const moving = (id: number) => branch.atoms.has(id);
    const p = (id: number) => at.get(id) ?? placed.get(id)!;
    const own = bonds.filter(([a, b]) => moving(a) || moving(b));
    const rest = bonds.filter(([a, b]) => !moving(a) && !moving(b));
    let score = 0;
    for (const [a, b] of own) {
      for (const [c, d] of rest) {
        if (a !== c && a !== d && b !== c && b !== d && crosses(p(a), p(b), p(c), p(d))) score += 3;
      }
    }
    for (const id of branch.atoms) {
      for (const other of queue) {
        if (moving(other) || other === branch.a) continue;
        const d = p(id).distanceTo(p(other)) / bondLength;
        if (d < REPULSION_RADIUS) score += d < COLLISION_RADIUS ? 2 : 0.5;
      }
    }
    for (const ring of ringsHere) {
      const outline = ring.map(p);
      const inRing = moving(ring[0]);
      for (const id of inRing ? queue.filter((other) => !moving(other)) : branch.atoms) {
        if (!ring.includes(id) && insidePolygon(p(id).x, p(id).y, outline)) score += 2;
      }
    }
    // Bonds squeezed together on the atom that holds the branch.
    const pa = placed.get(branch.a)!;
    for (const other of adjacency.get(branch.a) ?? []) {
      if (other === branch.b) continue;
      const gap = angularDistance(directionOf(pa, p(branch.b)), directionOf(pa, placed.get(other)!));
      score += 4 * Math.max(0, Math.PI / 2 - gap);
    }
    return score;
  };

  for (let round = 0; round < UNTANGLE_ROUNDS; round++) {
    let improved = false;
    for (const branch of branches) {
      const pa = placed.get(branch.a)!;
      const axis = directionOf(pa, placed.get(branch.b)!);
      let bestScore = conflicts(branch, new Map());
      if (bestScore < 0.5) continue;
      let best: Map<number, Point2D> | null = null;
      // Turning a branch on a double-bonded atom could change cis into trans; mirroring it cannot.
      const onDouble = (adjacency.get(branch.a) ?? []).some((n) => doubleBonds.has(edgeKey(branch.a, n)));
      const turns = onDouble ? [0] : [0, 1, -1, 2, -2, 3, -3, 4, -4].map((k) => k * DIRECTION_STEP);
      for (const turn of turns) {
        for (const mirror of [1, -1]) {
          if (turn === 0 && mirror === 1) continue;
          const at = new Map<number, Point2D>();
          for (const id of branch.atoms) {
            const q = placed.get(id)!;
            const r = pa.distanceTo(q);
            const angle = axis + turn + mirror * (directionOf(pa, q) - axis);
            at.set(id, new Point2D(pa.x + r * Math.cos(angle), pa.y + r * Math.sin(angle)));
          }
          const score = conflicts(branch, at) + 0.2 * Math.abs(turn);
          if (score < bestScore - 0.1) {
            bestScore = score;
            best = at;
          }
        }
      }
      if (!best) continue;
      best.forEach((p, id) => placed.set(id, p));
      improved = true;
    }
    if (!improved) break;
  }
}

// ---------- chains ----------

/**
 * Place every unplaced atom reachable from `members` (which already has positions).
 * Each new atom gets the free direction that avoids overlaps and keeps the spread.
 */
function placeBreadthFirst(
  members: number[],
  adjacency: Map<number, number[]>,
  placed: Map<number, Point2D>,
  bondLength: number,
  linearAtoms: Set<number> = new Set(),
  chainAtoms: Set<number> = new Set(),
  rings: number[][] = [],
  usedRings: Set<number[]> = new Set(),
  systemOf: Map<number, DrawnSystem> = new Map(),
  sides: Map<number, Point2D> = new Map()
): void {
  const queue = [...members];
  const ringsOf = new Map<number, number[][]>();
  for (const ring of rings) for (const id of ring) (ringsOf.get(id) ?? ringsOf.set(id, []).get(id)!).push(ring);
  const allRings = [...rings, ...[...new Set(systemOf.values())].flatMap((system) => system.large)];
  while (queue.length > 0) {
    const atomId = queue.shift()!;
    const origin = placed.get(atomId)!;
    const neighbours = adjacency.get(atomId) ?? [];
    const fresh = neighbours.filter((id) => !placed.has(id));
    if (fresh.length === 0) continue;

    const taken = neighbours
      .filter((id) => placed.has(id))
      .map((id) => directionOf(origin, placed.get(id)!));
    const linear = linearAtoms.has(atomId) && neighbours.length === 2;
    const ideal = linear ? Math.PI : idealSpread(neighbours.length);
    // A chain atom with two bonds should be bent by exactly the ideal (120, or 180 if linear), not merely
    // at least the ideal: otherwise "straight on" scores as well as the 120-degree bend (C=C-C drawn straight).
    // Ring atoms keep the looser rule, which lets large rings close.
    const exact = neighbours.length === 2 && chainAtoms.has(atomId);

    for (const id of fresh) {
      if (placed.has(id)) continue;
      const kept = systemOf.has(atomId) ? sides.get(id) : undefined;
      const angle = kept
        ? directionOf(origin, kept)
        : bestDirection(atomId, origin, taken, ideal, placed, members, bondLength, exact, allRings);
      placed.set(
        id,
        new Point2D(origin.x + bondLength * Math.cos(angle), origin.y + bondLength * Math.sin(angle))
      );
      taken.push(angle);
      members.push(id);
      queue.push(id);

      // A bond into a ring that is not drawn yet (rings joined by a chain or a single bond): draw that
      // ring, and every ring fused to it, as regular polygons now, rather than atom by atom.
      const system = systemOf.get(id);
      if (system) {
        const before = members.length;
        attachSystem(system, atomId, id, adjacency, bondLength, placed, members, sides);
        system.small.forEach((r) => usedRings.add(r));
        queue.push(...members.slice(before));
        continue;
      }
      const ring = (ringsOf.get(id) ?? []).find((r) => !usedRings.has(r) && r.every((x) => x === id || !placed.has(x)));
      if (ring) {
        const before = members.length;
        attachRingAtAtom(ring, id, bondLength, placed, members, angle);
        usedRings.add(ring);
        // Rings joined to this one grow away from it, not from the middle of the molecule: the middle can lie
        // past the far side and fold them over each other.
        const ringAtoms = members.splice(before);
        growRingSystems(rings, usedRings, bondLength, placed, ringAtoms);
        members.push(...ringAtoms);
        queue.push(...members.slice(before));
      }
    }
  }
}

/** Number of placed atoms, other than the parent, too close to a new atom in this direction. */
function clashesAt(
  parent: number,
  origin: Point2D,
  angle: number,
  placed: Map<number, Point2D>,
  bondLength: number
): number {
  const x = origin.x + bondLength * Math.cos(angle);
  const y = origin.y + bondLength * Math.sin(angle);
  let clashes = 0;
  for (const [id, q] of placed) {
    if (id !== parent && Math.hypot(x - q.x, y - q.y) < COLLISION_RADIUS * bondLength) clashes += 1;
  }
  return clashes;
}

/** Direction for a new bond from `origin` that avoids clashes and keeps the ideal spread. */
function bestDirection(
  atomId: number,
  origin: Point2D,
  taken: number[],
  ideal: number,
  placed: Map<number, Point2D>,
  members: number[],
  bondLength: number,
  exact: boolean = false,
  rings: number[][] = []
): number {
  // Prefer directions pointing away from the centre of the component built so far.
  const c = centroid(members, placed);
  const outward =
    Math.hypot(origin.x - c.x, origin.y - c.y) < 1e-6 ? -Math.PI / 2 : Math.atan2(origin.y - c.y, origin.x - c.x);

  const drawnRings = rings.filter((r) => r.every((id) => placed.has(id))).map((r) => r.map((id) => placed.get(id)!));

  let best = outward;
  let bestScore = Infinity;
  const steps = Math.round(TWO_PI / DIRECTION_STEP);
  for (let step = 0; step < steps; step++) {
    const angle = step * DIRECTION_STEP;
    const x = origin.x + bondLength * Math.cos(angle);
    const y = origin.y + bondLength * Math.sin(angle);

    let clashes = clashesAt(atomId, origin, angle, placed, bondLength);
    // The middle of a six-membered ring is a full bond length from its atoms, so the clash test alone sees it as free.
    if (drawnRings.some((ring) => insidePolygon(x, y, ring))) clashes += INSIDE_RING_COST;

    let minSeparation = Infinity;
    for (const t of taken) minSeparation = Math.min(minSeparation, angularDistance(angle, t));
    const spreadViolation =
      taken.length === 0 ? 0 : exact ? Math.abs(ideal - minSeparation) : Math.max(0, ideal - minSeparation);

    const score = clashes * 1000 + spreadViolation * 10 + angularDistance(angle, outward) * 0.5;
    if (score < bestScore) {
      bestScore = score;
      best = angle;
    }
  }
  return best;
}

// ---------- relaxation ----------

/** Gradient descent on bond length, bond angle and non-bonded repulsion terms. Updates `placed` in place. */
function relax(
  pairs: Array<[number, number]>,
  adjacency: Map<number, number[]>,
  linearAtoms: Set<number>,
  placed: Map<number, Point2D>,
  bondLength: number,
  chainAtoms: Set<number> = new Set(),
  systemOf: Map<number, DrawnSystem> = new Map()
): void {
  const ids = [...placed.keys()];
  const n = ids.length;
  const index = new Map<number, number>(ids.map((id, i) => [id, i]));

  const x = new Float64Array(n);
  const y = new Float64Array(n);
  ids.forEach((id, i) => {
    const p = placed.get(id)!;
    x[i] = p.x;
    y[i] = p.y;
  });

  const bonded = new Uint8Array(n * n);
  const bondIdx: Array<[number, number]> = [];
  for (const [a, b] of pairs) {
    const i = index.get(a)!;
    const j = index.get(b)!;
    bondIdx.push([i, j]);
    bonded[i * n + j] = 1;
    bonded[j * n + i] = 1;
  }

  const neighbourIdx = ids.map((id) => (adjacency.get(id) ?? []).map((nb) => index.get(nb)!));
  const idealAngle = ids.map((id, i) =>
    linearAtoms.has(id) && neighbourIdx[i].length === 2 ? Math.PI : idealSpread(neighbourIdx[i].length)
  );

  // A bent chain atom that starts exactly straight would stay straight: the angle force vanishes at 180 degrees.
  // Nudge it sideways so the relaxation can bend it.
  for (let j = 0; j < n; j++) {
    const nb = neighbourIdx[j];
    if (nb.length !== 2 || idealAngle[j] >= Math.PI || !chainAtoms.has(ids[j])) continue;
    const ux = x[nb[0]] - x[j];
    const uy = y[nb[0]] - y[j];
    const vx = x[nb[1]] - x[j];
    const vy = y[nb[1]] - y[j];
    const cos = (ux * vx + uy * vy) / Math.max(Math.hypot(ux, uy) * Math.hypot(vx, vy), 1e-9);
    if (cos > -0.999) continue;
    const len = Math.max(Math.hypot(ux, uy), 1e-9);
    x[j] += (-uy / len) * 0.2 * bondLength;
    y[j] += (ux / len) * 0.2 * bondLength;
  }

  // Large rings are drawn already: keep the angles they have, so they stay open.
  const angleAt = (j: number, i: number, k: number): number => {
    const system = systemOf.get(ids[j]);
    if (!system) return idealAngle[j];
    const now = (a: number, b: number) =>
      angularDistance(Math.atan2(y[a] - y[j], x[a] - x[j]), Math.atan2(y[b] - y[j], x[b] - x[j]));
    const inRing = neighbourIdx[j].filter((n) => system.atoms.has(ids[n]));
    if (neighbourIdx[j].length !== 3 || inRing.length !== 2 || (inRing.includes(i) && inRing.includes(k))) return now(i, k);
    return Math.PI - now(inRing[0], inRing[1]) / 2;
  };
  const idealPairs = neighbourIdx.map((nb, j) => nb.map((i) => nb.map((k) => (i === k ? 0 : angleAt(j, i, k)))));

  // The same goes for the distances within a bridged ring system.
  const inBridged = (i: number, j: number): boolean => {
    const system = systemOf.get(ids[i]);
    return system?.bridged === true && system === systemOf.get(ids[j]);
  };
  const restLength = bondIdx.map(([i, j]) => (inBridged(i, j) ? Math.hypot(x[i] - x[j], y[i] - y[j]) : bondLength));
  const free = new Uint8Array(n * n);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) free[i * n + j] = bonded[i * n + j] || inBridged(i, j) ? 0 : 1;

  const L = bondLength;
  const kAngle = 0.5 * L * L;
  const repelDistance = REPULSION_RADIUS * L;
  const gx = new Float64Array(n);
  const gy = new Float64Array(n);

  for (let step = 0; step < RELAX_STEPS; step++) {
    const rate = 0.02 + 0.08 * (1 - step / RELAX_STEPS);
    gx.fill(0);
    gy.fill(0);

    // Bond length: E = (d - L)^2
    for (const [bond, [i, j]] of bondIdx.entries()) {
      const dx = x[j] - x[i];
      const dy = y[j] - y[i];
      const d = Math.max(Math.hypot(dx, dy), 1e-9);
      const f = (2 * (d - restLength[bond])) / d;
      gx[i] -= f * dx;
      gy[i] -= f * dy;
      gx[j] += f * dx;
      gy[j] += f * dy;
    }

    // Bond angles at each atom: E = kAngle * (theta - ideal)^2
    for (let j = 0; j < n; j++) {
      const nb = neighbourIdx[j];
      for (let a = 0; a < nb.length; a++) {
        for (let b = a + 1; b < nb.length; b++) {
          const i = nb[a];
          const k = nb[b];
          const ux = x[i] - x[j];
          const uy = y[i] - y[j];
          const vx = x[k] - x[j];
          const vy = y[k] - y[j];
          const lu = Math.max(Math.hypot(ux, uy), 1e-9);
          const lv = Math.max(Math.hypot(vx, vy), 1e-9);
          const c = Math.min(1, Math.max(-1, (ux * vx + uy * vy) / (lu * lv)));
          const s = Math.max(Math.sqrt(1 - c * c), 1e-4);
          const theta = Math.acos(c);
          const dEdc = (2 * kAngle * (theta - idealPairs[j][a][b])) * (-1 / s);

          const dcux = vx / (lu * lv) - (c * ux) / (lu * lu);
          const dcuy = vy / (lu * lv) - (c * uy) / (lu * lu);
          const dcvx = ux / (lu * lv) - (c * vx) / (lv * lv);
          const dcvy = uy / (lu * lv) - (c * vy) / (lv * lv);

          gx[i] += dEdc * dcux;
          gy[i] += dEdc * dcuy;
          gx[k] += dEdc * dcvx;
          gy[k] += dEdc * dcvy;
          gx[j] -= dEdc * (dcux + dcvx);
          gy[j] -= dEdc * (dcuy + dcvy);
        }
      }
    }

    // Non-bonded repulsion: E = w * (D - d)^2 for d < D
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (!free[i * n + j]) continue;
        const dx = x[j] - x[i];
        const dy = y[j] - y[i];
        const d = Math.hypot(dx, dy);
        if (d >= repelDistance) continue;
        const dd = Math.max(d, 1e-9);
        const f = (2 * REPULSION_WEIGHT * (repelDistance - dd)) / dd;
        gx[i] += f * dx;
        gy[i] += f * dy;
        gx[j] -= f * dx;
        gy[j] -= f * dy;
      }
    }

    for (let i = 0; i < n; i++) {
      x[i] -= rate * gx[i];
      y[i] -= rate * gy[i];
    }
  }

  ids.forEach((id, i) => placed.set(id, new Point2D(x[i], y[i])));
}
