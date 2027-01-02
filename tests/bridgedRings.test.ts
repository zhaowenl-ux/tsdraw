import { describe, it, expect } from 'vitest';
import { Editor } from '../src/app/editor';
import { parseSmiles } from '../src/app/import';
import { cipLabels } from '../src/app/cip';
import { CoordinateGenerator } from '../src/draw/CoordinateGenerator';
import { DrawingConfig } from '../src/draw/DrawingConfig';

const L = 30;
const ADAMANTANE = 'C1C2CC3CC1CC(C2)C3';
const COCAINE = 'COC(=O)[C@H]1[C@@H](OC(=O)c2ccccc2)C[C@@H]2CC[C@H]1N2C';
const MORPHINE = 'CN1CC[C@]23c4c5ccc(O)c4O[C@H]2[C@@H](O)C=C[C@H]3[C@H]1C5';
const QUININE = 'C=C[C@H]1CN2CC[C@H]1C[C@H]2[C@H](O)c1ccnc2ccc(OC)cc12';
const PACLITAXEL =
  'CC(=O)O[C@H]1C(=O)[C@@]2(C)[C@H]([C@H](OC(=O)c3ccccc3)[C@]3(O)C[C@H](OC(=O)[C@H](O)[C@@H](NC(=O)c4ccccc4)c4ccccc4)C(C)=C1C3(C)C)[C@]1(OC(C)=O)CO[C@@H]1C[C@@H]2O';
const VINBLASTINE =
  'CC[C@]1(O)C[C@@H]2CN(CCc3c([nH]c4ccccc34)[C@@](C(=O)OC)(c3cc4c(cc3OC)N(C)[C@H]3[C@@](O)(C(=O)OC)[C@H](OC(C)=O)[C@]5(CC)C=CCN6CC[C@]43[C@@H]65)C2)C1';

type Drawing = ReturnType<typeof parseSmiles>;
const read = (smiles: string): Drawing => parseSmiles(smiles, L);

/** Crossed bonds, and how close atoms come to each other and to bonds that are not theirs (x bond length). */
function measure({ atoms, bonds }: Drawing) {
  const at = new Map(atoms.map((a) => [a.id, a]));
  const lengths = bonds.map((b) => Math.hypot(at.get(b.a)!.x - at.get(b.b)!.x, at.get(b.a)!.y - at.get(b.b)!.y) / L);
  let [closest, offBond, crossed] = [Infinity, Infinity, 0];
  for (const a of atoms) {
    for (const b of atoms) if (a.id < b.id) closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y) / L);
    for (const bond of bonds) {
      if (bond.a === a.id || bond.b === a.id) continue;
      const [p, q] = [at.get(bond.a)!, at.get(bond.b)!];
      const t = ((a.x - p.x) * (q.x - p.x) + (a.y - p.y) * (q.y - p.y)) / ((q.x - p.x) ** 2 + (q.y - p.y) ** 2);
      if (t < 0 || t > 1) continue;
      offBond = Math.min(offBond, Math.hypot(a.x - p.x - t * (q.x - p.x), a.y - p.y - t * (q.y - p.y)) / L);
    }
  }
  const side = (p: number, q: number, r: number) => {
    const [a, b, c] = [p, q, r].map((id) => at.get(id)!);
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  };
  bonds.forEach((p, i) =>
    bonds.slice(i + 1).forEach((q) => {
      if ([q.a, q.b].some((id) => id === p.a || id === p.b)) return;
      if (side(p.a, p.b, q.a) * side(p.a, p.b, q.b) < 0 && side(q.a, q.b, p.a) * side(q.a, q.b, p.b) < 0) crossed++;
    })
  );
  return { crossed, closest, offBond, shortest: Math.min(...lengths), longest: Math.max(...lengths) };
}

describe('bridged rings and cages', () => {
  // Crossed bonds that a flat drawing of the molecule may have.
  const cases: Array<[string, string, number]> = [
    ['norbornane', 'C1CC2CCC1C2', 0],
    ['bicyclo[1.1.1]pentane', 'C1C2CC1C2', 0],
    ['cubane', 'C12C3C4C1C1C2C3C41', 0],
    ['dodecahedrane', 'C12C3C4C5C1C1C6C2C2C3C3C4C4C5C1C1C6C2C3C41', 0],
    ['adamantane', ADAMANTANE, 1],
    ['hexamethylenetetramine', 'C1N2CN3CN1CN(C2)C3', 1],
    ['triptycene', 'c1ccc2c(c1)C1c3ccccc3C2c2ccccc21', 1],
    ['cocaine', COCAINE, 0],
    ['quinine', QUININE, 0],
    ['morphine', MORPHINE, 1],
    ['paclitaxel', PACLITAXEL, 0],
    ['vinblastine, a cage beside a large ring', VINBLASTINE, 0],
  ];
  for (const [name, smiles, crossings] of cases) {
    it(`${name}: at most ${crossings} crossed bonds, and no atom on another atom or bond`, () => {
      const m = measure(read(smiles));
      expect(m.crossed).toBeLessThanOrEqual(crossings);
      expect(m.closest).toBeGreaterThan(0.5);
      expect(m.offBond).toBeGreaterThan(0.15);
    });
  }

  it('the benzene ring of morphine stays a regular hexagon', () => {
    const { atoms } = read(MORPHINE);
    const ring = [6, 7, 8, 9, 10, 12].map((id) => atoms[id - 1]);
    const [cx, cy] = [ring.reduce((s, a) => s + a.x, 0) / 6, ring.reduce((s, a) => s + a.y, 0) / 6];
    for (const a of ring) expect(Math.abs(Math.hypot(a.x - cx, a.y - cy) / L - 1)).toBeLessThan(0.12);
  });

  it('clean up keeps R and S', () => {
    const generator = new CoordinateGenerator(new DrawingConfig({ bondLength: L }));
    for (const smiles of [COCAINE, MORPHINE, QUININE, PACLITAXEL]) {
      const ed = new Editor(L);
      ed.loadDocument({ format: 'tsdraw-document', version: 1, name: 't', ...read(smiles) });
      const before = [...cipLabels(ed)];
      ed.relayout(generator);
      expect(before.length).toBeGreaterThan(3);
      expect([...cipLabels(ed)]).toEqual(before);
    }
  });

  it('is drawn the same way every time', () => {
    expect(read(COCAINE).atoms).toEqual(read(COCAINE).atoms);
  });
});

describe('fused rings that close on themselves', () => {
  const cases: Array<[string, string]> = [
    ['ovalene', 'c1cc2ccc3cc4ccc5ccc6ccc7cc8ccc1c1c2c3c2c4c5c6c7c2c81'],
    ['dibenzo[a,l]pyrene', 'c1ccc2c(c1)cc1ccc3cccc4c5ccccc5c2c1c34'],
  ];
  for (const [name, smiles] of cases) {
    it(`${name} is made of regular hexagons`, () => {
      const m = measure(read(smiles));
      expect(m.crossed).toBe(0);
      expect(m.shortest).toBeGreaterThan(0.93);
      expect(m.longest).toBeLessThan(1.07);
      expect(m.closest).toBeGreaterThan(0.9);
    });
  }
});
