import { Point2D } from './Point2D';

/**
 * Layout of ring systems that contain a large ring (more than 8 atoms): macrolides, cyclic peptides,
 * crown ethers, porphyrins and so on.
 *
 * A regular polygon stops working here: a 20-membered one is a circle whose bonds are nearly straight,
 * and it cannot hold a trans double bond. A large ring is drawn as a closed zigzag instead.
 *
 * 1. The ring is cut into pieces: single atoms, which turn the path left or right, and the small-ring
 *    systems it runs through (a proline, a pyrrole of a porphyrin), which keep their own shape.
 * 2. A beam search joins the pieces one by one along a round guide. It keeps side groups outside,
 *    keeps the given cis/trans of double bonds, and avoids atoms already drawn.
 * 3. The best few paths are closed exactly by moving atoms until the distances fit, and the most
 *    readable one is kept.
 *
 * Further large rings that share atoms with the first are added the same way, as paths between atoms
 * already drawn.
 */

/** A double bond a=b with one substituent on each end, on the same side of the bond when `cis`. */
export interface CisTrans {
  a: number;
  b: number;
  onA: number;
  onB: number;
  cis: boolean;
}

/** Rings joined through shared atoms, at least one of them large. */
export interface RingSystem {
  atoms: Set<number>;
  small: number[][];
  large: number[][];
}

const TWO_PI = 2 * Math.PI;
/** Turn of the path at an ordinary ring atom (bonds at 120 degrees). */
const TURN = Math.PI / 3;
/** Paths kept after each step of the search. */
const BEAM_WIDTH = 100;
/** Paths per guide that are closed exactly and compared. */
const FINALISTS = 6;
/** Atoms in all the paths compared at one step, so that very large rings do not take long. */
const FINALIST_ATOMS = 1000;
/** Length of the guide as a fraction of the stretched-out path: a zigzag is shorter than its bonds. */
const GUIDE_SCALES = [0.7, 0.8, 0.9, 1];
const REFINE_STEPS = 150;
/** Ring systems up to this size are drawn again from another ring when bonds cross. */
const MAX_RETRY_ATOMS = 60;
/** Cost of two bonds crossing, when drawings are compared. */
const CROSSING_COST = 25;
/** Cost of a side group inside the ring, by its number of atoms (6 or more count as 6). */
const INWARD_COST = [0, 1, 3, 5, 7, 9, 12];
/** Highest cost of small rings drawn inside the large one. */
const BODY_INSIDE_COST = 4;
/** Rings with up to this many single atoms are also tried as a rounded polygon, all of them turning the same way. */
const MAX_ROUND_ATOMS = 12;

type Placed = Map<number, Point2D>;
type Adjacency = Map<number, number[]>;

/** Drawn ring atoms, and where the first atoms of their side groups go. */
export interface RingDrawing {
  atoms: Placed;
  sides: Placed;
}

// ---------- finding large rings ----------

/**
 * For every ring bond that no small ring covers, the shortest ring through it, as ordered atom ids.
 * `smallSize` is the size up to which rings count as small.
 */
export function findLargeRings(
  adjacency: Adjacency,
  smallRings: number[][],
  chainAtoms: Set<number>,
  smallSize: number
): number[][] {
  const covered = new Set<string>();
  const cover = (ring: number[]) => ring.forEach((id, i) => covered.add(bondKey(id, ring[(i + 1) % ring.length])));
  smallRings.forEach(cover);

  const candidates: number[][] = [];
  for (const [a, neighbours] of adjacency) {
    if (chainAtoms.has(a)) continue;
    for (const b of neighbours) {
      if (b < a || chainAtoms.has(b) || covered.has(bondKey(a, b))) continue;
      const ring = shortestRing(a, b, adjacency);
      if (ring) candidates.push(ring);
    }
  }
  candidates.sort((p, q) => p.length - q.length);

  const kept: number[][] = [];
  for (const ring of candidates) {
    if (ring.length <= smallSize) continue; // the search for small rings stops at a limit and left this one out
    if (ring.every((id, i) => covered.has(bondKey(id, ring[(i + 1) % ring.length])))) continue;
    cover(ring);
    kept.push(ring);
  }
  return kept;
}

/** Shortest ring containing bond a-b, or null if the bond is not in a ring. */
function shortestRing(a: number, b: number, adjacency: Adjacency): number[] | null {
  const from = new Map<number, number>([[a, a]]);
  const queue = [a];
  for (let i = 0; i < queue.length; i++) {
    for (const next of adjacency.get(queue[i]) ?? []) {
      if (from.has(next) || (queue[i] === a && next === b)) continue;
      from.set(next, queue[i]);
      if (next === b) {
        const ring = [b];
        while (ring[ring.length - 1] !== a) ring.push(from.get(ring[ring.length - 1])!);
        return ring;
      }
      queue.push(next);
    }
  }
  return null;
}

function bondKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

/** Group rings that share atoms; only the groups that hold a large ring are returned, biggest first. */
export function largeRingSystems(small: number[][], large: number[][]): RingSystem[] {
  return joinRings([...small, ...large])
    .map((rings) => ({
      atoms: new Set(rings.flat()),
      small: rings.filter((r) => !large.includes(r)),
      large: rings.filter((r) => large.includes(r)),
    }))
    .filter((system) => system.large.length > 0)
    .sort((p, q) => q.atoms.size - p.atoms.size);
}

/** Group rings that share atoms. */
export function joinRings(rings: number[][]): number[][][] {
  let groups: Array<{ atoms: Set<number>; rings: number[][] }> = [];
  for (const ring of rings) {
    const touching = groups.filter((g) => ring.some((id) => g.atoms.has(id)));
    groups = groups.filter((g) => !touching.includes(g));
    groups.push({
      atoms: new Set([...touching.flatMap((g) => [...g.atoms]), ...ring]),
      rings: [...touching.flatMap((g) => g.rings), ring],
    });
  }
  return groups.map((g) => g.rings);
}

// ---------- one ring system ----------

/** What the layout needs to know about the molecule around the rings. */
interface Context {
  adjacency: Adjacency;
  bondLength: number;
  linearAtoms: Set<number>;
  system: RingSystem;
  /** Small-ring systems, drawn in their own coordinates. */
  bodies: Placed[];
  bodyOf: Map<number, Placed>;
  cisTrans: Map<string, CisTrans>;
  /** Atoms hanging from each ring atom outside the ring system, capped. */
  branchSize: Map<number, number>;
}

/**
 * A drawing of the ring system around an arbitrary origin, or null when it has a shape this layout
 * does not handle. `drawSmallRings` draws a set of joined small rings on its own.
 */
export function layoutLargeRings(
  system: RingSystem,
  adjacency: Adjacency,
  bondLength: number,
  linearAtoms: Set<number>,
  cisTrans: CisTrans[],
  drawSmallRings: (rings: number[][]) => Placed
): RingDrawing | null {
  const bodies = joinRings(system.small).map(drawSmallRings);
  const bodyOf = new Map<number, Placed>();
  for (const body of bodies) for (const id of body.keys()) bodyOf.set(id, body);
  if (system.small.some((ring) => ring.some((id) => !bodyOf.has(id)))) return null;
  const context: Context = {
    adjacency,
    bondLength,
    linearAtoms,
    system,
    bodies,
    bodyOf,
    cisTrans: new Map(cisTrans.map((c) => [bondKey(c.a, c.b), c])),
    branchSize: branchSizes(system, adjacency),
  };

  // Start with the ring that touches most of the others. If bonds then cross, a different start may do better.
  const touching = (ring: number[]) => system.large.filter((r) => r.some((id) => ring.includes(id))).length;
  const starts = [...system.large].sort((p, q) => touching(q) - touching(p) || q.length - p.length);
  let best: RingDrawing | null = null;
  let bestScore = Infinity;
  for (const start of starts.slice(0, system.atoms.size <= MAX_RETRY_ATOMS ? 2 : 1)) {
    const drawn = drawFrom(start, context);
    const score = drawn ? unreadability(drawn.atoms, drawn.sides, context) : Infinity;
    if (score < bestScore) {
      bestScore = score;
      best = drawn;
    }
    if (bestScore < CROSSING_COST) break;
  }
  return best;
}

/** Draw one large ring, then the others as paths between drawn atoms; null if one cannot be drawn. */
function drawFrom(start: number[], context: Context): RingDrawing | null {
  let placed: Placed = new Map();
  let sides: Placed = new Map();
  const waiting = [...context.system.large];
  while (waiting.length > 0) {
    const drawnPart = (ring: number[]) => ring.filter((id) => placed.has(id)).length / ring.length;
    const ring = placed.size === 0 ? start : waiting.reduce((a, b) => (drawnPart(b) > drawnPart(a) ? b : a));
    waiting.splice(waiting.indexOf(ring), 1);

    if (placed.size === 0) {
      const pieces = cutIntoPieces(ring, true, context);
      if (pieces) {
        const drawn = findPath(pieces, null, placed, context);
        if (!drawn) return null;
        ({ atoms: placed, sides } = drawn);
        continue;
      }
      // The ring visits one small-ring system twice: draw that first, then the paths between its atoms.
      const twice = context.bodies.find((body) => runsOf(ring, (id) => body.has(id)).length > 1)!;
      placed = new Map(twice);
    }

    for (;;) {
      const [gap] = runsOf(ring, (id) => !placed.has(id));
      if (!gap) break;
      const before = ring[(ring.indexOf(gap[0]) - 1 + ring.length) % ring.length];
      const after = ring[(ring.indexOf(gap[gap.length - 1]) + 1) % ring.length];
      const pieces = cutIntoPieces(gap, false, context);
      const drawn = pieces && findPath(pieces, [before, after], placed, context);
      if (!drawn) return null;
      ({ atoms: placed, sides } = drawn);
    }
  }
  return { atoms: placed, sides };
}

/** Number of atoms (at most 6) outside the ring system on each of its atoms. */
function branchSizes(system: RingSystem, adjacency: Adjacency): Map<number, number> {
  const sizes = new Map<number, number>();
  for (const id of system.atoms) {
    const queue = (adjacency.get(id) ?? []).filter((n) => !system.atoms.has(n));
    const seen = new Set(queue);
    for (let i = 0; i < queue.length && seen.size < 6; i++) {
      for (const next of adjacency.get(queue[i]) ?? []) {
        if (next === id || seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    sizes.set(id, Math.min(6, seen.size));
  }
  return sizes;
}

/** Stretches of consecutive ring atoms that pass the test, in ring order; the ring is treated as closed. */
function runsOf(ring: number[], test: (id: number) => boolean): number[][] {
  const start = ring.findIndex((id, i) => test(id) && !test(ring[(i - 1 + ring.length) % ring.length]));
  if (start < 0) return ring.some(test) ? [[...ring]] : [];
  const runs: number[][] = [];
  for (let k = 0; k < ring.length; k++) {
    const id = ring[(start + k) % ring.length];
    if (!test(id)) continue;
    const previous = ring[(start + k - 1 + ring.length) % ring.length];
    if (k === 0 || !test(previous)) runs.push([]);
    runs[runs.length - 1].push(id);
  }
  return runs;
}

// ---------- pieces of a path ----------

/** One way to add a piece, in a frame where the path arrives at the origin heading along +x. */
interface Shape {
  ids: number[];
  x: number[];
  y: number[];
  /** Places the first atoms of side groups will take. */
  stubX: number[];
  stubY: number[];
  /** Heading of the bond that leaves the piece, relative to the one that arrived. */
  turn: number;
  /** The piece's last path atom, where the next bond starts. */
  endX: number;
  endY: number;
  cost: number;
}

interface Piece {
  /** Path atoms in order: one, or several inside the same small-ring system. */
  path: number[];
  shapes: Shape[];
}

/** Cut a ring (`closed`) or a stretch of one into pieces; null if it visits a small-ring system twice. */
function cutIntoPieces(atoms: number[], closed: boolean, context: Context): Piece[] | null {
  const { bodyOf } = context;
  let order = atoms;
  if (closed) {
    // Start at a single atom away from double bonds if there is one, otherwise where a body begins.
    const starts = (test: (id: number, previous: number) => boolean) =>
      atoms.findIndex((id, i) => test(id, atoms[(i - 1 + atoms.length) % atoms.length]));
    const onDouble = new Set([...context.cisTrans.values()].flatMap((c) => [c.a, c.b]));
    let start = starts((id) => !bodyOf.has(id) && !onDouble.has(id));
    if (start < 0) start = starts((id) => !bodyOf.has(id));
    if (start < 0) start = Math.max(0, starts((id, previous) => bodyOf.get(id) !== bodyOf.get(previous)));
    order = [...atoms.slice(start), ...atoms.slice(0, start)];
  }

  const paths: number[][] = [];
  const visited = new Set<Placed>();
  for (const id of order) {
    const body = bodyOf.get(id);
    const last = paths[paths.length - 1];
    if (body && last && bodyOf.get(last[0]) === body) {
      last.push(id);
      continue;
    }
    if (body) {
      if (visited.has(body)) return null;
      visited.add(body);
    }
    paths.push([id]);
  }
  return paths.map((path) => ({
    path,
    shapes: bodyOf.has(path[0]) ? bodyShapes(path, bodyOf.get(path[0])!, context) : atomShapes(path[0], context, TURN),
  }));
}

/** A single atom: the path turns left or right (or goes straight on at a triple bond). */
function atomShapes(id: number, context: Context, turn: number): Shape[] {
  const { adjacency, bondLength, linearAtoms, system, branchSize } = context;
  const degree = (adjacency.get(id) ?? []).length;
  const angles = linearAtoms.has(id) && degree === 2 ? [0] : [turn, -turn];
  const inSystem = (adjacency.get(id) ?? []).filter((n) => system.atoms.has(n)).length;
  return angles.map((angle) => {
    // Side groups sit opposite the two path bonds, evenly spread over the free sector.
    const back = Math.PI;
    const free = angle >= 0 ? TWO_PI - (back - angle) : TWO_PI - (back + angle);
    const stubs = Array.from({ length: Math.max(0, degree - 2) }, (_, k) => {
      const step = (free * (k + 1)) / (degree - 1);
      return angle >= 0 ? back + step : back - step;
    });
    // An inward corner puts its side groups inside the ring. A carbonyl oxygen fits there, a long chain does not.
    let cost = 0;
    if (angle < 0) {
      cost = 0.3 + INWARD_COST[branchSize.get(id) ?? 0] + 2.5 * Math.max(0, inSystem - 2);
      if (degree > 3) cost += 2;
    }
    return {
      ids: [id],
      x: [0],
      y: [0],
      stubX: stubs.map((a) => bondLength * Math.cos(a)),
      stubY: stubs.map((a) => bondLength * Math.sin(a)),
      turn: angle,
      endX: 0,
      endY: 0,
      cost,
    };
  });
}

/** A small-ring system on the path: its drawing and the mirror image, entered and left at free directions. */
function bodyShapes(path: number[], body: Placed, context: Context): Shape[] {
  const { adjacency, bondLength, branchSize } = context;
  const ids = [...body.keys()];
  const first = path[0];
  const last = path[path.length - 1];
  const onPath = new Set(path);
  const free = (id: number) => {
    const near = adjacency.get(id) ?? [];
    const inBody = near.filter((n) => body.has(n));
    return freeDirections(id, body, near.length - inBody.length, inBody, context.system.small);
  };

  const shapes: Shape[] = [];
  const ways = free(first).flatMap((enter) => free(last).map((leave) => [enter, leave]));
  for (const [enter, leave] of ways) {
    if (first === last && angularDistance(enter, leave) < 0.1) continue;
    for (const mirror of [1, -1]) {
      const origin = body.get(first)!;
      const turnBy = Math.PI - mirror * enter;
      const place = (p: { x: number; y: number }): [number, number] => {
        const dx = p.x - origin.x;
        const dy = mirror * (p.y - origin.y);
        return [dx * Math.cos(turnBy) - dy * Math.sin(turnBy), dx * Math.sin(turnBy) + dy * Math.cos(turnBy)];
      };
      const points = ids.map((id) => place(body.get(id)!));
      const stubs: Array<[number, number]> = [];
      const stubCost: number[] = [];
      for (const id of ids) {
        const p = body.get(id)!;
        for (const a of free(id)) {
          if ((id === first && a === enter) || (id === last && a === leave)) continue;
          stubs.push(place({ x: p.x + bondLength * Math.cos(a), y: p.y + bondLength * Math.sin(a) }));
          stubCost.push(INWARD_COST[branchSize.get(id) ?? 1]);
        }
      }
      const [endX, endY] = place(body.get(last)!);
      const turn = normalise(mirror * leave + turnBy);

      // The ring's inside is on the left of the path: count what the body puts there.
      const leaveX = endX + bondLength * Math.cos(turn);
      const leaveY = endY + bondLength * Math.sin(turn);
      const route = [[-bondLength, 0], ...path.map((id) => place(body.get(id)!)), [leaveX, leaveY]];
      const inside = ids.filter((id, i) => !onPath.has(id) && leftOf(points[i], route)).length;
      const stubsInside = stubs.reduce((sum, p, i) => sum + (leftOf(p, route) ? stubCost[i] : 0), 0);
      shapes.push({
        ids,
        x: points.map((p) => p[0]),
        y: points.map((p) => p[1]),
        stubX: stubs.map((p) => p[0]),
        stubY: stubs.map((p) => p[1]),
        turn,
        endX,
        endY,
        cost: Math.min(BODY_INSIDE_COST, inside * 1.5) + stubsInside,
      });
    }
  }
  return shapes;
}

/** Whether p is left of the nearest part of the route. */
function leftOf(p: number[], route: number[][]): boolean {
  let nearest = Infinity;
  let side = 0;
  for (let i = 0; i + 1 < route.length; i++) {
    const [ax, ay] = route[i];
    const [bx, by] = route[i + 1];
    const lengthSquared = Math.max((bx - ax) ** 2 + (by - ay) ** 2, 1e-9);
    const t = Math.min(1, Math.max(0, ((p[0] - ax) * (bx - ax) + (p[1] - ay) * (by - ay)) / lengthSquared));
    const d = Math.hypot(p[0] - ax - t * (bx - ax), p[1] - ay - t * (by - ay));
    const cross = (bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax);
    if (d < nearest - 1e-6) {
      nearest = d;
      side = cross;
    } else if (d < nearest + 1e-6) {
      side += cross; // nearest to a corner: both bonds decide
    }
  }
  return side > 0;
}

/**
 * Directions for `count` more bonds on a drawn atom, spread evenly over the widest free sector.
 * The inside of a small ring counts as free only if there is nothing else.
 */
function freeDirections(
  id: number,
  placed: Placed,
  count: number,
  neighbours: number[],
  smallRings: number[][]
): number[] {
  if (count === 0) return [];
  const p = placed.get(id)!;
  const taken = neighbours
    .map((n) => ({ n, angle: Math.atan2(placed.get(n)!.y - p.y, placed.get(n)!.x - p.x) }))
    .sort((a, b) => a.angle - b.angle);
  const ringsHere = smallRings.filter((ring) => ring.includes(id));
  const sectors = taken.map((a, i) => {
    const b = taken[(i + 1) % taken.length];
    const inRing = taken.length > 2 && ringsHere.some((ring) => ring.includes(a.n) && ring.includes(b.n));
    return { from: a.angle, width: b.angle - a.angle + (i + 1 < taken.length ? 0 : TWO_PI), inRing };
  });
  const rank = (s: (typeof sectors)[0]) => (s.inRing ? s.width - TWO_PI : s.width);
  const widest = sectors.reduce((best, s) => (rank(s) > rank(best) + 1e-9 ? s : best));
  return Array.from({ length: count }, (_, k) => widest.from + (widest.width * (k + 1)) / (count + 1));
}

function normalise(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function angularDistance(a: number, b: number): number {
  return Math.abs(normalise(a - b));
}

// ---------- path search ----------

/** A partly built path. Points are x, y pairs; `stubs` are the places kept for side groups. */
interface Path {
  points: number[];
  stubs: number[];
  /** Path atoms so far: x, y pairs, for the cis/trans test. */
  route: number[];
  x: number;
  y: number;
  heading: number;
  cost: number;
  chosen: Shape[];
  /** Which shape was taken for each piece, and for the small-ring systems alone. */
  turns: string;
  bodies: string;
  startHeading: number;
}

/**
 * Draw the pieces as a closed ring (`ends` null) or as a path between two drawn atoms.
 * Returns positions for the new atoms and those drawn before, which may move a little; null if no path was found.
 */
function findPath(pieces: Piece[], ends: [number, number] | null, placed: Placed, context: Context): RingDrawing | null {
  const count = pieces.reduce((n, piece) => n + piece.path.length, 0);
  const sets = [pieces];
  const round = ends ? null : roundPieces(pieces, context);
  if (round) sets.push(round);

  let best: RingDrawing | null = null;
  let bestScore = Infinity;
  const consider = (path: Path, spread: number): void => {
    const all: Placed = new Map(placed);
    const turns = new Map<number, number>();
    const centre = middle(path.route);
    let k = 0;
    for (const shape of path.chosen) {
      const points = path.points.slice(k, k + 2 * shape.ids.length);
      const [x, y] = middle(points);
      const [dx, dy] = [spread * (x - centre[0]), spread * (y - centre[1])];
      shape.ids.forEach((id, i) => all.set(id, new Point2D(points[2 * i] + dx, points[2 * i + 1] + dy)));
      if (shape.ids.length === 1) turns.set(shape.ids[0], Math.abs(shape.turn));
      k += points.length;
    }
    const sides = refine(all, context, turns, spread > 0);
    const score = unreadability(all, sides, context);
    if (score < bestScore) {
      bestScore = score;
      best = { atoms: all, sides };
    }
  };

  // Different guides often lead to the same turns: close each set of turns once.
  const seen = new Set<string>();
  const finalists = sets
    .flatMap((set, i) =>
      guides(count, ends, placed, context.bondLength).flatMap((guide) =>
        searchPaths(set, ends, guide, placed, context).map((path) => ({ ...path, turns: `${i}:${path.turns}` }))
      )
    )
    .sort((p, q) => p.cost - q.cost)
    .filter((path) => !seen.has(path.turns) && seen.add(path.turns))
    .slice(0, Math.min(2 * FINALISTS, Math.ceil(FINALIST_ATOMS / (placed.size + count))));
  finalists.forEach((path) => consider(path, 0));
  // Nothing good yet, usually because bonds cross: pull the pieces apart and let them close up from outside.
  if (bestScore > CROSSING_COST) {
    for (const path of finalists.slice(0, FINALISTS)) for (const spread of [0.5, 1, 2]) consider(path, spread);
  }
  return best;
}

/** Mean of points given as x, y pairs. */
function middle(points: number[]): [number, number] {
  let [x, y] = [0, 0];
  for (let i = 0; i < points.length; i += 2) {
    x += points[i];
    y += points[i + 1];
  }
  return [(2 * x) / points.length, (2 * y) / points.length];
}

/** The pieces with every single atom turning the same way, by equal angles; null if that cannot close. */
function roundPieces(pieces: Piece[], context: Context): Piece[] | null {
  const bends = pieces.filter((p) => p.path.length === 1 && p.shapes.length === 2 && p.shapes[0].ids.length === 1);
  const fixed = pieces.reduce(
    (sum, p) => (bends.includes(p) ? sum : sum + p.shapes.reduce((a, b) => (b.cost < a.cost ? b : a)).turn),
    0
  );
  const turn = (TWO_PI - fixed) / bends.length;
  if (bends.length > MAX_ROUND_ATOMS || !(turn > 0.2 && turn < 1.6)) return null;
  return pieces.map((p) =>
    bends.includes(p) ? { path: p.path, shapes: atomShapes(p.path[0], context, turn).slice(0, 1) } : p
  );
}

/** Round curves for the path to follow: for each path atom (from 1) its place on the curve. */
function guides(
  count: number,
  ends: [number, number] | null,
  placed: Placed,
  bondLength: number
): Array<(k: number) => [number, number]> {
  const result: Array<(k: number) => [number, number]> = [];
  if (!ends) {
    for (const scale of GUIDE_SCALES) {
      const radius = (count * bondLength * scale) / TWO_PI;
      result.push((k) => {
        const angle = (TWO_PI * (k - 1)) / count;
        return [radius * Math.sin(angle), radius * (1 - Math.cos(angle))];
      });
    }
    return result;
  }

  const [a, b] = ends.map((id) => placed.get(id)!);
  const points = [...placed.values()];
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  const chord = a.distanceTo(b);
  // A path from an atom back to itself bulges away from the drawing; otherwise it can take either side.
  let alongX = -(a.y - cy);
  let alongY = a.x - cx;
  if (chord > 1e-6) [alongX, alongY] = [b.x - a.x, b.y - a.y];
  const length = Math.max(Math.hypot(alongX, alongY), 1e-9);
  [alongX, alongY] = [alongX / length, alongY / length];

  for (const scale of GUIDE_SCALES) {
    const arc = (count + 1) * bondLength * scale;
    // Angle of the arc of this length over the chord: sin(half) / half = chord / arc.
    let [low, high] = [1e-3, Math.PI];
    for (let i = 0; i < 40; i++) {
      const half = (low + high) / 2;
      if (Math.sin(half) / half > chord / arc) low = half;
      else high = half;
    }
    const radius = arc / (2 * low);
    for (const side of chord > 1e-6 ? [1, -1] : [-1]) {
      result.push((k) => {
        const angle = -low + (2 * low * k) / (count + 1);
        const along = radius * (Math.sin(angle) + Math.sin(low));
        const across = side * radius * (Math.cos(angle) - Math.cos(low));
        return [a.x + along * alongX - across * alongY, a.y + along * alongY + across * alongX];
      });
    }
  }
  return result;
}

function searchPaths(
  pieces: Piece[],
  ends: [number, number] | null,
  guide: (k: number) => [number, number],
  placed: Placed,
  context: Context
): Path[] {
  const { bondLength: L, adjacency } = context;
  const drawn = [...placed.values()].flatMap((p) => [p.x, p.y]);
  const directions = Array.from({ length: 24 }, (_, k) => (k * Math.PI) / 12);

  let beam: Path[];
  if (ends) {
    const [start] = ends.map((id) => placed.get(id)!);
    beam = directions.map((heading) => ({
      points: [], stubs: [], route: [start.x, start.y], chosen: [], turns: '', bodies: '', startHeading: heading, heading,
      x: start.x + L * Math.cos(heading),
      y: start.y + L * Math.sin(heading),
      cost: crowding(ends[0], heading, placed, adjacency),
    }));
  } else {
    beam = directions
      .filter((a) => angularDistance(a, 0) < 1.1)
      .map((heading) => ({
        points: [], stubs: [], route: [], x: 0, y: 0, heading, cost: 0, chosen: [], turns: '', bodies: '', startHeading: heading,
      }));
  }

  let k = 0;
  let before = ends ? [ends[0]] : [];
  for (const piece of pieces) {
    const next: Path[] = [];
    const [guideX, guideY] = guide(k + 1);
    const [guideEndX, guideEndY] = guide(k + piece.path.length);
    const ids = [...before, ...piece.path];
    for (const path of beam) {
      const c = Math.cos(path.heading);
      const s = Math.sin(path.heading);
      const previous = path.route.slice(-2);
      for (const [choice, shape] of piece.shapes.entries()) {
        const turnTo = (xs: number[], ys: number[]) => {
          const out: number[] = [];
          for (let i = 0; i < xs.length; i++) out.push(path.x + xs[i] * c - ys[i] * s, path.y + xs[i] * s + ys[i] * c);
          return out;
        };
        const points = turnTo(shape.x, shape.y);
        const stubs = turnTo(shape.stubX, shape.stubY);
        const onRoute = piece.path.map((id) => shape.ids.indexOf(id));
        const route = [...path.route, ...onRoute.flatMap((i) => [points[2 * i], points[2 * i + 1]])];
        if (!keepsCisTrans(ids, route, context, before.length - 3)) continue;

        const endX = route[route.length - 2];
        const endY = route[route.length - 1];
        const offGuide = Math.hypot(path.x - guideX, path.y - guideY) ** 2 + Math.hypot(endX - guideEndX, endY - guideEndY) ** 2;
        const cost =
          path.cost +
          shape.cost +
          (0.12 * offGuide * piece.path.length) / (L * L) +
          clashes(points, path.points, 1.4 * L, 12, previous) +
          clashes(points, drawn, 1.4 * L, 12, previous) +
          clashes(points, path.stubs, 0.95 * L, 4.5) +
          clashes(stubs, path.points, 0.95 * L, 4.5) +
          clashes(stubs, drawn, 0.95 * L, 4.5) +
          clashes(stubs, path.stubs, 1.1 * L, 6);
        const heading = path.heading + shape.turn;
        next.push({
          points: [...path.points, ...points],
          stubs: [...path.stubs, ...stubs],
          route,
          x: endX + L * Math.cos(heading),
          y: endY + L * Math.sin(heading),
          heading,
          cost,
          chosen: [...path.chosen, shape],
          turns: `${path.turns},${choice}`,
          bodies: piece.path.length > 1 ? `${path.bodies},${choice}` : path.bodies,
          startHeading: path.startHeading,
        });
      }
    }
    // Two paths that arrive at the same place in the same direction continue alike: keep the cheaper one.
    // Which way a small-ring system is turned pays off late, so no choice may take the whole beam.
    next.sort((p, q) => p.cost - q.cost);
    const seen = new Set<string>();
    const perChoice = quota(BEAM_WIDTH / 2);
    beam = [];
    for (const path of next) {
      const key = [path.x / L, path.y / L, 3 * normalise(path.heading), 3 * normalise(path.startHeading)]
        .map((v) => Math.round(v * 4))
        .join();
      if (seen.has(key) || (path.bodies !== '' && !perChoice(path.bodies))) continue;
      seen.add(key);
      beam.push(path);
      if (beam.length >= BEAM_WIDTH) break;
    }
    k += piece.path.length;
    before = ids;
  }

  // The bond after the last piece must arrive at the end atom.
  const target = ends ? placed.get(ends[1])! : new Point2D(0, 0);
  for (const path of beam) {
    path.cost += (3 * ((path.x - target.x) ** 2 + (path.y - target.y) ** 2)) / (L * L);
    path.cost += ends
      ? crowding(ends[1], path.heading + Math.PI, placed, adjacency)
      : 2 * angularDistance(path.heading, path.startHeading) ** 2;
  }
  const perChoice = quota(FINALISTS / 2);
  return beam
    .sort((p, q) => p.cost - q.cost)
    .filter((path) => path.bodies === '' || perChoice(path.bodies))
    .slice(0, FINALISTS);
}

/** A test that lets each key through `limit` times. */
function quota(limit: number): (key: string) => boolean {
  const used = new Map<string, number>();
  return (key) => {
    const count = (used.get(key) ?? 0) + 1;
    used.set(key, count);
    return count <= limit;
  };
}

/** Cost of a new bond that leaves a drawn atom less than 120 degrees from its other bonds. */
function crowding(id: number, heading: number, placed: Placed, adjacency: Adjacency): number {
  const p = placed.get(id)!;
  let cost = 0;
  for (const n of adjacency.get(id) ?? []) {
    const q = placed.get(n);
    if (!q) continue;
    const gap = angularDistance(heading, Math.atan2(q.y - p.y, q.x - p.x));
    cost += 4 * Math.max(0, 1.95 - gap) ** 2;
  }
  return cost;
}

/** Sum over pairs closer than `limit`, up to `weight` for each. `bonded` is a point the new ones are bonded to. */
function clashes(a: number[], b: number[], limit: number, weight: number, bonded?: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 2) {
    for (let j = 0; j < b.length; j += 2) {
      const dx = a[i] - b[j];
      const dy = a[i + 1] - b[j + 1];
      if (dx > limit || dx < -limit || dy > limit || dy < -limit) continue;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= limit) continue;
      if (bonded && b[j] === bonded[0] && b[j + 1] === bonded[1]) continue;
      sum += weight * (1 - d / limit);
    }
  }
  return sum;
}

/** Whether the double bonds along the route, from position `from` on, have their required cis/trans. */
function keepsCisTrans(ids: number[], route: number[], context: Context, from = 0): boolean {
  if (context.cisTrans.size === 0) return true;
  for (let i = Math.max(0, from); i + 3 < ids.length; i++) {
    const [x, a, b, y] = [ids[i], ids[i + 1], ids[i + 2], ids[i + 3]];
    const known = context.cisTrans.get(bondKey(a, b));
    if (!known) continue;
    const [onA, onB] = known.a === a ? [known.onA, known.onB] : [known.onB, known.onA];
    // With two substituents on an end, the one not named is on the other side.
    const cis = known.cis === ((x === onA) === (y === onB));
    const at = (j: number) => [route[2 * j], route[2 * j + 1]];
    const [px, pa, pb, py] = [at(i), at(i + 1), at(i + 2), at(i + 3)];
    const side = (p: number[]) => (pb[0] - pa[0]) * (p[1] - pa[1]) - (pb[1] - pa[1]) * (p[0] - pa[0]);
    // Nearly straight does not count: it must be plain to see which side each substituent is on.
    const clear = 0.4 * context.bondLength ** 2;
    if (Math.min(Math.abs(side(px)), Math.abs(side(py))) < clear || side(px) * side(py) > 0 !== cis) return false;
  }
  return true;
}

// ---------- closing and judging ----------

/**
 * Move atoms until bonds, bond angles and the shapes of small rings fit, and nothing else is too close.
 * The first atoms of side groups move along, and are returned. `turns` holds how far a path turns at an
 * atom, 60 degrees if absent. `roomy` puts distance between atoms before bond angles, for rings that
 * would otherwise overlap.
 */
function refine(placed: Placed, context: Context, turns: Map<number, number>, roomy: boolean): Placed {
  const { adjacency, bondLength: L, bodies, bodyOf, linearAtoms } = context;
  const sides = sideAtoms(placed, context);
  const all: Placed = new Map([...placed, ...sides]);
  const ids = [...all.keys()];
  const index = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const x = Float64Array.from(ids, (id) => all.get(id)!.x);
  const y = Float64Array.from(ids, (id) => all.get(id)!.y);

  const pairs: Array<[number, number, number, number]> = []; // i, j, distance, stiffness
  const known = new Uint8Array(n * n);
  const [bend, repel] = roomy ? [0.1, 0.5] : [0.35, 0.2];
  const want = (a: number, b: number, distance: number, stiffness: number) => {
    const i = index.get(a);
    const j = index.get(b);
    if (i === undefined || j === undefined || i === j || known[i * n + j]) return;
    known[i * n + j] = known[j * n + i] = 1;
    pairs.push([i, j, distance, stiffness]);
  };
  const onDouble = new Set([...context.cisTrans.values()].flatMap((c) => [c.a, c.b]));
  for (const body of bodies) {
    const members = [...body.keys()];
    members.forEach((a, i) => members.slice(i + 1).forEach((b) => want(a, b, body.get(a)!.distanceTo(body.get(b)!), 1)));
  }
  for (const id of placed.keys()) for (const next of adjacency.get(id) ?? []) want(id, next, L, 1);
  for (const id of placed.keys()) {
    const p = all.get(id)!;
    const body = bodyOf.get(id);
    const around = (adjacency.get(id) ?? [])
      .filter((v) => all.has(v))
      .map((v) => ({ v, angle: Math.atan2(all.get(v)!.y - p.y, all.get(v)!.x - p.x) }))
      .sort((a, b) => a.angle - b.angle);
    if (around.length < 2) continue;
    // The angle inside a small ring is given, the one inside the large ring follows from the turn.
    // The other bonds share the rest evenly.
    const inPath = around.filter(({ v }) => placed.has(v)).length;
    const gaps = around.map(({ v }, i) => {
      const next = around[(i + 1) % around.length].v;
      if (body) return body.has(v) && body.has(next) ? angleAt(id, v, next, body) : null;
      if (inPath !== 2 || !placed.has(v) || !placed.has(next)) return null;
      return linearAtoms.has(id) ? Math.PI : Math.PI - (turns.get(id) ?? TURN);
    });
    const open = gaps.filter((gap) => gap === null).length;
    const even = open > 0 ? (TWO_PI - gaps.reduce((sum: number, gap) => sum + (gap ?? 0), 0)) / open : 0;
    around.forEach(({ v }, i) => {
      const next = around[(i + 1) % around.length].v;
      const stiffness = onDouble.has(id) ? 0.35 : placed.has(v) && placed.has(next) ? bend : 0.2;
      want(v, next, 2 * L * Math.sin((gaps[i] ?? even) / 2), stiffness);
    });
  }

  // The outer substituents of a double bond are 2 bond lengths apart when cis, and the root of 7 when trans.
  for (const c of context.cisTrans.values()) want(c.onA, c.onB, (c.cis ? 2 : Math.sqrt(7)) * L, 0.35);

  // Side groups may stand a little closer than ring atoms.
  const ringCount = placed.size;
  const push = (i: number, j: number, distance: number, stiffness: number) => {
    const dx = x[j] - x[i];
    const dy = y[j] - y[i];
    const d = Math.max(Math.sqrt(dx * dx + dy * dy), 1e-6);
    const move = (stiffness * (d - distance)) / d / 2;
    x[i] += move * dx;
    y[i] += move * dy;
    x[j] -= move * dx;
    y[j] -= move * dy;
  };
  let near: Array<[number, number]> = [];
  for (let step = 0; step < REFINE_STEPS; step++) {
    if (step % 10 === 0) {
      // Atoms move little in ten steps: list the pairs that may touch once for all of them.
      near = [];
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          if (!known[i * n + j] && Math.abs(x[i] - x[j]) < 2 * L && Math.abs(y[i] - y[j]) < 2 * L) near.push([i, j]);
        }
      }
    }
    if (step < REFINE_STEPS - 30) {
      for (const [i, j] of near) {
        const apart = (j < ringCount ? 1.45 : 1.3) * L; // side groups come last in the list, so j tells
        const dx = x[j] - x[i];
        const dy = y[j] - y[i];
        if (dx * dx + dy * dy < apart * apart) push(i, j, apart, repel);
      }
    }
    for (const [i, j, distance, stiffness] of pairs) push(i, j, distance, stiffness);
  }
  ids.forEach((id, i) => (sides.has(id) ? sides : placed).set(id, new Point2D(x[i], y[i])));
  return sides;
}

/** First atoms of the side groups (and of rings not drawn yet), straight out from the atoms they hang on. */
function sideAtoms(placed: Placed, context: Context): Placed {
  const sides: Placed = new Map();
  for (const [id, p] of placed) {
    const near = context.adjacency.get(id) ?? [];
    const drawn = near.filter((n) => placed.has(n));
    const rest = near.filter((n) => !placed.has(n));
    freeDirections(id, placed, rest.length, drawn, context.system.small).forEach((a, k) => {
      if (sides.has(rest[k])) return;
      sides.set(rest[k], new Point2D(p.x + context.bondLength * Math.cos(a), p.y + context.bondLength * Math.sin(a)));
    });
  }
  return sides;
}

/** Angle a-centre-b. */
function angleAt(centre: number, a: number, b: number, placed: Placed): number {
  const [c, p, q] = [centre, a, b].map((id) => placed.get(id)!);
  return angularDistance(Math.atan2(p.y - c.y, p.x - c.x), Math.atan2(q.y - c.y, q.x - c.x));
}

/** How hard the rings drawn so far are to read: uneven bonds, sharp or flat angles, crossings, crowding. */
function unreadability(placed: Placed, sides: Placed, context: Context): number {
  const { adjacency, bondLength: L, bodyOf, linearAtoms, system, branchSize } = context;
  let score = 0;
  const bonds: Array<[number, number]> = [];
  for (const id of placed.keys()) {
    for (const next of adjacency.get(id) ?? []) if (next > id && placed.has(next)) bonds.push([id, next]);
  }
  for (const [a, b] of bonds) score += 40 * (placed.get(a)!.distanceTo(placed.get(b)!) / L - 1) ** 2;
  for (let i = 0; i < bonds.length; i++) {
    for (let j = i + 1; j < bonds.length; j++) {
      const [a, b] = bonds[i];
      const [c, d] = bonds[j];
      if (a === c || a === d || b === c || b === d) continue;
      if (crosses(placed.get(a)!, placed.get(b)!, placed.get(c)!, placed.get(d)!)) score += CROSSING_COST;
    }
  }

  const rated = new Set<string>();
  for (const ring of system.large) {
    ring.forEach((id, i) => {
      const [a, b] = [ring[(i - 1 + ring.length) % ring.length], ring[(i + 1) % ring.length]];
      if (![a, id, b].every((v) => placed.has(v)) || rated.has(`${id}:${bondKey(a, b)}`)) return;
      rated.add(`${id}:${bondKey(a, b)}`);
      if (bodyOf.has(id) && bodyOf.get(id) === bodyOf.get(a) && bodyOf.get(id) === bodyOf.get(b)) return;
      const angle = angleAt(id, a, b, placed);
      const ideal = linearAtoms.has(id) ? Math.PI : (2 * Math.PI) / 3;
      // A wider angle still reads well; a sharper one looks pinched.
      const off = (angle - ideal) / (Math.PI / 6);
      score += (off < 0 ? 2.5 : 0.22) * off * off;
    });
  }

  const atoms = [...placed.keys()];
  for (let i = 0; i < atoms.length; i++) {
    for (let j = i + 1; j < atoms.length; j++) {
      const d = placed.get(atoms[i])!.distanceTo(placed.get(atoms[j])!);
      if (d >= 1.4 * L || adjacency.get(atoms[i])!.includes(atoms[j])) continue;
      if (bodyOf.has(atoms[i]) && bodyOf.get(atoms[i]) === bodyOf.get(atoms[j])) continue;
      score += 10 * (1.4 - d / L);
    }
  }

  // Is there room for the side groups, and outside the rings?
  const outlines = system.large
    .filter((ring) => ring.every((id) => placed.has(id)))
    .map((ring) => ring.map((id) => placed.get(id)!));
  // Of two rings that fit equally well, the one closer to a circle is easier to take in.
  for (const outline of outlines) {
    let [area, around] = [0, 0];
    outline.forEach((p, i) => {
      const q = outline[(i + 1) % outline.length];
      area += (p.x * q.y - q.x * p.y) / 2;
      around += p.distanceTo(q);
    });
    score += 10 * (1 - (4 * Math.PI * Math.abs(area)) / around ** 2);
  }
  const insideRings = (p: Point2D) => outlines.some((outline) => insidePolygon(p.x, p.y, outline));
  const stubs = [...sides].map(([side, p]) => ({ p, on: adjacency.get(side)!.filter((n) => placed.has(n)) }));
  stubs.forEach(({ p, on }, i) => {
    if (insideRings(p)) score += INWARD_COST[branchSize.get(on[0]) || 1];
    for (const other of atoms) {
      if (!on.includes(other)) score += 12 * Math.max(0, 1.2 - p.distanceTo(placed.get(other)!) / L);
    }
    for (const { p: q } of stubs.slice(i + 1)) score += 8 * Math.max(0, 1.2 - p.distanceTo(q) / L);
  });

  for (const body of context.bodies) {
    const inside = [...body.keys()].filter((id) => placed.has(id) && insideRings(placed.get(id)!)).length;
    score += Math.min(BODY_INSIDE_COST, 1.5 * inside);
  }

  for (const ring of system.large) {
    if (!ring.every((id) => placed.has(id))) continue;
    const loop = [...ring, ...ring.slice(0, 3)];
    if (!keepsCisTrans(loop, loop.flatMap((id) => [placed.get(id)!.x, placed.get(id)!.y]), context)) score += 1000;
  }
  return score;
}

/** Whether (x, y) lies inside the polygon (even-odd rule). */
export function insidePolygon(x: number, y: number, polygon: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Whether segments a-b and c-d cross. */
export function crosses(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x)) return false;
  if (Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) return false;
  const side = (p: Point2D, q: Point2D, r: Point2D) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}
