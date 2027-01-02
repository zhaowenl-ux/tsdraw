import { describe, it, expect } from 'vitest';
import { Editor } from '../src/app/editor';
import { parseSmiles } from '../src/app/import';
import { fillBetween, ringBend } from '../src/app/ringFit';
import { regularPolygon } from '../src/app/geometry';
import { Point2D } from '../src/draw/Point2D';

const BL = 30;
const P = (x: number, y: number) => new Point2D(x, y);

/** A pasted structure; atoms can be named by their place in the SMILES (0, 1, ...). */
function pasted(smiles: string): { ed: Editor; id: (k: number) => number; at: (k: number) => Point2D } {
  const ed = new Editor(BL);
  const ids = ed.insertDocument(parseSmiles(smiles, BL), P(300, 300));
  ed.clearSelection();
  return { ed, id: (k) => ids[k], at: (k) => ed.getPosition(ids[k])! };
}
const middle = (a: Point2D, b: Point2D) => P((a.x + b.x) / 2, (a.y + b.y) / 2);
const ring = (size: number, ringKind: 'single' | 'aromatic' = 'single') => ({ kind: 'ring' as const, size, ringKind });

/** Rings of `size` atoms that contain an atom drawn since `before`, as lists of positions. */
function newRings(ed: Editor, before: Set<number>, size: number): Point2D[][] {
  const mol = ed.getMolecule();
  const found = new Map<string, number[]>();
  const walk = (path: number[]): void => {
    for (const { id } of mol.getConnectedAtoms(path[path.length - 1])) {
      if (path.length === size && id === path[0]) found.set([...path].sort((a, b) => a - b).join(), [...path]);
      if (path.length < size && !path.includes(id)) walk([...path, id]);
    }
  };
  for (const id of ed.atomIds()) if (!before.has(id)) walk([id]);
  return [...found.values()].map((r) => r.map((id) => ed.getPosition(id)!));
}
function expectRegular(corners: Point2D[], what: string, side = BL): void {
  const n = corners.length;
  const centre = P(corners.reduce((s, p) => s + p.x, 0) / n, corners.reduce((s, p) => s + p.y, 0) / n);
  corners.forEach((p, i) => {
    expect(p.distanceTo(corners[(i + 1) % n]), `${what}: side ${i}`).toBeCloseTo(side, 4);
    expect(p.distanceTo(centre), `${what}: corner ${i}`).toBeCloseTo(side / (2 * Math.sin(Math.PI / n)), 4);
  });
}

describe('a ring attached to a structure keeps its shape', () => {
  it('placed in free space so that a corner lands beside an atom, not exactly on it', () => {
    for (const size of [3, 4, 5, 6, 7, 8]) {
      const { ed, at, id } = pasted('CCO');
      const before = ed.atomIds();
      const end = at(0);
      // The top corner of the ring would be 6 px beside the atom.
      const radius = BL / (2 * Math.sin(Math.PI / size));
      const click = P(end.x - 5, end.y + radius + 3);
      if (ed.hitAtom(click) !== undefined || ed.hitBond(click)) continue;
      const preview = ed.ringPreview(click, size);
      ed.applyTool(ring(size), click);
      const rings = newRings(ed, before, size);
      expect(rings.length).toBe(1);
      expectRegular(rings[0], `${size}-ring`);
      expect(ed.getPosition(id(0))!.distanceTo(end)).toBeLessThan(1e-9);
      // The preview showed the ring where it went.
      for (const v of preview) expect(Math.min(...rings[0].map((q) => q.distanceTo(v)))).toBeLessThan(1e-6);
    }
  });

  it('fused beside a side group, which becomes part of the ring (toluene, ethylbenzene)', () => {
    for (const [smiles, a, b, atoms] of [['Cc1ccccc1', 1, 2, 7], ['CCc1ccccc1', 2, 3, 8]] as const) {
      for (const size of [5, 6, 7]) {
        const { ed, at } = pasted(smiles);
        const before = ed.atomIds();
        const benzene = [...before].slice(-6).map((k) => ed.getPosition(k)!);
        ed.applyTool(ring(size), middle(at(a), at(b)));
        const rings = newRings(ed, before, size);
        expect(rings.length).toBe(1);
        expectRegular(rings[0], `${smiles} + ${size}`);
        // (The end of the ethyl group may lie on the next corner and join the ring too.)
        expect([3, atoms - 4]).toContain(atoms + size - ed.atomCount());
        // The benzene ring did not move.
        [...before].slice(-6).forEach((k, i) => expect(ed.getPosition(k)!.distanceTo(benzene[i])).toBeLessThan(1e-9));
        ed.undo();
        expect(ed.atomCount()).toBe(atoms);
      }
    }
  });

  it('fused between two side groups goes outside the ring that is there (o-xylene)', () => {
    for (const size of [5, 6, 7, 8]) {
      const { ed, at } = pasted('Cc1ccccc1C');
      const before = ed.atomIds();
      ed.applyTool(ring(size), middle(at(1), at(6)));
      const rings = newRings(ed, before, size);
      expect(rings.length).toBe(1);
      expectRegular(rings[0], `o-xylene + ${size}`);
      expect(ed.atomCount()).toBe(8 + size - 4);
    }
  });

  it('fused onto a bond that is not of standard length: the ring has the size of that bond', () => {
    for (const length of [22, 38]) {
      const ed = new Editor(BL);
      const atoms = [0, 1].map((k) => ({ id: k + 1, symbol: 'C', charge: 0, x: 100 + k * length, y: 100 }));
      ed.loadDocument({ format: 'tsdraw-document', version: 1, name: 't', atoms, bonds: [{ a: 1, b: 2, type: 1, chirality: 0, stereoCentre: null }] });
      const before = ed.atomIds();
      ed.applyTool(ring(6), P(100 + length / 2, 100));
      expectRegular(newRings(ed, before, 6)[0], `bond of ${length}`, length);
    }
  });

  it('closed between two rings (acenaphthene from naphthalene): the rings stay, the new sides are even', () => {
    const { ed, at } = pasted('c1ccc2ccccc2c1');
    const before = ed.atomIds();
    const old = new Map([...before].map((k) => [k, ed.getPosition(k)!]));
    ed.applyTool(ring(5), middle(at(3), at(4)));
    expect(ed.atomCount()).toBe(12);
    old.forEach((p, k) => expect(ed.getPosition(k)!.distanceTo(p)).toBeLessThan(1e-9));
    const [corners] = newRings(ed, before, 5);
    corners.forEach((p, i) => expect(p.distanceTo(corners[(i + 1) % 5])).toBeCloseTo(BL, 1));
  });

  it('turned by hand until it lands beside another atom, then released', () => {
    // Butane-like chain: a ring held at one end is turned so that a corner comes near the other molecule's atom.
    const ed = new Editor(BL);
    const bond = { type: 1, chirality: 0, stereoCentre: null };
    const atom = (id: number, x: number, y: number) => ({ id, symbol: 'C', charge: 0, x, y });
    ed.loadDocument({
      format: 'tsdraw-document', version: 1, name: 't',
      atoms: [atom(1, 100, 100), atom(2, 130, 100), atom(3, 193, 104), atom(4, 223, 104)],
      bonds: [{ a: 1, b: 2, ...bond }, { a: 3, b: 4, ...bond }],
    });
    const before = ed.atomIds();
    ed.placeRingAtAtom(2, 6, 'single');
    const piece = ed.attachedPiece(before, 2)!;
    ed.swingAtoms(piece, 2, P(230, 100)); // the far corner is now at (190, 100), 5 px from atom 3
    expect([...ed.pieceContacts(piece, 2).values()]).toEqual([3]);
    ed.settlePiece(piece, 2);
    expect(ed.atomCount()).toBe(8);
    const [corners] = newRings(ed, before, 6);
    expectRegular(corners, 'settled');
    expect(ed.getPosition(2)!.distanceTo(P(130, 100))).toBeLessThan(1e-9);
  });

  it('goes to the side of a cage where it fits, without tying atoms of the structure together', () => {
    const cases: Array<[string, string, number, number[]]> = [
      ['pinene, bond', 'CC1=CCC2CC1C2(C)C', 5, [4, 5]],
      ['pinene, atom', 'CC1=CCC2CC1C2(C)C', 5, [5]],
      ['tricyclohexane, bond', 'C1CC2C3C(C1)C23', 6, [4, 6]],
      ['cage, bond', 'C1C2CC3C1C1CC2CC3C1', 6, [1, 7]],
    ];
    for (const [name, smiles, size, on] of cases) {
      const { ed, id, at } = pasted(smiles);
      const old = new Map([...ed.atomIds()].map((k) => [k, ed.getPosition(k)!]));
      const bonded = (a: number, b: number) => Boolean(ed.getMolecule().getBond(a, b));
      const before = new Set([...old.keys()].flatMap((a) => [...old.keys()].filter((b) => a < b && bonded(a, b)).map((b) => `${a}-${b}`)));
      const click = on.length === 2 ? middle(at(on[0]), at(on[1])) : at(on[0]);
      const corners = ed.ringPreview(click, size);
      expect(ringBend(corners), name).toBeLessThan(Math.PI / 12);
      ed.applyTool(ring(size), click);
      expect(ed.getMolecule().hasAtom(id(on[0]))).toBe(true);
      expect(ed.atomCount(), name).toBeGreaterThan(old.size);
      for (const a of old.keys()) for (const b of old.keys()) if (a < b && bonded(a, b)) expect(before.has(`${a}-${b}`), `${name}: ${a}-${b}`).toBe(true);
    }
  });
});

describe('a ring attached where an H is drawn', () => {
  it('takes the place of the H instead of running through it', () => {
    const { ed, at } = pasted('C1CC[C@@H]2CCCC[C@H]2C1'); // trans-decalin, an H on each fusion atom
    expect(ed.getMolecule().getAtoms().filter((a) => a.element.symbol === 'H').length).toBe(2);
    ed.applyTool(ring(3), middle(at(3), at(8)));
    const mol = ed.getMolecule();
    for (const a of mol.getAtoms().filter((x) => x.element.symbol === 'H')) expect(mol.getConnectedAtoms(a.id).length).toBe(1);
    expect(ed.valenceProblems().size).toBe(0);
  });
});

describe('fillBetween', () => {
  it('leaves a regular ring as it is', () => {
    const hexagon = regularPolygon(6, P(0, 0), BL);
    const out = fillBetween(hexagon, new Map([0, 1, 2].map((i) => [i, hexagon[i]])), BL);
    out.forEach((p, i) => expect(p.distanceTo(hexagon[i])).toBeLessThan(1e-3));
    const back = [...hexagon].reverse();
    fillBetween(back, new Map([0, 1, 2].map((i) => [i, back[i]])), BL).forEach((p, i) => expect(p.distanceTo(back[i])).toBeLessThan(1e-3));
  });
});
