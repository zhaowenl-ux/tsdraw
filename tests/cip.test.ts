import { describe, it, expect } from 'vitest';
import { Editor } from '../src/app/editor';
import { cipLabel, cipLabels, isCipStereocentre } from '../src/app/cip';
import { parseSmiles } from '../src/app/import';

/** Drawing of a SMILES (wedges/hashes from @/@@). */
function draw(smiles: string): Editor {
  const ed = new Editor(30);
  ed.loadDocument({ format: 'tsdraw-document', version: 1, name: 't', ...parseSmiles(smiles, 30) });
  return ed;
}
const labels = (smiles: string) => [...cipLabels(draw(smiles)).values()].join('');

describe('CIP R/S', () => {
  it('reads R/S from wedges for known molecules', () => {
    expect(labels('C[C@@H](C(=O)O)N')).toBe('S'); // L-alanine
    expect(labels('C[C@H](C(=O)O)N')).toBe('R'); // D-alanine
    expect(labels('CC[C@@H](C)O')).toBe('R'); // (R)-butan-2-ol
    expect(labels('CC[C@H](C)O')).toBe('S');
    expect(labels('C([C@@H](C=O)O)O')).toBe('S'); // L-glyceraldehyde
    expect(labels('F[C@](Cl)(Br)I')).toBe('S');
    expect(labels('C1CC[C@H](CC1)[C@@H](C)O').length).toBe(1);
  });

  it('uses duplicate atoms and isotopes', () => {
    // CH(OH)(CHO)(CH2OH): CHO (O,O,H) outranks CH2OH (O,H,H).
    expect(labels('OC[C@@H](O)C=O')).toMatch(/^[RS]$/);
    const ed = draw('[2H]C([1H])O'); // CHD(OH)… not a centre: two hydrogens differ only by mass, but it is CH2DOH-like
    expect(cipLabels(ed).size).toBe(0);
  });

  it('knows which atoms are stereocentres', () => {
    const ed = draw('CC(C)O'); // propan-2-ol: two methyls
    for (const a of ed.getMolecule().getAtoms()) expect(isCipStereocentre(ed, a.id)).toBe(false);
    const b = draw('CCC(C)O');
    expect(b.getMolecule().getAtoms().filter((a) => isCipStereocentre(b, a.id)).length).toBe(1);
  });

  it('sets R or S by adding or inverting a wedge, in one undo step', () => {
    const ed = draw('CCC(C)O');
    const centre = ed.getMolecule().getAtoms().find((a) => isCipStereocentre(ed, a.id))!.id;
    expect(cipLabel(ed, centre)).toBeNull();
    const depth = ed.undoDepth();
    expect(ed.setAtomConfiguration(centre, 'R', cipLabel)).toBe(true);
    expect(cipLabel(ed, centre)).toBe('R');
    expect(ed.undoDepth()).toBe(depth + 1);
    expect(ed.setAtomConfiguration(centre, 'S', cipLabel)).toBe(true);
    expect(cipLabel(ed, centre)).toBe('S');
    expect(ed.setAtomConfiguration(centre, null, cipLabel)).toBe(true);
    expect(cipLabel(ed, centre)).toBeNull();
    ed.undo();
    expect(cipLabel(ed, centre)).toBe('S');
  });

  it('ranks text labels as the groups they stand for', () => {
    // OH > CF3 > CH3 > H. Drawn in full, then with the CF3 as a text label: same descriptor.
    const ed = draw('C[C@@H](O)C(F)(F)F');
    const [before] = [...cipLabels(ed)];
    const fluorines = ed.getMolecule().getAtoms().filter((a) => a.element.symbol === 'F').map((a) => a.id);
    const cf3 = ed.getMolecule().getConnectedAtoms(fluorines[0])[0].id;
    for (const f of fluorines) ed.deleteAtom(f);
    ed.setAtomText(cf3, 'CF3');
    expect(cipLabel(ed, before[0])).toBe(before[1]);
  });
});
