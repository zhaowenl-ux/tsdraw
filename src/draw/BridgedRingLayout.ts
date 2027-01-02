import { Point2D } from './Point2D';
import { crosses, insidePolygon } from './LargeRingLayout';

/**
 * Layout of small-ring systems that regular polygons cannot draw: bridged rings and cages (norbornane,
 * tropane, morphine, adamantane, cubane), where two rings share more than one bond.
 *
 * Several drawings are made and the most readable one is kept:
 *
 * 1. Bridge taken out. Without one or more bridges the system is made of rings that share single bonds,
 *    and those are drawn as polygons. The bridges are then put back between their ends.
 * 2. One ring outside. The atoms of one ring go on a circle and every other atom to the average position
 *    of its neighbours. For a cage this gives a drawing without crossed bonds.
 * 3. By distance. Every two atoms are put as far apart as the number of bonds between them suggests, from a few
 *    scattered starts. This finds the pinwheel of triptycene.
 *
 * Each drawing is evened out by moving atoms until bonds and rings are as regular as they can be.
 *
 * Fused systems whose last ring has to close a gap (ovalene) come here too. Their polygons do fit, once each
 * ring is drawn as soon as most of its atoms are there, and are then used as they are.
 */

type Placed = Map<number, Point2D>;
type Adjacency = Map<number, number[]>;
type Bond = [number, number];

/** Drawn ring atoms, and where the first atoms of their side groups go. */
export interface BridgedDrawing {
  atoms: Placed;
  sides: Placed;
}

const TWO_PI = 2 * Math.PI;
/** Ways to take bridges out that are tried, the most bridges taken out at once, and the drawings kept in all. */
const MAX_OPENINGS = 160;
const MAX_BRIDGES_OUT = 4;
const MAX_DRAWINGS = 800;
/** Rings tried as the outer one. */
const MAX_OUTER_RINGS = 24;
/** Drawings that are evened out and compared. */
const FINALISTS = 20;
/** Drawings made by distance. */
const SCATTERED_STARTS = 8;
const REFINE_STEPS = 160;
/** Drawings that are polished atom by atom, which is slow. */
const POLISHED = 8;
/** A corner of a five- or six-membered ring that is further off than this (radians) looks bent. */
const BENT = 0.42;
const BENT_COST = 8;
/** Ring systems with more atoms get only the quicker steps. */
const MAX_THOROUGH_ATOMS = 45;
/** Polishing breaks the symmetry of a drawing, so it has to pay off by this factor. */
const POLISH_GAIN = 1.1;
/** Cost of two bonds crossing, when drawings are compared. */
const CROSSING_COST = 12;
/** Cost of a ring inside another ring. */
const RING_INSIDE_COST = 8;
/** Cost of a side group inside a ring, by its number of atoms (6 or more count as 6). */
const INWARD_COST = [0, 5, 7, 9, 12, 15, 20];
/** How firmly the corners of a ring hold: one that shares single bonds only, and a bridged one. */
const FIRM_RING = 25;
const BRIDGED_RING = 1.5;

const bondKey = (a: number, b: number): string => (a < b ? `${a}-${b}` : `${b}-${a}`);

/** Whether two of the rings share more than one bond, so that they cannot both be regular polygons. */
export function hasBridge(rings: number[][]): boolean {
  return bridgedRings(rings).size > 0;
}

/** Whether polygons fit together: bonds of one length, and nothing crossed or on top of each other. */
function isEven(drawing: Placed, bonds: Bond[], L: number): boolean {
  const at = (id: number) => drawing.get(id)!;
  const points = [...drawing.values()];
  return (
    bonds.every(([a, b]) => Math.abs(at(a).distanceTo(at(b)) / L - 1) < 0.1) &&
    points.every((p, i) => points.slice(i + 1).every((q) => p.distanceTo(q) > 0.6 * L)) &&
    bonds.every(([a, b], i) =>
      bonds.slice(i + 1).every(([c, d]) => a === c || a === d || b === c || b === d || !crosses(at(a), at(b), at(c), at(d)))
    )
  );
}

/** Rings that share more than one bond, or two atoms that are not neighbours. */
function bridgedRings(rings: number[][]): Set<number[]> {
  const result = new Set<number[]>();
  rings.forEach((p, i) =>
    rings.slice(i + 1).forEach((q) => {
      const shared = p.filter((id) => q.includes(id));
      if (shared.length < 2 || (shared.length === 2 && isRingBond(p, shared[0], shared[1]) && isRingBond(q, shared[0], shared[1]))) return;
      result.add(p);
      result.add(q);
    })
  );
  return result;
}

function isRingBond(ring: number[], a: number, b: number): boolean {
  const n = ring.length;
  const step = Math.abs(ring.indexOf(a) - ring.indexOf(b));
  return step === 1 || step === n - 1;
}

/** What the drawings are built from and judged by. */
interface Context {
  bondLength: number;
  atoms: number[];
  bonds: Bond[];
  /** Neighbours within the ring system. */
  inside: Adjacency;
  rings: number[][];
  bridged: Set<number[]>;
  /** For each atom with side groups: their first atoms, and how many atoms hang there (at most 6). */
  groups: Map<number, { first: number[]; size: number }>;
  findRings: (graph: Adjacency) => number[][];
  graph: Numbered;
}

/**
 * The most readable drawing of these joined ring atoms, around an arbitrary origin. `plain` is the drawing made
 * of polygons alone, which is kept if nothing reads better. `findRings` lists the smallest rings of a graph.
 */
export function layoutBridgedRings(
  atoms: number[],
  adjacency: Adjacency,
  bondLength: number,
  plain: Placed,
  findRings: (graph: Adjacency) => number[][]
): BridgedDrawing {
  const own = new Set(atoms);
  const inside = new Map(atoms.map((id) => [id, (adjacency.get(id) ?? []).filter((n) => own.has(n))]));
  const bonds = bondsOf(inside);
  const rings = findRings(inside);
  // Rings that share single bonds may still not close as polygons: the faces of a cube, for one.
  const polygons = drawPolygons(rings, inside, bondLength);
  const fits = polygons !== null && isEven(polygons, bonds, bondLength);
  const bridged = bridgedRings(rings);
  const unnumbered = {
    bondLength,
    atoms,
    bonds,
    inside,
    rings,
    bridged: fits || bridged.size > 0 ? bridged : new Set(rings),
    groups: sideGroups(atoms, own, adjacency),
    findRings,
  };
  const context: Context = { ...unnumbered, graph: numbered(unnumbered) };

  if (fits) return { atoms: polygons, sides: unreadability(polygons, context).sides };

  const drawings = [plain, ...withoutBridges(context), ...aroundRings(context), ...byDistance(context)];
  const rated = drawings
    .map((drawing) => ({ drawing, cost: unreadability(drawing, context).cost }))
    .sort((p, q) => p.cost - q.cost)
    .filter(isNew())
    .slice(0, FINALISTS);

  let best = { atoms: plain, ...unreadability(plain, context) };
  const finalists = rated
    .flatMap(({ drawing, cost }) => {
      const even = refine(drawing, context);
      return [{ drawing, cost }, { drawing: even, cost: unreadability(even, context).cost }];
    })
    .sort((p, q) => p.cost - q.cost)
    .filter(isNew())
    .slice(0, POLISHED);
  for (const { drawing } of finalists) {
    const unpolished = unreadability(drawing, context);
    if (unpolished.cost < best.cost - 1e-6) best = { atoms: drawing, ...unpolished };
  }
  best.cost /= POLISH_GAIN;
  for (const { drawing } of atoms.length <= MAX_THOROUGH_ATOMS ? finalists : []) {
    const polished = polish(drawing, context);
    const { cost, sides } = unreadability(polished, context);
    if (cost < best.cost - 1e-6) best = { atoms: polished, cost, sides };
  }
  return { atoms: best.atoms, sides: best.sides };
}

/** Lets the first of several drawings with one cost through: the others are mirror images or turned around. */
function isNew(): (rated: { cost: number }) => boolean {
  const seen = new Set<number>();
  return ({ cost }) => {
    const key = Math.round(cost * 100);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
}

function bondsOf(graph: Adjacency): Bond[] {
  return [...graph].flatMap(([a, near]) => near.filter((b) => b > a).map((b): Bond => [a, b]));
}

function sideGroups(atoms: number[], own: Set<number>, adjacency: Adjacency): Context['groups'] {
  const groups: Context['groups'] = new Map();
  for (const id of atoms) {
    const first = (adjacency.get(id) ?? []).filter((n) => !own.has(n));
    if (first.length === 0) continue;
    const seen = new Set(first);
    const queue = [...first];
    for (let i = 0; i < queue.length && seen.size < 6; i++) {
      for (const next of adjacency.get(queue[i]) ?? []) {
        if (own.has(next) || seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    groups.set(id, { first, size: Math.min(6, seen.size) });
  }
  return groups;
}

// ---------- 1. bridges taken out ----------

/** What joins two atoms `from` and `to`: a bond (no atoms), a chain of atoms in order, or a chain with rings on it. */
interface Bridge {
  from: number;
  to: number;
  atoms: number[];
  /** Whether the atoms are more than a chain. */
  rings?: boolean;
}

/** The stretches between branching atoms of a graph. */
function stretches(graph: Adjacency): Bridge[] {
  const result: Bridge[] = [];
  for (const [from, near] of graph) {
    if (near.length < 3) continue;
    for (const next of near) {
      const atoms: number[] = [];
      let [previous, at] = [from, next];
      while (graph.get(at)!.length === 2 && at !== from) {
        atoms.push(at);
        [previous, at] = [at, graph.get(at)!.find((n) => n !== previous)!];
      }
      // Each stretch is met from both ends, and one that comes back to its start is not a bridge.
      if (at > from) result.push({ from, to: at, atoms });
    }
  }
  return result;
}

/** Bridges with rings on them, such as each benzene ring of triptycene: parts held by two atoms only. */
function ringBridges(graph: Adjacency): Bridge[] {
  const result: Bridge[] = [];
  const ends = [...graph.keys()].filter((id) => graph.get(id)!.length > 2);
  ends.forEach((from, i) => {
    for (const to of ends.slice(i + 1)) {
      const parts: number[][] = [];
      const seen = new Set([from, to]);
      for (const start of graph.keys()) {
        if (seen.has(start)) continue;
        seen.add(start);
        const part = [start];
        for (let k = 0; k < part.length; k++) {
          for (const next of graph.get(part[k])!) {
            if (seen.has(next)) continue;
            seen.add(next);
            part.push(next);
          }
        }
        parts.push(part);
      }
      if (parts.length < 3) continue;
      for (const atoms of parts) {
        if (![from, to].every((end) => atoms.some((id) => graph.get(id)!.includes(end)))) continue;
        if (atoms.length <= graph.size / 2 && atoms.some((id) => graph.get(id)!.length > 2)) result.push({ from, to, atoms, rings: true });
      }
    }
  });
  return result;
}

/** The graph with a bridge taken out. */
function without(graph: Adjacency, bridge: Bridge): Adjacency {
  const gone = new Set(bridge.atoms);
  const result: Adjacency = new Map();
  for (const [id, near] of graph) {
    if (gone.has(id)) continue;
    let left = near.filter((n) => !gone.has(n));
    if (gone.size === 0 && id === bridge.from) left = left.filter((n) => n !== bridge.to);
    if (gone.size === 0 && id === bridge.to) left = left.filter((n) => n !== bridge.from);
    result.set(id, left);
  }
  return result;
}

/** Drawings of the system as polygons, with one or more bridges taken out and put back. */
function withoutBridges(context: Context): Placed[] {
  const drawings: Placed[] = [];
  const seen = new Set<string>();
  let level: Array<{ graph: Adjacency; out: Bridge[] }> = [{ graph: context.inside, out: [] }];
  for (let taken = 0; taken <= MAX_BRIDGES_OUT && level.length > 0; taken++) {
    const next: typeof level = [];
    for (const { graph, out } of level) {
      const rings = context.findRings(graph);
      const covered = new Set(rings.flat());
      if ([...graph.keys()].some((id) => !covered.has(id))) continue;
      const bridged = bridgedRings(rings);
      if (bridged.size === 0) {
        const polygons = drawPolygons(rings, graph, context.bondLength);
        if (polygons) drawings.push(...putBack(polygons, out, context));
        if (drawings.length > MAX_DRAWINGS) return drawings;
        if (polygons && isEven(polygons, bondsOf(graph), context.bondLength)) continue;
      }
      const suspect = new Set((bridged.size > 0 ? [...bridged] : rings).flat());
      const thorough = graph.size <= MAX_THOROUGH_ATOMS;
      for (const bridge of [...stretches(graph), ...(thorough ? ringBridges(graph) : [])]) {
        if (![bridge.from, bridge.to, ...(bridge.rings ? [] : bridge.atoms)].every((id) => suspect.has(id))) continue;
        const all = [...out, bridge];
        const key = all.map((b) => (b.atoms.length ? `${Math.min(...b.atoms)}` : bondKey(b.from, b.to))).sort().join();
        if (seen.has(key) || seen.size >= MAX_OPENINGS) continue;
        seen.add(key);
        next.push({ graph: without(graph, bridge), out: all });
      }
    }
    level = next;
  }
  return drawings;
}

/** Rings that share single bonds or atoms, as regular polygons; null if some ring is not joined to the rest. */
function drawPolygons(rings: number[][], graph: Adjacency, L: number): Placed | null {
  const placed: Placed = new Map();
  const waiting = [...rings];
  const drawn: number[][] = [];
  while (waiting.length > 0) {
    // The ring with most atoms drawn comes next, so that a ring closes before others grow over its place.
    const known = (ring: number[]) => ring.filter((id) => placed.has(id)).length;
    const next = waiting.reduce((a, b) => (known(b) / b.length > known(a) / a.length ? b : a));
    if (drawn.length > 0 && known(next) === 0) return null;
    waiting.splice(waiting.indexOf(next), 1);
    addPolygon(next, drawn, placed, L);
    drawn.push(next);
  }
  return placed.size === graph.size ? placed : null;
}

/** Add one ring: on its own, on a drawn bond, on a drawn atom, or closing the gap between drawn atoms. */
function addPolygon(ring: number[], drawn: number[][], placed: Placed, L: number): void {
  const n = ring.length;
  const radius = L / (2 * Math.sin(Math.PI / n));
  const known = ring.map((id) => placed.has(id));
  if (!known.includes(true)) {
    ring.forEach((id, k) => {
      const angle = (TWO_PI * k) / n - Math.PI / 2;
      placed.set(id, new Point2D(radius * Math.cos(angle), radius * Math.sin(angle)));
    });
    return;
  }
  // Start with a drawn stretch: `count` atoms from `start`, the longest there is.
  let [start, count] = [0, 0];
  for (let i = 0; i < n; i++) {
    let run = 0;
    while (run < n && known[(i + run) % n]) run++;
    if (run > count) [start, count] = [i, run];
  }
  if (count >= n) return;
  const at = (k: number) => ring[(start + k) % n];
  const p = placed.get(at(0))!;
  let centre: Point2D;
  let turn = 1;
  if (count === 1) {
    const near = drawn.filter((r) => r.includes(at(0))).flat().map((id) => placed.get(id)!);
    const mx = near.reduce((s, q) => s + q.x, 0) / near.length;
    const my = near.reduce((s, q) => s + q.y, 0) / near.length;
    const d = Math.max(Math.hypot(p.x - mx, p.y - my), 1e-6);
    centre = new Point2D(p.x + ((p.x - mx) / d) * radius, p.y + ((p.y - my) / d) * radius);
  } else {
    const q = placed.get(at(1))!;
    // The side of the bond that the ring drawn there does not take.
    const other = drawn.find((r) => r.includes(at(0)) && r.includes(at(1)) && r.every((id) => placed.has(id)));
    const side = other
      ? -Math.sign(other.reduce((s, id) => s + leftOf(p, q, placed.get(id)!), 0)) || 1
      : Math.sign(leftOf(p, q, placed.get(at(count - 1))!)) || 1;
    const d = Math.max(p.distanceTo(q), 1e-6);
    const height = Math.sqrt(Math.max(0, radius * radius - (d / 2) ** 2));
    centre = new Point2D(
      (p.x + q.x) / 2 - (side * height * (q.y - p.y)) / d,
      (p.y + q.y) / 2 + (side * height * (q.x - p.x)) / d
    );
    turn = side;
  }
  const first = Math.atan2(p.y - centre.y, p.x - centre.x);
  for (let k = 1; k < n; k++) {
    if (placed.has(at(k))) continue;
    const angle = first + (turn * TWO_PI * k) / n;
    placed.set(at(k), new Point2D(centre.x + radius * Math.cos(angle), centre.y + radius * Math.sin(angle)));
  }
}

/** Twice the signed area of a-b-p: positive when p is on the left of a->b. */
function leftOf(a: Point2D, b: Point2D, p: Point2D): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

/** Put the bridges back, the last one taken out first, each bulging to either side of the line between its ends. */
function putBack(polygons: Placed, bridges: Bridge[], context: Context): Placed[] {
  let drawings = [polygons];
  for (const bridge of [...bridges].reverse()) {
    const { from, to, atoms } = bridge;
    if (atoms.length === 0) continue;
    drawings = drawings.flatMap((placed) => {
      const [a, b] = [placed.get(from)!, placed.get(to)!];
      const chord = Math.max(a.distanceTo(b), 1e-6);
      const all = (place: (id: number, k: number) => [number, number]): Placed => {
        const result: Placed = new Map(placed);
        atoms.forEach((id, k) => {
          const [t, out] = place(id, k);
          const [dx, dy] = [b.x - a.x, b.y - a.y];
          result.set(id, new Point2D(a.x + t * dx - (out * dy) / chord, a.y + t * dy + (out * dx) / chord));
        });
        return result;
      };
      if (bridge.rings) {
        // The further an atom is from both ends, the further out it goes. Evening out then shapes the rings.
        const [p, q] = [from, to].map((end) => bondsBetween(end, atoms, context.inside));
        return [1, -1].map((side) =>
          all((id) => [p.get(id)! / (p.get(id)! + q.get(id)!), 0.9 * side * context.bondLength * Math.min(p.get(id)!, q.get(id)!)])
        );
      }
      const length = (atoms.length + 1) * context.bondLength;
      const bulges = chord >= length ? [0.15] : [0.35 * Math.sqrt(length * length - chord * chord) + 0.1 * context.bondLength];
      // A bridge can also go further out, around what lies between.
      bulges.push(1.6 * context.bondLength);
      return bulges.flatMap((bulge) =>
        [1, -1].map((side) =>
          all((_, k) => [(k + 1) / (atoms.length + 1), side * bulge * Math.sin((Math.PI * (k + 1)) / (atoms.length + 1))])
        )
      );
    });
  }
  return drawings;
}

/** Number of bonds from `end` to each of these atoms, going through them only. */
function bondsBetween(end: number, atoms: number[], graph: Adjacency): Map<number, number> {
  const steps = new Map([[end, 0]]);
  const queue = [end];
  for (let i = 0; i < queue.length; i++) {
    for (const next of graph.get(queue[i])!) {
      if (steps.has(next) || !atoms.includes(next)) continue;
      steps.set(next, steps.get(queue[i])! + 1);
      queue.push(next);
    }
  }
  return steps;
}

// ---------- 2. one ring outside ----------

/** Drawings with one ring on a circle and every other atom at the average position of its neighbours. */
function aroundRings(context: Context): Placed[] {
  const { atoms, inside, bondLength: L } = context;
  const drawings: Placed[] = [];
  for (const ring of outerRings(context)) {
    const within = atoms.filter((id) => !ring.includes(id));
    // A circle with room for the atoms inside it.
    const radius = Math.max(L / (2 * Math.sin(Math.PI / ring.length)), 0.62 * L * Math.sqrt(atoms.length));
    const placed: Placed = new Map();
    ring.forEach((id, k) => {
      const angle = (TWO_PI * k) / ring.length - Math.PI / 2;
      placed.set(id, new Point2D(radius * Math.cos(angle), radius * Math.sin(angle)));
    });
    for (const id of within) placed.set(id, new Point2D(0, 0));
    for (let round = 0; round < 120; round++) {
      for (const id of within) {
        const near = inside.get(id)!.map((n) => placed.get(n)!);
        placed.set(id, new Point2D(near.reduce((s, p) => s + p.x, 0) / near.length, near.reduce((s, p) => s + p.y, 0) / near.length));
      }
    }
    // Atoms on one spot: this ring does not hold the others apart.
    const apart = within.every((a, i) => within.slice(i + 1).every((b) => placed.get(a)!.distanceTo(placed.get(b)!) > 0.05 * L));
    if (!apart) continue;
    // The atoms bunch up in the middle: spread them.
    for (const power of [1, 0.75, 0.55]) {
      const spread: Placed = new Map();
      for (const [id, p] of placed) {
        const r = Math.max(Math.hypot(p.x, p.y), 1e-6);
        const factor = (r / radius) ** (power - 1);
        spread.set(id, new Point2D(p.x * factor, p.y * factor));
      }
      drawings.push(spread);
    }
  }
  return drawings;
}

/** Rings that may go outside: the longest ones, which leave little inside, and the small rings of a cage. */
function outerRings({ inside, rings }: Context): number[][] {
  const seen = new Set<string>();
  const all: number[][] = [];
  let steps = 0;
  const starts = [...inside.keys()].sort((a, b) => inside.get(b)!.length - inside.get(a)!.length || a - b);
  for (const start of starts) {
    const path = [start];
    const search = (id: number): void => {
      if (steps++ > 20000 || all.length > 2000) return;
      for (const next of inside.get(id)!) {
        if (next === start && path.length > 2) {
          const key = [...path].sort((a, b) => a - b).join();
          if (!seen.has(key)) {
            seen.add(key);
            all.push([...path]);
          }
        } else if (!path.includes(next)) {
          path.push(next);
          search(next);
          path.pop();
        }
      }
    };
    search(start);
    if (steps > 20000) break;
  }
  const longest = all.sort((p, q) => q.length - p.length).slice(0, MAX_OUTER_RINGS);
  return [...longest, ...[...rings].sort((p, q) => q.length - p.length).slice(0, MAX_OUTER_RINGS / 2)];
}

// ---------- 3. by distance ----------

/** Drawings in which the distance between two atoms follows the number of bonds between them. */
function byDistance(context: Context): Placed[] {
  const { atoms, inside, bondLength: L } = context;
  const n = atoms.length;
  if (n > MAX_THOROUGH_ATOMS) return [];
  const wanted = atoms.map((a) => {
    const steps = bondsBetween(a, atoms, inside);
    // A bent chain of k bonds spans less than k bond lengths.
    return atoms.map((b) => L * (steps.get(b) === 1 ? 1 : 0.85 * steps.get(b)!));
  });
  const drawings: Placed[] = [];
  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647; // the same molecule is always drawn the same way
  for (let start = 0; start < SCATTERED_STARTS; start++) {
    const x = atoms.map(() => random() * L * Math.sqrt(n));
    const y = atoms.map(() => random() * L * Math.sqrt(n));
    for (let step = 0; step < 100; step++) {
      for (let i = 0; i < n; i++) {
        let [sx, sy, weights] = [0, 0, 0];
        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          const want = wanted[i][j];
          const weight = 1 / (want * want);
          const [dx, dy] = [x[i] - x[j], y[i] - y[j]];
          const d = Math.max(Math.hypot(dx, dy), 1e-6);
          sx += weight * (x[j] + (dx / d) * want);
          sy += weight * (y[j] + (dy / d) * want);
          weights += weight;
        }
        x[i] = sx / weights;
        y[i] = sy / weights;
      }
    }
    drawings.push(new Map(atoms.map((id, i) => [id, new Point2D(x[i], y[i])])));
  }
  return drawings;
}

// ---------- evening out and judging ----------

/** A drawing by atom number (position in Context.atoms), which is quicker to work on. */
interface Sketch {
  x: Float64Array;
  y: Float64Array;
}

/** The ring system by atom number. */
interface Numbered {
  n: number;
  bonds: Bond[];
  near: number[][];
  /** Per atom, the bonds that are not its own. */
  otherBonds: Bond[][];
  /** Per atom, 1 for itself and its neighbours. */
  joined: Uint8Array;
  rings: Array<{ atoms: number[]; ideal: number; weight: number; canBend: boolean }>;
  ringsOf: number[][];
}

function numbered({ atoms, inside, bonds, rings, bridged }: Omit<Context, 'graph'>): Numbered {
  const n = atoms.length;
  const index = new Map(atoms.map((id, i) => [id, i]));
  const number = (id: number) => index.get(id)!;
  const near = atoms.map((id) => inside.get(id)!.map(number));
  const pairs = bonds.map(([a, b]): Bond => [number(a), number(b)]);
  const joined = new Uint8Array(n * n);
  near.forEach((others, i) => [i, ...others].forEach((j) => (joined[i * n + j] = 1)));
  return {
    n,
    bonds: pairs,
    near,
    otherBonds: near.map((_, i) => pairs.filter(([a, b]) => a !== i && b !== i)),
    joined,
    rings: rings.map((ring) => ({
      atoms: ring.map(number),
      ideal: Math.PI - TWO_PI / ring.length,
      weight: bridged.has(ring) ? BRIDGED_RING : FIRM_RING,
      canBend: ring.length === 5 || ring.length === 6,
    })),
    ringsOf: atoms.map((id) => rings.flatMap((ring, k) => (ring.includes(id) ? [k] : []))),
  };
}

function toSketch(drawing: Placed, { atoms }: Context): Sketch {
  return {
    x: Float64Array.from(atoms, (id) => drawing.get(id)!.x),
    y: Float64Array.from(atoms, (id) => drawing.get(id)!.y),
  };
}

function toDrawing({ x, y }: Sketch, { atoms }: Context): Placed {
  return new Map(atoms.map((id, i) => [id, new Point2D(x[i], y[i])]));
}

/** Move atoms until bonds have one length and rings are regular, as far as they can, and nothing else is too close. */
function refine(drawing: Placed, context: Context): Placed {
  const { rings, bridged, bondLength: L, graph } = context;
  const { n, bonds } = graph;
  const { x, y } = toSketch(drawing, context);
  const known = new Uint8Array(n * n);
  const pairs: Array<[number, number, number, number]> = []; // i, j, distance, stiffness
  const want = (i: number, j: number, distance: number, stiffness: number) => {
    if (known[i * n + j]) return;
    known[i * n + j] = known[j * n + i] = 1;
    pairs.push([i, j, distance, stiffness]);
  };
  for (const [i, j] of bonds) want(i, j, L, 0.6);
  // Rings that share single bonds keep their shape. The others only lean towards theirs.
  const soft = rings.map((ring) => bridged.has(ring));
  for (const k of [...rings.keys()].sort((p, q) => Number(soft[p]) - Number(soft[q]))) {
    const ring = graph.rings[k].atoms;
    const size = ring.length;
    const reach = soft[k] ? 2 : size >> 1;
    for (let i = 0; i < size; i++) {
      for (let step = 2; step <= reach && step < size - 1; step++) {
        const distance = (L * Math.sin((Math.PI * step) / size)) / Math.sin(Math.PI / size);
        want(ring[i], ring[(i + step) % size], distance, soft[k] ? 0.06 : 0.5);
      }
    }
  }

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
  for (let round = 0; round < REFINE_STEPS; round++) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (!known[i * n + j] && (x[i] - x[j]) ** 2 + (y[i] - y[j]) ** 2 < L * L) push(i, j, L, 0.15);
      }
    }
    // Keep atoms off bonds that are not theirs.
    for (const [i, j] of bonds) {
      const dx = x[j] - x[i];
      const dy = y[j] - y[i];
      const lengthSquared = Math.max(dx * dx + dy * dy, 1e-9);
      for (let k = 0; k < n; k++) {
        if (k === i || k === j) continue;
        const t = ((x[k] - x[i]) * dx + (y[k] - y[i]) * dy) / lengthSquared;
        if (t < 0.05 || t > 0.95) continue;
        const ox = x[k] - x[i] - t * dx;
        const oy = y[k] - y[i] - t * dy;
        const d = Math.max(Math.sqrt(ox * ox + oy * oy), 1e-6);
        if (d >= 0.5 * L) continue;
        const move = (0.15 * (0.5 * L - d)) / d;
        x[k] += move * ox;
        y[k] += move * oy;
        x[i] -= move * ox * (1 - t);
        y[i] -= move * oy * (1 - t);
        x[j] -= move * ox * t;
        y[j] -= move * oy * t;
      }
    }
    for (const [i, j, distance, stiffness] of pairs) push(i, j, distance, stiffness);
  }
  return toDrawing({ x, y }, context);
}

/** How hard the rings of a drawing are to read: uneven bonds, crossings, crowding, misshapen rings. */
function ringCost(sketch: Sketch, { graph, bondLength }: Context): number {
  let cost = 0;
  // Every crossing, bond and close pair is met from two atoms or more, so add up what each part costs once.
  for (const [i, j] of graph.bonds) cost += lengthCost(sketch, i, j, bondLength);
  graph.bonds.forEach(([a, b], k) => {
    for (let m = k + 1; m < graph.bonds.length; m++) {
      const [c, d] = graph.bonds[m];
      if (a !== c && a !== d && b !== c && b !== d && cross(sketch, a, b, c, d)) cost += CROSSING_COST;
    }
  });
  for (let i = 0; i < graph.n; i++) {
    cost += onBondsCost(sketch, i, graph, bondLength) + cornersCost(sketch, i, graph);
    for (let j = i + 1; j < graph.n; j++) cost += pairCost(sketch, i, j, graph, bondLength);
  }
  for (const ring of graph.rings) cost += shapeCost(sketch, ring);
  return cost;
}

/** The part of ringCost that changes when atom i moves. */
function atomCost(sketch: Sketch, i: number, { graph, bondLength }: Context): number {
  let cost = onBondsCost(sketch, i, graph, bondLength) + cornersCost(sketch, i, graph);
  for (const j of graph.near[i]) {
    cost += lengthCost(sketch, i, j, bondLength) + cornersCost(sketch, j, graph);
    for (const [c, d] of graph.otherBonds[i]) if (c !== j && d !== j && cross(sketch, i, j, c, d)) cost += CROSSING_COST;
    for (let k = 0; k < graph.n; k++) if (k !== i && k !== j) cost += crowding(offBond(sketch, k, i, j) / bondLength, 0.45);
  }
  for (let j = 0; j < graph.n; j++) cost += pairCost(sketch, i, j, graph, bondLength);
  for (const k of graph.ringsOf[i]) cost += shapeCost(sketch, graph.rings[k]);
  return cost;
}

function lengthCost({ x, y }: Sketch, i: number, j: number, L: number): number {
  return 25 * Math.min(0.5, Math.abs(Math.sqrt((x[i] - x[j]) ** 2 + (y[i] - y[j]) ** 2) / L - 1)) ** 2;
}

/** Atom i on or next to bonds that are not its own. */
function onBondsCost(sketch: Sketch, i: number, graph: Numbered, L: number): number {
  let cost = 0;
  for (const [a, b] of graph.otherBonds[i]) cost += crowding(offBond(sketch, i, a, b) / L, 0.45);
  return cost;
}

function pairCost({ x, y }: Sketch, i: number, j: number, graph: Numbered, L: number): number {
  return graph.joined[i * graph.n + j] ? 0 : crowding(Math.sqrt((x[i] - x[j]) ** 2 + (y[i] - y[j]) ** 2) / L, 0.8);
}

/** Two bonds of an atom that nearly run together. */
function cornersCost({ x, y }: Sketch, i: number, graph: Numbered): number {
  let cost = 0;
  const near = graph.near[i];
  for (let k = 0; k < near.length; k++) {
    for (let m = k + 1; m < near.length; m++) {
      cost += 8 * Math.max(0, 0.7 - corner({ x, y }, near[k], i, near[m])) ** 2;
    }
  }
  return cost;
}

/** Corners of a ring that are not those of a polygon, and five- and six-membered rings that look bent. */
function shapeCost(sketch: Sketch, { atoms, ideal, weight, canBend }: Numbered['rings'][0]): number {
  const size = atoms.length;
  let cost = 0;
  let worst = 0;
  for (let k = 0; k < size; k++) {
    const off = Math.abs(corner(sketch, atoms[(k + size - 1) % size], atoms[k], atoms[(k + 1) % size]) - ideal);
    cost += weight * off * off;
    worst = Math.max(worst, off);
  }
  return canBend ? cost + BENT_COST * Math.min(1, Math.max(0, worst - BENT) / 0.1) : cost;
}

/** Cost of a distance (x bond length) below the one that keeps things apart. */
function crowding(distance: number, enough: number): number {
  return distance < enough ? 14 * (enough - distance) : 0;
}

/** Angle a-centre-b, in [0, pi]. */
function corner({ x, y }: Sketch, a: number, centre: number, b: number): number {
  const [ux, uy, vx, vy] = [x[a] - x[centre], y[a] - y[centre], x[b] - x[centre], y[b] - y[centre]];
  return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
}

/** Distance of atom k from the bond i-j. */
function offBond({ x, y }: Sketch, k: number, i: number, j: number): number {
  const dx = x[j] - x[i];
  const dy = y[j] - y[i];
  const t = Math.min(1, Math.max(0, ((x[k] - x[i]) * dx + (y[k] - y[i]) * dy) / Math.max(dx * dx + dy * dy, 1e-9)));
  return Math.sqrt((x[k] - x[i] - t * dx) ** 2 + (y[k] - y[i] - t * dy) ** 2);
}

/** Whether the bonds a-b and c-d cross. */
function cross({ x, y }: Sketch, a: number, b: number, c: number, d: number): boolean {
  const side = (p: number, q: number, r: number) => (x[q] - x[p]) * (y[r] - y[p]) - (y[q] - y[p]) * (x[r] - x[p]);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** Move one atom at a time to wherever nearby the drawing reads better, in ever smaller steps. */
function polish(drawing: Placed, context: Context): Placed {
  const sketch = toSketch(drawing, context);
  const { x, y } = sketch;
  const L = context.bondLength;
  for (let reach = 0.4 * L; reach > 0.02 * L; reach *= 0.7) {
    for (let round = 0; round < 3; round++) {
      let moved = false;
      for (let i = 0; i < x.length; i++) {
        const [fromX, fromY] = [x[i], y[i]];
        let [bestX, bestY] = [fromX, fromY];
        let bestCost = atomCost(sketch, i, context) - 1e-6;
        for (let k = 0; k < 8; k++) {
          x[i] = fromX + reach * Math.cos((k * Math.PI) / 4);
          y[i] = fromY + reach * Math.sin((k * Math.PI) / 4);
          const cost = atomCost(sketch, i, context);
          if (cost < bestCost) [bestX, bestY, bestCost] = [x[i], y[i], cost];
        }
        if (bestX !== fromX || bestY !== fromY) moved = true;
        x[i] = bestX;
        y[i] = bestY;
      }
      if (!moved) break;
    }
  }
  return toDrawing(sketch, context);
}

/** How hard a drawing is to read, and the best places in it for the first atoms of side groups. */
function unreadability(placed: Placed, context: Context): { cost: number; sides: Placed } {
  const { atoms, bonds, inside, rings, groups, bondLength: L } = context;
  const at = (id: number) => placed.get(id)!;
  let cost = ringCost(toSketch(placed, context), context);

  // Side groups, the big ones first: is there room for them, outside the rings?
  const outlines = rings.map((ring) => ring.map(at));
  // A ring that keeps its shape does not belong inside another one.
  outlines.forEach((outline, i) => {
    if (context.bridged.has(rings[i])) return;
    const x = outline.reduce((s, p) => s + p.x, 0) / outline.length;
    const y = outline.reduce((s, p) => s + p.y, 0) / outline.length;
    if (outlines.some((other, j) => j !== i && insidePolygon(x, y, other))) cost += RING_INSIDE_COST;
  });
  const sides: Placed = new Map();
  for (const [id, { first, size }] of [...groups].sort((p, q) => q[1].size - p[1].size)) {
    const p = at(id);
    const taken = inside.get(id)!.map((n) => directionOf(p, at(n)));
    let best: Array<Point2D> = [];
    let bestCost = Infinity;
    for (const { angles, strain } of directions(taken, first.length)) {
      let here = strain;
      const points = angles.map((a) => new Point2D(p.x + L * Math.cos(a), p.y + L * Math.sin(a)));
      for (const q of points) {
        if (outlines.some((outline) => insidePolygon(q.x, q.y, outline))) here += INWARD_COST[size];
        for (const [a, b] of bonds) if (a !== id && b !== id && crosses(p, q, at(a), at(b))) here += 0.6 * CROSSING_COST;
        for (const other of atoms) if (other !== id) here += 6 * Math.max(0, 0.9 - q.distanceTo(at(other)) / L);
        for (const other of sides.values()) here += 5 * Math.max(0, 0.9 - q.distanceTo(other) / L);
      }
      if (here < bestCost) {
        bestCost = here;
        best = points;
      }
    }
    cost += bestCost;
    first.forEach((side, k) => sides.set(side, best[k]));
  }
  return { cost, sides };
}

function directionOf(from: Point2D, to: Point2D): number {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

/** Ways to add `count` bonds between those taken: evenly spread over one of the free sectors, wide ones cost least. */
function directions(taken: number[], count: number): Array<{ angles: number[]; strain: number }> {
  const sorted = [...taken].sort((p, q) => p - q);
  return sorted.map((from, i) => {
    const width = i + 1 < sorted.length ? sorted[i + 1] - from : sorted[0] + TWO_PI - from;
    const step = width / (count + 1);
    return {
      angles: Array.from({ length: count }, (_, k) => from + step * (k + 1)),
      strain: 5 * Math.max(0, Math.PI / 3 - step) ** 2 * count,
    };
  });
}
