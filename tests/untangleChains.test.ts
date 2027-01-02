import { describe, expect, it } from 'vitest';
import { parseSmiles } from '../src/app/import';
import { Editor } from '../src/app/editor';
import { Point2D } from '../src/draw/Point2D';
import { CoordinateGenerator } from '../src/draw/CoordinateGenerator';
import { DrawingConfig } from '../src/draw/DrawingConfig';
import { toSmiles } from '../src/app/export';

const L = 30;

function draw(smiles: string): Editor {
  const ed = new Editor(L);
  ed.loadDocument({ format: 'tsdraw-document', version: 1, name: 't', ...parseSmiles(smiles, L) });
  return ed;
}

/** Crossed bonds, and pairs of atoms closer than half a bond length. */
function faults(ed: Editor): { crossed: number; collided: number } {
  const at = (id: number): Point2D => ed.getPosition(id)!;
  const bonds = ed.getMolecule().getBonds().map((b) => [b.atomId1, b.atomId2]);
  const side = (p: Point2D, q: Point2D, r: Point2D) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  let crossed = 0;
  bonds.forEach(([a, b], i) => {
    for (const [c, d] of bonds.slice(i + 1)) {
      if (a === c || a === d || b === c || b === d) continue;
      const [p, q, r, s] = [at(a), at(b), at(c), at(d)];
      if (side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0) crossed++;
    }
  });
  const atoms = ed.getMolecule().getAtoms().map((a) => at(a.id));
  const collided = atoms.reduce((n, p, i) => n + atoms.slice(i + 1).filter((q) => p.distanceTo(q) < L / 2).length, 0);
  return { crossed, collided };
}

const CLEAR = { crossed: 0, collided: 0 };
const crowded: Record<string, string> = {
  'docosahexaenoic acid, a chain that curls back': 'CC/C=C\\C/C=C\\C/C=C\\C/C=C\\C/C=C\\C/C=C\\CCC(=O)O',
  'cefixime, a side group held by a double bond':
    'C=CC1=C(C(=O)O)N2C(=O)[C@@H](NC(=O)/C(=N\\OCC(=O)O)c3csc(N)n3)[C@H]2SC1',
  'inositol nicotinate, six groups on one ring':
    'O=C(OC1C(OC(=O)c2cccnc2)C(OC(=O)c2cccnc2)C(OC(=O)c2cccnc2)C(OC(=O)c2cccnc2)C1OC(=O)c1cccnc1)c1cccnc1',
  'perfluorotributylamine, crowded chains':
    'FC(F)(F)C(F)(F)C(F)(F)C(F)(F)N(C(F)(F)C(F)(F)C(F)(F)C(F)(F)F)C(F)(F)C(F)(F)C(F)(F)C(F)(F)F',
  'bradykinin, a peptide':
    'N[C@@H](CCCN=C(N)N)C(=O)N1CCC[C@H]1C(=O)N1CCC[C@H]1C(=O)NCC(=O)N[C@@H](Cc1ccccc1)C(=O)N[C@@H](CO)C(=O)N1CCC[C@H]1C(=O)N[C@@H](Cc1ccccc1)C(=O)N[C@@H](CCCN=C(N)N)C(=O)O',
  'two tetrabutylammonium ions': 'CCCC[N+](CCCC)(CCCC)CCCC.CCCC[N+](CCCC)(CCCC)CCCC',
};

describe('side chains that would cross or collide', () => {
  for (const [name, smiles] of Object.entries(crowded)) {
    it(`draws ${name}`, () => expect(faults(draw(smiles))).toEqual(CLEAR));
  }

  it('draws a ring fused to a ring at the end of a chain next to it, not on top of it', () => {
    const ed = draw('OC(=O)CNC(=O)CNC(=O)C(Cc1c[nH]c2ccccc12)NC(=O)C(Cc1c[nH]c2ccccc12)NC(=O)CN');
    expect(faults(ed)).toEqual(CLEAR);
  });

  it('draws the same molecule the same way every time', () => {
    const points = () => {
      const ed = draw(crowded['inositol nicotinate, six groups on one ring']);
      return ed.getMolecule().getAtoms().map((a) => [ed.getPosition(a.id)!.x, ed.getPosition(a.id)!.y]);
    };
    expect(points()).toEqual(points());
  });

  it('keeps cis, trans and stereocentres on clean up, and stays clear', () => {
    for (const smiles of Object.values(crowded)) {
      const ed = draw(smiles);
      const before = toSmiles(ed).text;
      ed.relayout(new CoordinateGenerator(new DrawingConfig({ bondLength: L })));
      expect(toSmiles(ed).text).toBe(before);
      expect(faults(ed)).toEqual(CLEAR);
    }
  });
});
