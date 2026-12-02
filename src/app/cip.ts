import { BondChirality, BondType } from '../core/Bond';
import { bondKey, kekulize } from '../core/Kekule';
import { Editor } from './editor';
import { stereoHandedness } from './stereo';
import { implicitHydrogens } from './valence';

/**
 * CIP (Cahn–Ingold–Prelog) descriptors R and S for stereocentres, read from wedges and hashes.
 *
 * Priorities use the hierarchical digraph with rule 1a (higher atomic number first, duplicate atoms for
 * double/triple bonds and ring closures) and rule 2 (higher mass number first, so D > H and 13C > C).
 * Rules 3–5 (cis/trans, like/unlike, r/s) are not applied: centres that need them are left unlabelled.
 * Tetrahedral centres only: four single bonds, or three plus one implicit hydrogen.
 */

export type CipLabel = 'R' | 'S';

/** Implicit hydrogen in substituent lists. */
const H_IMPLICIT = -1;
/** Give up exploring a branch after this many digraph nodes (fused polycycles grow fast). */
const NODE_BUDGET = 20000;
const MAX_SPHERES = 60;

interface Graph {
  z: Map<number, number>;
  mass: Map<number, number>;
  neighbours: Map<number, Array<{ id: number; order: number }>>;
  hydrogens: Map<number, number>;
}

interface Node {
  atom: number; // atom id, or H_IMPLICIT
  z: number;
  mass: number;
  /** Duplicate atoms (multiple bonds, ring closures) and hydrogens have no substituents. */
  leaf: boolean;
  parent: number; // atom id of the parent node, -2 for the stereocentre's own branch roots
  path: Set<number>;
}

function buildGraph(editor: Editor): Graph {
  const molecule = editor.getMolecule();
  const kekule = kekulize(molecule);
  const g: Graph = { z: new Map(), mass: new Map(), neighbours: new Map(), hydrogens: new Map() };
  for (const atom of molecule.getAtoms()) {
    g.z.set(atom.id, atom.element.atomicNumber);
    // Rule 2 by mass number: a natural atom counts as its most abundant isotope (H = 1H < D, C = 12C < 13C).
    g.mass.set(atom.id, atom.isotope || (atom.element.getMostAbundantIsotope()?.massNumber ?? Math.round(atom.element.atomicWeight)));
    const list: Array<{ id: number; order: number }> = [];
    let sum = 0;
    for (const bond of molecule.getBondsForAtom(atom.id)) {
      const type = bond.type === BondType.AROMATIC ? kekule.get(bondKey(bond.atomId1, bond.atomId2)) ?? BondType.SINGLE : bond.type;
      const order = type === BondType.DOUBLE ? 2 : type === BondType.TRIPLE ? 3 : 1;
      list.push({ id: bond.atomId1 === atom.id ? bond.atomId2 : bond.atomId1, order });
      sum += order;
    }
    g.neighbours.set(atom.id, list);
    // Labels that could not be expanded stay single atoms with no hydrogens.
    g.hydrogens.set(atom.id, editor.getLabel(atom.id) !== undefined ? 0 : implicitHydrogens(atom.element.symbol, atom.charge, sum));
  }
  return g;
}

function hydrogenNode(parent: number): Node {
  return { atom: H_IMPLICIT, z: 1, mass: 1, leaf: true, parent, path: new Set() };
}

/** Substituents of a digraph node (its children, away from the stereocentre). */
function children(g: Graph, node: Node): Node[] {
  if (node.leaf) return [];
  const out: Node[] = [];
  const path = new Set(node.path).add(node.atom);
  let cameBack = false;
  for (const { id, order } of g.neighbours.get(node.atom) ?? []) {
    const dup = (a: number): Node => ({ atom: a, z: g.z.get(a)!, mass: g.mass.get(a)!, leaf: true, parent: node.atom, path });
    if (id === node.parent && !cameBack) {
      // The bond back to the parent: its extra orders become duplicates of the parent.
      cameBack = true;
      for (let k = 1; k < order; k++) out.push(dup(id));
      continue;
    }
    if (path.has(id)) out.push(dup(id)); // ring closure
    else out.push({ atom: id, z: g.z.get(id)!, mass: g.mass.get(id)!, leaf: false, parent: node.atom, path });
    for (let k = 1; k < order; k++) out.push(dup(id));
  }
  for (let k = 0; k < (g.hydrogens.get(node.atom) ?? 0); k++) out.push(hydrogenNode(node.atom));
  return out;
}

type Key = (n: Node) => number;
const byZ: Key = (n) => n.z;
const byMass: Key = (n) => n.mass;

/** Compare two lists sorted high to low; the shorter one is padded with phantom atoms (0). */
function compareLists(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (Math.abs(d) > 1e-9) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * Compare two branches sphere by sphere: +1 if `a` ranks higher, -1 if lower, 0 if no difference was found.
 * Within a sphere the substituent sets are compared in order of their parents' rank.
 */
function compareBranches(g: Graph, a: Node, b: Node, key: Key): number {
  let groupsA: Node[][] = [[a]];
  let groupsB: Node[][] = [[b]];
  let budget = NODE_BUDGET;
  for (let sphere = 0; sphere < MAX_SPHERES; sphere++) {
    const nA = groupsA.length;
    const nB = groupsB.length;
    for (let i = 0; i < Math.max(nA, nB); i++) {
      const c = compareLists((groupsA[i] ?? []).map(key), (groupsB[i] ?? []).map(key));
      if (c !== 0) return c;
    }
    const next = (groups: Node[][]): Node[][] => {
      const out: Node[][] = [];
      for (const group of groups) {
        for (const node of group) {
          const kids = children(g, node).sort((x, y) => key(y) - key(x));
          budget -= kids.length;
          out.push(kids);
        }
      }
      return out;
    };
    groupsA = next(groupsA);
    groupsB = next(groupsB);
    if (budget < 0) return 0;
    if (groupsA.every((x) => x.length === 0) && groupsB.every((x) => x.length === 0)) return 0;
  }
  return 0;
}

function rankCompare(g: Graph, a: Node, b: Node): number {
  return compareBranches(g, a, b, byZ) || compareBranches(g, a, b, byMass);
}

/**
 * Substituents of a possible stereocentre in CIP order, highest first (atom ids; H_IMPLICIT for an
 * implicit hydrogen), or null when the atom is not a tetrahedral centre with four different substituents.
 */
function rankedSubstituents(g: Graph, centre: number): number[] | null {
  const nbrs = g.neighbours.get(centre) ?? [];
  const h = g.hydrogens.get(centre) ?? 0;
  if (nbrs.some((n) => n.order !== 1) || h > 1 || nbrs.length + h !== 4) return null;
  const roots: Node[] = nbrs.map((n) => ({
    atom: n.id,
    z: g.z.get(n.id)!,
    mass: g.mass.get(n.id)!,
    leaf: false,
    parent: centre,
    path: new Set([centre]),
  }));
  if (h === 1) roots.push(hydrogenNode(centre));
  roots.sort((x, y) => rankCompare(g, y, x));
  for (let i = 0; i + 1 < roots.length; i++) if (rankCompare(g, roots[i], roots[i + 1]) === 0) return null;
  return roots.map((r) => r.atom);
}

/** Cached per drawing: priorities depend only on atoms, isotopes, charges and bonds, not on coordinates. */
const cache = new WeakMap<Editor, { key: string; ranks: Map<number, number[] | null>; graph: Graph }>();

function topologyKey(editor: Editor): string {
  const doc = editor.getDocument();
  return JSON.stringify([
    doc.atoms.map((a) => [a.id, a.symbol, a.charge, a.isotope ?? 0, a.label ?? '']),
    doc.bonds.map((b) => [b.a, b.b, b.type]),
  ]);
}

function analysis(editor: Editor): { ranks: Map<number, number[] | null>; graph: Graph } {
  const key = topologyKey(editor);
  const hit = cache.get(editor);
  if (hit && hit.key === key) return hit;
  // Text labels (NO2, OMe, COOH...) are ranked as the groups they stand for: expand them on a copy.
  // The labelled atom keeps its id there, so the ranking maps straight back onto this drawing.
  let source = editor;
  if (editor.getMolecule().getAtoms().some((atom) => editor.getLabel(atom.id) !== undefined)) {
    source = new Editor(editor.bondLength);
    source.loadDocument(editor.getDocument());
    source.clearSelection();
    source.expandLabels();
  }
  const graph = buildGraph(source);
  const entry = { key, ranks: new Map<number, number[] | null>(), graph };
  cache.set(editor, entry);
  return entry;
}

function ranksFor(editor: Editor, centre: number): number[] | null {
  const a = analysis(editor);
  if (!a.ranks.has(centre)) a.ranks.set(centre, a.graph.z.has(centre) ? rankedSubstituents(a.graph, centre) : null);
  return a.ranks.get(centre)!;
}

/** Whether the atom is a tetrahedral stereocentre by CIP rules 1–2 (four different substituents). */
export function isCipStereocentre(editor: Editor, atomId: number): boolean {
  return ranksFor(editor, atomId) !== null;
}

/**
 * R or S of a stereocentre as drawn (wedges and hashes from it), or null when it is not a stereocentre,
 * has no wedge/hash, or the drawing does not define the configuration.
 */
export function cipLabel(editor: Editor, atomId: number): CipLabel | null {
  const defining = editor
    .stereoBondsAt(atomId)
    .some((b) => b.chirality === BondChirality.WEDGE || b.chirality === BondChirality.HASH);
  if (!defining) return null;
  const ranked = ranksFor(editor, atomId);
  if (!ranked) return null;
  const dirs = ranked.filter((id) => id !== H_IMPLICIT).map((id) => editor.stereoVector(atomId, id));
  if (dirs.length === 3) {
    // The implicit hydrogen (always the lowest priority) points away from the other three.
    const s = [0, 1, 2].map((k) => -(dirs[0][k] + dirs[1][k] + dirs[2][k]));
    const len = Math.hypot(s[0], s[1], s[2]);
    if (len < 1e-3) return null;
    dirs.push([s[0] / len, s[1] / len, s[2] / len]);
  }
  // Neighbours in priority order; the sign of the volume they span gives the handedness
  // (canvas y points down, wedges toward the viewer): negative is clockwise, R.
  const sign = stereoHandedness(dirs);
  return sign === 0 ? null : sign < 0 ? 'R' : 'S';
}

/** R/S of every stereocentre whose configuration the drawing defines. */
export function cipLabels(editor: Editor): Map<number, CipLabel> {
  const out = new Map<number, CipLabel>();
  const centres = new Set<number>();
  for (const bond of editor.getMolecule().getBonds()) {
    if (bond.chirality !== BondChirality.WEDGE && bond.chirality !== BondChirality.HASH) continue;
    const c = editor.getStereoCentre(bond.atomId1, bond.atomId2);
    if (c !== undefined) centres.add(c);
  }
  for (const c of centres) {
    const label = cipLabel(editor, c);
    if (label) out.set(c, label);
  }
  return out;
}
