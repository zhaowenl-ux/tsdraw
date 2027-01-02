import { Point2D } from './Point2D';

/**
 * Chains and side groups that run into each other.
 *
 * Chains are placed one atom at a time, and a group that fits where it is put can still be in the way of a
 * later one. This looks at the finished drawing: where bonds cross, atoms collide or a group lies in a ring, it
 * turns whole branches around the single bonds between the two places that clash. A turn is one of:
 *
 * - a mirror image across the bond that holds the branch (a zigzag goes on the other way),
 * - two branches on the same atom changing places,
 * - a small angle, which costs more the further it bends the bonds on that atom.
 *
 * Rings never change shape, and cis/trans of double bonds is kept. The search picks one clash at a time and tries
 * turns that can solve it, now and then accepting a worse one so it does not get stuck. Its random numbers start
 * from a fixed seed: a molecule is always drawn the same way.
 */

type Placed = Map<number, Point2D>;
type Adjacency = Map<number, number[]>;

/** What the search needs to know about the molecule. */
export interface ChainContext {
  adjacency: Adjacency;
  bondLength: number;
  /** Atoms drawn straight, such as those on a triple bond. */
  linearAtoms: Set<number>;
  /** Rings as ordered atom ids, small and large. */
  rings: number[][];
  /** Double bonds, as pairs of atom ids. */
  doubles: Array<[number, number]>;
}

/** Atoms closer than this are on top of each other (x bond length). */
const COLLISION = 0.5;
/** An atom closer than this to a bond lies on it (x bond length). */
const ON_BOND = 0.2;
/** Atoms of different branches want at least this distance (x bond length). */
const ROOM = 1.35;
const ROOM_COST = 3;
const CROSSING_COST = 6;
const ON_BOND_COST = 4;
const INSIDE_COST = 4;
/** Cost of bending a bond away from its even place, per square radian. */
const BEND_COST = 5;
const TURNS = [1, -1, 2, -2].map((k) => (k * Math.PI) / 12);
const TWO_PI = 2 * Math.PI;
/** Side of the squares used to find bonds near each other (x bond length). */
const CELL = 1.5;
/** Searches from the same start, and the most turns tried in each. */
const SEARCHES = 4;
/** The same when nothing is wrong any more: one more, to pick the better of two. */
const SEARCHES_WHEN_CLEAR = 2;
const MAX_TRIES = 6000;
/** A search ends after this many turns without fewer faults, plus some for each bond that could be turned. */
const PATIENCE = 150;
const TRIES_PER_HINGE = 30;
/** Rise in cost that is readily accepted at the start of a search. */
const HEAT = 2.5;

/** One way to turn: the atoms to move, and where each goes. */
interface Move {
  atoms: number[];
  /** Atom whose bonds are bent or change places, if any. */
  at: number;
  place: (x: number, y: number, atom: number) => [number, number];
}

/** Two places that clash, each given as the two ends of a bond, or as one atom twice. */
type Fault = [number, number, number, number];

/** A bond that is not in a ring, and the atoms on b's side of it. */
interface Hinge {
  a: number;
  b: number;
  side: number[];
}

/** The drawing as arrays, atoms numbered from 0. */
class Chains {
  readonly ids: number[];
  readonly n: number;
  x: Float64Array;
  y: Float64Array;
  private readonly near: number[][];
  private readonly bonds: Array<[number, number]> = [];
  private readonly bondsOf: number[][];
  private readonly rings: number[][];
  /** For each atom, its two neighbours in each small ring it is in; empty where rings surround it. */
  private readonly insideOf: Array<Array<[number, number]>>;
  /** Ring system of each atom, or -1; a system is drawn as a whole. */
  private readonly system: Int32Array;
  /** 1 for pairs up to two bonds apart or in the same ring system: their distance is not for this search. */
  private readonly skip: Uint8Array;
  private readonly hinges: Hinge[] = [];
  private readonly hingesAt: number[][];
  private readonly fixed: Uint8Array; // atoms on a double bond that is cis or trans
  private readonly stiff = new Set<number>(); // hinges that are such a double bond
  private readonly linear: Uint8Array;
  private readonly L: number;
  private readonly moving: Uint8Array;
  private readonly inReach: Uint8Array;
  private seed = 1;

  constructor(atoms: number[], placed: Placed, context: ChainContext) {
    this.ids = atoms;
    const n = (this.n = atoms.length);
    this.L = context.bondLength;
    const index = new Map(atoms.map((id, i) => [id, i]));
    this.x = Float64Array.from(atoms, (id) => placed.get(id)!.x / this.L);
    this.y = Float64Array.from(atoms, (id) => placed.get(id)!.y / this.L);
    this.near = atoms.map((id) => (context.adjacency.get(id) ?? []).map((other) => index.get(other)!));
    this.bondsOf = atoms.map(() => []);
    this.near.forEach((list, a) =>
      list.forEach((b) => {
        if (b < a) return;
        this.bondsOf[a].push(this.bonds.length);
        this.bondsOf[b].push(this.bonds.length);
        this.bonds.push([a, b]);
      })
    );
    this.rings = context.rings.filter((ring) => index.has(ring[0])).map((ring) => ring.map((id) => index.get(id)!));
    this.insideOf = atoms.map(() => []);
    for (const ring of this.rings) {
      if (ring.length > 8) continue;
      ring.forEach((a, i) => this.insideOf[a].push([ring[(i - 1 + ring.length) % ring.length], ring[(i + 1) % ring.length]]));
    }
    this.insideOf.forEach((pairs, a) => {
      if (pairs.length >= this.near[a].length) pairs.length = 0;
    });
    this.linear = Uint8Array.from(atoms, (id) => (context.linearAtoms.has(id) ? 1 : 0));
    this.moving = new Uint8Array(n);
    this.inReach = new Uint8Array(n);

    this.hingesAt = atoms.map(() => []);
    const ringBond = new Set<number>();
    this.bonds.forEach(([a, b], k) => {
      const side = this.reach(b, a);
      if (!side) {
        ringBond.add(k);
        return;
      }
      for (const hinge of [{ a, b, side }, { a: b, b: a, side: this.reach(a, b)! }]) {
        this.hingesAt[hinge.a].push(this.hinges.length);
        this.hinges.push(hinge);
      }
    });

    this.system = new Int32Array(n).fill(-1);
    for (let start = 0, count = 0; start < n; start++) {
      if (this.system[start] >= 0 || !this.bondsOf[start].some((k) => ringBond.has(k))) continue;
      const queue = [start];
      this.system[start] = count;
      for (const a of queue) {
        for (const k of this.bondsOf[a]) {
          const b = this.bonds[k][0] === a ? this.bonds[k][1] : this.bonds[k][0];
          if (!ringBond.has(k) || this.system[b] >= 0) continue;
          this.system[b] = count;
          queue.push(b);
        }
      }
      count++;
    }

    this.skip = new Uint8Array(n * n);
    for (let a = 0; a < n; a++) {
      for (const b of this.near[a]) {
        this.skip[a * n + b] = 1;
        for (const c of this.near[b]) this.skip[a * n + c] = 1;
      }
      for (let b = 0; b < n; b++) if (this.system[a] >= 0 && this.system[a] === this.system[b]) this.skip[a * n + b] = 1;
    }

    this.fixed = new Uint8Array(n);
    for (const [idA, idB] of context.doubles) {
      const [a, b] = [index.get(idA), index.get(idB)];
      if (a === undefined || b === undefined || this.near[a].length < 2 || this.near[b].length < 2) continue;
      this.fixed[a] = this.fixed[b] = 1;
      this.hinges.forEach((h, k) => {
        if ((h.a === a && h.b === b) || (h.a === b && h.b === a)) this.stiff.add(k);
      });
    }
  }

  /** Atoms reached from `from` without the bond to `without`; null when that bond is in a ring. */
  private reach(from: number, without: number): number[] | null {
    const seen = new Set([from]);
    const queue = [from];
    for (const a of queue) {
      for (const b of this.near[a]) {
        if (a === from && b === without) continue;
        if (b === without) return null;
        if (!seen.has(b)) {
          seen.add(b);
          queue.push(b);
        }
      }
    }
    return queue;
  }

  private random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  private pick<T>(list: T[]): T {
    return list[Math.floor(this.random() * list.length)];
  }

  // ---------- cost ----------

  /** Cost of two atoms this far apart. */
  private room(a: number, b: number): number {
    if (this.skip[a * this.n + b]) return 0;
    const d = (this.x[a] - this.x[b]) ** 2 + (this.y[a] - this.y[b]) ** 2;
    return d >= ROOM * ROOM ? 0 : ROOM_COST * (ROOM - Math.sqrt(d)) ** 2;
  }

  private cross(j: number, k: number): boolean {
    const { x, y } = this;
    const [a, b] = this.bonds[j];
    const [c, d] = this.bonds[k];
    if (a === c || a === d || b === c || b === d) return false;
    const side = (p: number, q: number, r: number) => (x[q] - x[p]) * (y[r] - y[p]) - (y[q] - y[p]) * (x[r] - x[p]);
    return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
  }

  private onBond(a: number, k: number): boolean {
    const { x, y } = this;
    const [p, q] = this.bonds[k];
    if (a === p || a === q) return false;
    const [dx, dy] = [x[q] - x[p], y[q] - y[p]];
    const t = ((x[a] - x[p]) * dx + (y[a] - y[p]) * dy) / Math.max(dx * dx + dy * dy, 1e-9);
    return t > 0 && t < 1 && (x[a] - x[p] - t * dx) ** 2 + (y[a] - y[p] - t * dy) ** 2 < ON_BOND * ON_BOND;
  }

  private inRing(a: number, ring: number[]): boolean {
    const { x, y } = this;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [p, q] = [ring[i], ring[j]];
      if (y[p] > y[a] !== y[q] > y[a] && x[a] < ((x[q] - x[p]) * (y[a] - y[p])) / (y[q] - y[p]) + x[p]) inside = !inside;
    }
    return inside && !ring.includes(a);
  }

  /** Cost of the bonds on an atom being unevenly spread. */
  private bend(a: number): number {
    const near = this.near[a];
    if (near.length < 2) return 0;
    if (near.length === 2) {
      const ideal = this.linear[a] ? Math.PI : TWO_PI / 3;
      return BEND_COST * (this.angle(a, near[0], near[1]) - ideal) ** 2;
    }
    const angles = near
      .map((b) => ({ b, t: Math.atan2(this.y[b] - this.y[a], this.x[b] - this.x[a]) }))
      .sort((p, q) => p.t - q.t);
    // The angle inside each small ring is given; the other bonds share what is left, outside the rings.
    const inside = this.insideOf[a];
    const given = inside.reduce((sum, [b, c]) => sum + this.angle(a, b, c), 0);
    const even = (TWO_PI - given) / (near.length - inside.length);
    const gaps = angles.flatMap(({ b, t }, i) => {
      const next = angles[(i + 1) % angles.length];
      if (inside.some(([p, q]) => (p === b && q === next.b) || (p === next.b && q === b))) return [];
      return [next.t - t + (i + 1 < angles.length ? 0 : TWO_PI)];
    });
    return BEND_COST * gaps.reduce((sum, gap) => sum + (gap - even) ** 2, 0);
  }

  /** Angle between the bonds from a to b and to c. */
  private angle(a: number, b: number, c: number): number {
    const t = Math.abs(
      Math.atan2(this.y[b] - this.y[a], this.x[b] - this.x[a]) - Math.atan2(this.y[c] - this.y[a], this.x[c] - this.x[a])
    );
    return Math.min(t, TWO_PI - t);
  }

  /** Cost between the atoms marked as moving and the rest. */
  private between(atoms: number[]): number {
    const { n, moving, x, y } = this;
    let [left, right, low, high] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const a of atoms) {
      left = Math.min(left, x[a]);
      right = Math.max(right, x[a]);
      low = Math.min(low, y[a]);
      high = Math.max(high, y[a]);
    }
    // Only what is close to the moving atoms can clash with them.
    const reach = 1.5;
    const close: number[] = [];
    for (let b = 0; b < n; b++) {
      if (!moving[b] && x[b] > left - reach && x[b] < right + reach && y[b] > low - reach && y[b] < high + reach) close.push(b);
    }
    let cost = 0;
    for (const a of atoms) {
      for (const b of close) {
        if (Math.abs(x[a] - x[b]) < ROOM && Math.abs(y[a] - y[b]) < ROOM) cost += this.room(a, b);
      }
    }
    // Each bond once: from its first atom, or from the second when the first is not in the list.
    const listed = (list: number[], mine: boolean) => {
      const out: number[] = [];
      for (const a of list) {
        for (const k of this.bondsOf[a]) {
          const [p, q] = this.bonds[k];
          const other = p === a ? q : p;
          const half = moving[p] !== moving[q]; // the bond that holds the branch moves with it
          if (half ? mine : a < other || (!mine && !inReach[other])) out.push(k);
        }
      }
      return out;
    };
    const inReach = this.inReach.fill(0);
    for (const b of close) inReach[b] = 1;
    const facing = listed(close, false);
    for (const j of listed(atoms, true)) {
      const [a, b] = this.bonds[j];
      const [mx, my] = [x[a] + x[b], y[a] + y[b]];
      for (const k of facing) {
        const [c, d] = this.bonds[k];
        if (Math.abs(x[c] + x[d] - mx) > 2.4 || Math.abs(y[c] + y[d] - my) > 2.4) continue;
        if (this.cross(j, k)) cost += CROSSING_COST;
        for (const end of [a, b]) if (this.onBond(end, k)) cost += ON_BOND_COST / this.near[end].length;
        for (const end of [c, d]) if (this.onBond(end, j)) cost += ON_BOND_COST / this.near[end].length;
      }
    }
    for (const ring of this.rings) {
      const [r, span] = [ring[0], ring.length > 8 ? ring.length / 2 : 3];
      if (x[r] < left - span - reach || x[r] > right + span + reach || y[r] < low - span - reach || y[r] > high + span + reach) continue;
      for (const a of moving[r] === 1 ? close : atoms) {
        if (Math.abs(x[a] - x[r]) < span && Math.abs(y[a] - y[r]) < span && this.inRing(a, ring)) {
          cost += ring.length > 8 ? 1 : INSIDE_COST;
        }
      }
    }
    return cost;
  }

  /**
   * What is wrong between branches: crossed bonds, collisions, an atom on a bond, a
   * group in a small ring. What a ring system does within itself is how it is drawn, and not for this search.
   */
  faults(): Fault[] {
    const { n, x, y, bonds, system } = this;
    const found: Fault[] = [];
    const within = (a: number, b: number) => system[a] >= 0 && system[a] === system[b];

    // Bonds by the square their middle is in; two that meet are in the same or the next square.
    const cells = new Map<number, number[]>();
    const cellOf = (px: number, py: number) => Math.floor(px / CELL) * 65536 + Math.floor(py / CELL);
    const around = (px: number, py: number, visit: (k: number) => void) => {
      for (const dx of [-CELL, 0, CELL]) for (const dy of [-CELL, 0, CELL]) cells.get(cellOf(px + dx, py + dy))?.forEach(visit);
    };
    bonds.forEach(([a, b], k) => {
      const [px, py] = [(x[a] + x[b]) / 2, (y[a] + y[b]) / 2];
      around(px, py, (j) => {
        const [c, d] = bonds[j];
        if (within(a, c) && within(a, b) && within(c, d)) return;
        if (this.cross(j, k)) found.push([a, b, c, d]);
      });
      const cell = cellOf(px, py);
      (cells.get(cell) ?? cells.set(cell, []).get(cell)!).push(k);
    });
    for (let a = 0; a < n; a++) {
      around(x[a], y[a], (k) => {
        const [c, d] = bonds[k];
        if (!(within(a, c) && within(a, d)) && this.onBond(a, k)) found.push([a, a, c, d]);
        for (const b of [c, d]) {
          if (b > a && !this.skip[a * n + b] && (x[a] - x[b]) ** 2 + (y[a] - y[b]) ** 2 < COLLISION ** 2) found.push([a, a, b, b]);
        }
      });
    }
    for (const ring of this.rings) {
      if (ring.length > 8) continue;
      for (let a = 0; a < n; a++) {
        if (Math.abs(x[a] - x[ring[0]]) > 3 || Math.abs(y[a] - y[ring[0]]) > 3 || within(a, ring[0])) continue;
        if (this.inRing(a, ring)) found.push([ring[0], ring[0], a, a]);
      }
    }
    return found;
  }

  // ---------- turns ----------

  /** Hinges with one of the two places on each side, both ways round. */
  private hingesBetween([a, b, c, d]: Fault): number[] {
    return this.hinges.flatMap((_, k) => {
      const [p, q, r, s] = [a, b, c, d].map((atom) => this.sideHas(k, atom));
      return p !== r || p !== s || q !== r || q !== s ? [k] : [];
    });
  }

  private sides: Array<Set<number>> | null = null;
  private sideHas(k: number, atom: number): boolean {
    this.sides ??= this.hinges.map((hinge) => new Set(hinge.side));
    return this.sides[k].has(atom);
  }

  /** Atoms to move so that `side` turns, or everything else the opposite way when that is less work. */
  private lesser(side: number[], k: number): { atoms: number[]; sign: number } {
    if (2 * side.length <= this.n) return { atoms: side, sign: 1 };
    const rest: number[] = [];
    for (let a = 0; a < this.n; a++) if (!this.sideHas(k, a)) rest.push(a);
    return { atoms: rest, sign: -1 };
  }

  private mirror(k: number): Move | null {
    const { a, b, side } = this.hinges[k];
    if (this.stiff.has(k) || side.length === 1 || side.length === this.n - 1) return null;
    const { x, y } = this;
    const [ox, oy] = [x[a], y[a]];
    const t = 2 * Math.atan2(y[b] - oy, x[b] - ox);
    const [c, s] = [Math.cos(t), Math.sin(t)];
    return {
      atoms: this.lesser(side, k).atoms,
      at: -1,
      place: (px, py) => [ox + (px - ox) * c + (py - oy) * s, oy + (px - ox) * s - (py - oy) * c],
    };
  }

  private turn(k: number, angle: number): Move | null {
    const { a, side } = this.hinges[k];
    if (this.linear[a] && this.near[a].length === 2) return null;
    const { atoms, sign } = this.lesser(side, k);
    const [ox, oy] = [this.x[a], this.y[a]];
    const [c, s] = [Math.cos(sign * angle), Math.sin(sign * angle)];
    // The atom itself is on the side that stays or is the centre: either way it does not move.
    return { atoms, at: a, place: (px, py) => [ox + (px - ox) * c - (py - oy) * s, oy + (px - ox) * s + (py - oy) * c] };
  }

  /** Branches of hinges j and k, on the same atom, change places. */
  private swap(j: number, k: number): Move | null {
    const { a, b } = this.hinges[j];
    const other = this.hinges[k].b;
    if (this.fixed[a]) return null;
    const { x, y } = this;
    const [ox, oy] = [x[a], y[a]];
    const t = Math.atan2(y[other] - oy, x[other] - ox) - Math.atan2(y[b] - oy, x[b] - ox);
    const [c, s] = [Math.cos(t), Math.sin(t)];
    return {
      atoms: [...this.hinges[j].side, ...this.hinges[k].side],
      at: a,
      place: (px, py, atom) => {
        const sign = this.sideHas(j, atom) ? 1 : -1;
        return [ox + (px - ox) * c - sign * (py - oy) * s, oy + sign * (px - ox) * s + (py - oy) * c];
      },
    };
  }

  /** Make the move if it pays, or with a chance that falls with its cost; returns the change in cost, or null. */
  private attempt(move: Move, heat: number): number | null {
    const { x, y, moving } = this;
    const { atoms, at } = move;
    for (const a of atoms) moving[a] = 1;
    const before = this.between(atoms) + (at >= 0 ? this.bend(at) : 0);
    const old = atoms.map((a) => [x[a], y[a]]);
    for (const a of atoms) [x[a], y[a]] = move.place(x[a], y[a], a);
    const change = this.between(atoms) + (at >= 0 ? this.bend(at) : 0) - before;
    for (const a of atoms) moving[a] = 0;
    if (change < -1e-9 || (heat > 0 && this.random() < Math.exp(-change / heat))) return change;
    atoms.forEach((a, i) => ([x[a], y[a]] = old[i]));
    return null;
  }

  private moveAt(k: number): Move | null {
    const kind = this.random();
    if (kind < 0.45) return this.mirror(k);
    if (kind < 0.7) {
      const others = this.hingesAt[this.hinges[k].a].filter((j) => j !== k);
      return others.length ? this.swap(k, this.pick(others)) : this.mirror(k);
    }
    return this.turn(k, this.pick(TURNS));
  }

  /** Turn branches until nothing is wrong any more, or it does not get better. */
  search(seed: number): void {
    this.seed = seed;
    let faults = this.faults();
    let best = { faults: faults.length, cost: 0, x: this.x.slice(), y: this.y.slice() };
    let cost = 0;
    let changed = false;
    let wait = 0;
    const ways = new Map<string, number[]>();
    for (let i = 0; i < MAX_TRIES && faults.length > 0; i++) {
      const heat = HEAT * (1 - i / MAX_TRIES) + 0.2;
      const fault = this.pick(faults);
      const key = fault.join();
      const way = ways.get(key) ?? ways.set(key, this.hingesBetween(fault)).get(key)!;
      if (wait++ > PATIENCE + TRIES_PER_HINGE * way.length) break;
      if (way.length === 0) continue;
      const move = this.moveAt(this.pick(way));
      const change = move && this.attempt(move, heat);
      if (change !== null) {
        cost += change;
        changed = true;
      }
      if (!changed || i % 4 !== 3) continue;
      faults = this.faults();
      changed = false;
      if (faults.length < best.faults || (faults.length === best.faults && cost < best.cost - 0.01)) {
        if (faults.length < best.faults) wait = 0;
        best = { faults: faults.length, cost, x: this.x.slice(), y: this.y.slice() };
      }
    }
    this.x = best.x;
    this.y = best.y;
  }

  /** Every turn that lowers the cost, until there is none. */
  polish(): void {
    for (let round = 0; round < 6; round++) {
      let change = 0;
      for (let k = 0; k < this.hinges.length; k++) {
        const moves = [() => this.mirror(k), ...TURNS.slice(0, 2).map((t) => () => this.turn(k, t))];
        for (const j of this.hingesAt[this.hinges[k].a]) if (j > k) moves.push(() => this.swap(k, j));
        for (const make of moves) {
          const move = make();
          change += (move && this.attempt(move, 0)) ?? 0;
        }
      }
      if (change > -0.05) break;
    }
  }

  /** Cost of crowding and bent bonds, to compare drawings. */
  cost(): number {
    let sum = 0;
    for (let a = 0; a < this.n; a++) {
      sum += this.bend(a);
      for (let b = a + 1; b < this.n; b++) sum += this.room(a, b);
    }
    return sum;
  }

  /** Put the drawing back into `placed`, around the same middle as before. */
  write(placed: Placed): void {
    const shift = (now: Float64Array, old: number[]) => old.reduce((s, v, i) => s + v / this.L - now[i], 0) / this.n;
    const dx = shift(this.x, this.ids.map((id) => placed.get(id)!.x));
    const dy = shift(this.y, this.ids.map((id) => placed.get(id)!.y));
    this.ids.forEach((id, i) => placed.set(id, new Point2D((this.x[i] + dx) * this.L, (this.y[i] + dy) * this.L)));
  }
}

/** Number of crossed bonds, collisions and groups in rings between branches of one molecule (`atoms`). */
export function chainFaults(atoms: number[], placed: Placed, context: ChainContext): number {
  return new Chains(atoms, placed, context).faults().length;
}

/** Turn the branches of one molecule (`atoms`) so that they do not cross or collide. Updates `placed`. */
export function untangleChains(atoms: number[], placed: Placed, context: ChainContext): void {
  let best: Chains | null = null;
  let bestFaults = Infinity;
  let bestCost = Infinity;
  for (let k = 1; k <= (bestFaults > 0 ? SEARCHES : SEARCHES_WHEN_CLEAR); k++) {
    const chains = new Chains(atoms, placed, context);
    chains.search(k);
    chains.polish();
    const faults = chains.faults().length;
    const cost = chains.cost();
    if (faults > bestFaults || (faults === bestFaults && cost >= bestCost)) continue;
    best = chains;
    bestFaults = faults;
    bestCost = cost;
  }
  best?.write(placed);
}
