import { describe, it, expect } from 'vitest';
import { Editor } from '../src/app/editor';
import { parseSmiles } from '../src/app/import';
import { toSmiles } from '../src/app/export';
import { CoordinateGenerator } from '../src/draw/CoordinateGenerator';
import { DrawingConfig } from '../src/draw/DrawingConfig';

const L = 30;
const DOTA = 'O=C(O)CN1CCN(CC(=O)O)CCN(CC(=O)O)CCN(CC(=O)O)CC1';
const PORPHINE = 'C1=CC2=CC3=CC=C(N3)C=C3C=CC(=N3)C=C3C=CC(=CC1=N2)N3';
const CRYPTAND = 'C1COCCOCCN2CCOCCOCCN1CCOCCOCC2';
const OXYTOCIN =
  'CC[C@H](C)[C@@H]1NC(=O)[C@H](Cc2ccc(O)cc2)NC(=O)[C@@H](N)CSSC[C@@H](C(=O)N2CCC[C@H]2C(=O)N[C@@H](CC(C)C)C(=O)NCC(N)=O)NC(=O)[C@H](CC(N)=O)NC(=O)[C@H](CCC(N)=O)NC1=O';
const SIROLIMUS =
  'CO[C@H]1C[C@@H]2CC[C@@H](C)[C@@](O)(O2)C(=O)C(=O)N2CCCC[C@H]2C(=O)O[C@H]([C@H](C)C[C@@H]2CC[C@@H](O)[C@H](OC)C2)CC(=O)[C@H](C)/C=C(\\C)[C@@H](O)[C@@H](OC)C(=O)[C@H](C)C[C@H](C)/C=C/C=C/C=C/1C';

interface Drawing {
  atoms: Array<{ id: number; x: number; y: number }>;
  bonds: Array<{ a: number; b: number; type: number }>;
}
const read = (smiles: string): Drawing => parseSmiles(smiles, L);

/** Bond lengths, the closest two atoms that are not bonded (both x bond length), and the number of crossed bonds. */
function measure({ atoms, bonds }: Drawing) {
  const at = new Map(atoms.map((a) => [a.id, a]));
  const distance = (a: number, b: number) => Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.y - at.get(b)!.y) / L;
  const lengths = bonds.map((b) => distance(b.a, b.b));
  let closest = Infinity;
  for (const a of atoms) {
    for (const b of atoms) {
      if (a.id < b.id && !bonds.some((x) => (x.a === a.id && x.b === b.id) || (x.a === b.id && x.b === a.id))) {
        closest = Math.min(closest, distance(a.id, b.id));
      }
    }
  }
  const side = (p: number, q: number, r: number) => {
    const [a, b, c] = [p, q, r].map((id) => at.get(id)!);
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  };
  let crossed = 0;
  bonds.forEach((p, i) =>
    bonds.slice(i + 1).forEach((q) => {
      if ([q.a, q.b].some((id) => id === p.a || id === p.b)) return;
      if (side(p.a, p.b, q.a) * side(p.a, p.b, q.b) < 0 && side(q.a, q.b, p.a) * side(q.a, q.b, p.b) < 0) crossed++;
    })
  );
  return { shortest: Math.min(...lengths), longest: Math.max(...lengths), closest, crossed };
}

/** Whether atoms p and q (numbered from 1 as written) are drawn on the same side of the bond a-b. */
function sameSide({ atoms }: Drawing, a: number, b: number, p: number, q: number): boolean {
  const [pa, pb, pp, pq] = [a, b, p, q].map((id) => atoms[id - 1]);
  const side = (r: { x: number; y: number }) => (pb.x - pa.x) * (r.y - pa.y) - (pb.y - pa.y) * (r.x - pa.x);
  return side(pp) * side(pq) > 0;
}

describe('rings of more than 8 atoms', () => {
  const cases: Array<[string, string]> = [
    ['DOTA', DOTA],
    ['18-crown-6', 'C1COCCOCCOCCOCCOCCO1'],
    ['porphine', PORPHINE],
    ['[2.2.2]cryptand', CRYPTAND],
    ['oxytocin', OXYTOCIN],
    ['sirolimus', SIROLIMUS],
    ['two rings on one atom', 'C1CCCCCCCCCCC12CCCCCCCCCCC2'],
    ['two rings joined by a bond', 'C1CCCCCCCCCCC1C1CCCCCCCCCCC1'],
  ];
  for (const [name, smiles] of cases) {
    it(`${name} is drawn open: even bonds, nothing crossed, no atoms on top of each other`, () => {
      const m = measure(read(smiles));
      expect(m.crossed).toBe(0);
      expect(m.shortest).toBeGreaterThan(0.85);
      expect(m.longest).toBeLessThan(1.15);
      expect(m.closest).toBeGreaterThan(0.8);
    });
  }

  it('the arms of DOTA point away from the ring', () => {
    const { atoms } = read(DOTA);
    const ring = [5, 6, 7, 8, 13, 14, 15, 20, 21, 22, 27, 28].map((id) => atoms[id - 1]);
    const cx = ring.reduce((s, a) => s + a.x, 0) / ring.length;
    const cy = ring.reduce((s, a) => s + a.y, 0) / ring.length;
    const fromCentre = (id: number) => Math.hypot(atoms[id - 1].x - cx, atoms[id - 1].y - cy);
    for (const [nitrogen, arm] of [[5, 4], [8, 9], [15, 16], [22, 23]]) {
      expect(fromCentre(arm)).toBeGreaterThan(fromCentre(nitrogen) + 0.5 * L);
    }
  });

  it('a ring of 8 atoms is still a regular octagon', () => {
    const { atoms } = read('C1CCCCCCC1');
    const cx = atoms.reduce((s, a) => s + a.x, 0) / 8;
    const cy = atoms.reduce((s, a) => s + a.y, 0) / 8;
    const radii = atoms.map((a) => Math.hypot(a.x - cx, a.y - cy));
    expect(Math.max(...radii) / Math.min(...radii)).toBeLessThan(1.02);
  });
});

describe('cis/trans in rings of more than 8 atoms', () => {
  it('is drawn as written, from 9 atoms up', () => {
    // The double bond is 5=6, between ring atoms 4 and 7.
    for (const rest of ['CCC', 'CCCC', 'CCCCCC', 'CCCCCCCCCC']) {
      expect(sameSide(read(`C1CCC/C=C/${rest}1`), 5, 6, 4, 7), `trans, ${rest}`).toBe(false);
      expect(sameSide(read(`C1CCC/C=C\\${rest}1`), 5, 6, 4, 7), `cis, ${rest}`).toBe(true);
    }
  });

  it('is read from a mark on the ring number, at either end', () => {
    // The double bond is the last one written, 11=12, between ring atoms 10 and 1.
    expect(sameSide(read('C1CCCCCCCCC/C=C/1'), 11, 12, 10, 1)).toBe(false);
    expect(sameSide(read('C1CCCCCCCCC/C=C\\1'), 11, 12, 10, 1)).toBe(true);
    expect(sameSide(read('C\\1CCCCCCCCC/C=C1'), 11, 12, 10, 1)).toBe(false);
    expect(sameSide(read('C/1CCCCCCCCC/C=C1'), 11, 12, 10, 1)).toBe(true);
  });

  it('survives clean up and SMILES export', () => {
    const generator = new CoordinateGenerator(new DrawingConfig({ bondLength: L }));
    for (const [smiles, trans] of [['C1CCCC/C=C/CCCCC1', true], ['C1CCCC/C=C\\CCCCC1', false]] as const) {
      const ed = new Editor(L);
      ed.loadDocument({ format: 'tsdraw-document', version: 1, name: 't', ...parseSmiles(smiles, L) });
      ed.relayout(generator);
      const again = read(toSmiles(ed).text);
      const double = again.bonds.find((b) => b.type === 2)!;
      const next = (id: number, not: number) => {
        const bond = again.bonds.find((b) => (b.a === id || b.b === id) && b.a !== not && b.b !== not)!;
        return bond.a === id ? bond.b : bond.a;
      };
      expect(toSmiles(ed).text).toMatch(/[/\\]/);
      expect(sameSide(again, double.a, double.b, next(double.a, double.b), next(double.b, double.a))).toBe(!trans);
    }
  });

  it('is not written for rings of up to 8 atoms, where it can only be cis', () => {
    const ed = new Editor(L);
    ed.loadDocument({ format: 'tsdraw-document', version: 1, name: 't', ...parseSmiles('C1CCCC=CCC1', L) });
    expect(toSmiles(ed).text).not.toMatch(/[/\\]/);
  });
});
