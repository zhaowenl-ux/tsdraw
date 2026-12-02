import { describe, it, expect } from 'vitest';
import { periodicTable } from '../src/core/Element';
import { Atom } from '../src/core/Atom';
import { BondChirality, BondType } from '../src/core/Bond';
import { Editor } from '../src/app/editor';
import { toMolfile, toSmiles } from '../src/app/export';
import { parseMolecule, parseMolfile, parseSmiles } from '../src/app/import';
import { Point2D } from '../src/draw/Point2D';

function draw(smiles: string): Editor {
  const ed = new Editor(30);
  ed.loadDocument({ format: 'tsdraw-document', version: 1, name: 't', ...parseSmiles(smiles, 30) });
  return ed;
}

describe('Element isotopes', () => {
  it('lists natural and labelling isotopes', () => {
    const c = periodicTable.getBySymbol('C')!;
    expect(c.isotopes.map((i) => i.massNumber)).toEqual([11, 12, 13, 14]);
    expect(c.getMostAbundantIsotope()!.massNumber).toBe(12);
    expect(c.getIsotope(13)!.abundance).toBeCloseTo(1.06, 2);
    expect(periodicTable.getBySymbol('H')!.isotopes.map((i) => i.massNumber)).toEqual([1, 2, 3]);
    expect(periodicTable.getBySymbol('F')!.isKnownIsotope(18)).toBe(true);
    // Every element has at least one isotope.
    for (const e of periodicTable.getAllElements()) expect(e.isotopes.length).toBeGreaterThan(0);
  });
});

describe('Atom isotope and stereo group', () => {
  it('stores isotope, mass and stereo group, and clones them', () => {
    const atom = new Atom(1, periodicTable.getBySymbol('C')!);
    expect(atom.isotope).toBe(0);
    atom.setIsotope(13);
    expect(atom.getMass()).toBeCloseTo(13.00335, 4);
    expect(() => atom.setIsotope(3)).toThrow();
    atom.setStereoGroup({ kind: 'and', group: 2 });
    const copy = atom.clone();
    expect(copy.isotope).toBe(13);
    expect(copy.stereoGroup).toEqual({ kind: 'and', group: 2 });
    expect(atom.toJSON().isotope).toBe(13);
  });
});

describe('editor: atom and bond properties', () => {
  it('sets charge, isotope and stereo group, undoably, and keeps them in documents', () => {
    const ed = draw('CCO');
    const o = ed.getMolecule().getAtoms().find((a) => a.element.symbol === 'O')!.id;
    expect(ed.setAtomCharge(o, -1)).toBe(true);
    expect(ed.setAtomIsotope(o, 18)).toBe(true);
    expect(ed.setAtomIsotope(o, 4)).toBe(false); // smaller than Z
    expect(ed.setAtomStereoGroup(o, { kind: 'or', group: 1 })).toBe(true);
    const doc = ed.getDocument();
    const copy = new Editor(30);
    copy.loadDocument(doc);
    const atom = copy.getMolecule().getAtom(o)!;
    expect([atom.charge, atom.isotope, atom.stereoGroup]).toEqual([-1, 18, { kind: 'or', group: 1 }]);
    ed.undo();
    ed.undo();
    expect(ed.getMolecule().getAtom(o)!.isotope).toBe(0);
    expect(ed.getMolecule().getAtom(o)!.charge).toBe(-1);
  });

  it('changes bond order and stereo style', () => {
    const ed = draw('CC(C)O');
    const bond = ed.getMolecule().getBonds()[0];
    const [a, b] = [bond.atomId1, bond.atomId2];
    expect(ed.setBondStereo(a, b, BondChirality.WEDGE)).toBe(true);
    const centre = ed.getStereoCentre(a, b)!;
    expect(ed.getMolecule().getBondsForAtom(centre).length).toBe(3); // the branched carbon, not the methyl
    expect(ed.flipBondStereo(a, b)).toBe(true);
    expect(ed.getStereoCentre(a, b)).not.toBe(centre);
    expect(ed.setBondOrder(a, b, BondType.DOUBLE)).toBe(true);
    expect(ed.getMolecule().getBond(a, b)!.chirality).toBe(BondChirality.NONE);
    expect(ed.setBondStereo(a, b, BondChirality.HASH)).toBe(false); // not on a double bond
    expect(ed.deleteBond(a, b)).toBe(true);
    expect(ed.getMolecule().getBond(a, b)).toBeUndefined();
  });
});

describe('isotopes and enhanced stereo in files', () => {
  it('round-trips isotopes through SMILES', () => {
    const ed = new Editor(30);
    ed.insertDocument(parseMolecule('[13CH3]C([2H])O', 30), new Point2D(300, 300));
    const smiles = toSmiles(ed).text;
    expect(smiles).toContain('[13CH3]');
    expect(smiles).toContain('[2H]');
  });

  it('writes and reads M  ISO in MOL files', () => {
    const ed = draw('[18F]c1ccccc1');
    const mol = toMolfile(ed).text;
    expect(mol).toMatch(/M {2}ISO {2}1 +\d+ +18/);
    const back = parseMolfile(mol, 30);
    expect(back.atoms.find((a) => a.symbol === 'F')!.isotope).toBe(18);
  });

  it('reads V3000 MASS and enhanced stereo collections', () => {
    const v3000 = [
      '', '  tsdraw', '', '  0  0  0     0  0            999 V3000',
      'M  V30 BEGIN CTAB',
      'M  V30 COUNTS 3 2 0 0 0',
      'M  V30 BEGIN ATOM',
      'M  V30 1 C 0 0 0 0 MASS=13',
      'M  V30 2 C 1.3 0.75 0 0',
      'M  V30 3 O 2.6 0 0 0',
      'M  V30 END ATOM',
      'M  V30 BEGIN BOND',
      'M  V30 1 1 1 2',
      'M  V30 2 1 2 3',
      'M  V30 END BOND',
      'M  V30 BEGIN COLLECTION',
      'M  V30 MDLV30/STERAC1 ATOMS=(1 2)',
      'M  V30 END COLLECTION',
      'M  V30 END CTAB',
      'M  END',
    ].join('\n');
    const doc = parseMolfile(v3000, 30);
    expect(doc.atoms[0].isotope).toBe(13);
    expect(doc.atoms[1].stereoGroup).toEqual({ kind: 'and', group: 1 });
  });
});
