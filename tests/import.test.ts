import { describe, it, expect } from 'vitest';
import { Editor } from '../src/app/editor';
import { toMolfile, toSmiles } from '../src/app/export';
import { parseMolecule, parseMolfile, parseSmiles } from '../src/app/import';
import { Point2D } from '../src/draw/Point2D';
import { BondChirality, BondType } from '../src/core/Bond';
import { CoordinateGenerator } from '../src/draw/CoordinateGenerator';
import { DrawingConfig } from '../src/draw/DrawingConfig';
import { smallRings } from '../src/draw/OrganicLayout';
import { adjacencyOf } from '../src/app/stereoHydrogen';
import { pointInPolygon } from '../src/app/geometry';

/*
 * Paste was also checked against RDKit on 63 molecules (stereocentres, E/Z, tautomers like
 * imidazole, charged aromatics, explicit H, dummy atoms, %nn ring numbers), each pasted as SMILES,
 * V2000 and V3000 MOL file: every one came back as the same molecule.
 */

/** Paste text into an empty drawing and export it again as SMILES. */
function roundTrip(text: string): string {
  const ed = new Editor(30);
  ed.insertDocument(parseMolecule(text, 30), new Point2D(500, 300));
  return toSmiles(ed).text;
}

describe('paste SMILES', () => {
  it('reads chains, branches, rings, charges and pieces', () => {
    const doc = parseSmiles('CC(=O)[O-].[Na+]', 30);
    expect(doc.atoms.map((a) => a.symbol)).toEqual(['C', 'C', 'O', 'O', 'Na']);
    expect(doc.atoms.map((a) => a.charge)).toEqual([0, 0, 0, -1, 1]);
    expect(doc.bonds.map((b) => b.type)).toEqual([BondType.SINGLE, BondType.DOUBLE, BondType.SINGLE]);
    expect(roundTrip('C%10CC%10')).toBe('C1CC1');
  });

  it('turns aromatic SMILES into a Kekulé structure, keeping where the H sits', () => {
    expect(roundTrip('c1ccccc1')).toBe('C1=CC=CC=C1');
    expect(roundTrip('c1cc[nH]c1')).toBe('C1C=CNC=1');
    expect(roundTrip('Cc1nc[nH]c1')).toBe('CC1N=CNC=1'); // the H stays on the N it was written on
  });

  it('keeps @/@@ (as a wedge or hash) and / \\ through a paste', () => {
    expect(roundTrip('C[C@H](N)C(=O)O')).toBe('C[C@H](N)C(=O)O');
    expect(roundTrip('C[C@@H](N)C(=O)O')).toBe('C[C@@H](N)C(=O)O');
    expect(roundTrip('C/C=C/C')).toBe('C\\C=C\\C'); // E
    expect(roundTrip('C/C=C\\C')).toBe('C\\C=C/C'); // Z
  });

  it('gives a clean layout: every bond one bond length', () => {
    const doc = parseSmiles('CC(C)(C)OC(=O)N[C@@H](Cc1ccccc1)C(=O)O', 30);
    const at = new Map(doc.atoms.map((a) => [a.id, a]));
    for (const b of doc.bonds) {
      const p = at.get(b.a)!;
      const q = at.get(b.b)!;
      expect(Math.hypot(p.x - q.x, p.y - q.y) / 30).toBeGreaterThan(0.9);
      expect(Math.hypot(p.x - q.x, p.y - q.y) / 30).toBeLessThan(1.1);
    }
  });

  it('draws side groups outside six-membered rings', () => {
    const smiles = {
      cholesterol: 'CC(C)CCC[C@@H](C)[C@H]1CC[C@H]2[C@@H]3CC=C4C[C@@H](O)CC[C@]4(C)[C@H]3CC[C@]12C',
      decabromodiphenylEther: 'Brc1c(Br)c(Br)c(Oc2c(Br)c(Br)c(Br)c(Br)c2Br)c(Br)c1Br',
    };
    for (const [name, text] of Object.entries(smiles)) {
      const doc = parseSmiles(text, 30);
      const at = new Map(doc.atoms.map((a) => [a.id, a]));
      const adjacency = new Map<number, number[]>(doc.atoms.map((a) => [a.id, []]));
      for (const b of doc.bonds) {
        adjacency.get(b.a)!.push(b.b);
        adjacency.get(b.b)!.push(b.a);
      }
      for (const ring of smallRings(adjacency).filter((r) => r.length === 6)) {
        const cx = ring.reduce((sum, id) => sum + at.get(id)!.x, 0) / 6;
        const cy = ring.reduce((sum, id) => sum + at.get(id)!.y, 0) / 6;
        // The inner radius of a regular hexagon with 30 px sides is 26 px.
        // (The H drawn at a crowded ring fusion may sit inside a ring, as in most steroid drawings.)
        const inside = doc.atoms.filter((a) => a.symbol !== 'H' && !ring.includes(a.id) && Math.hypot(a.x - cx, a.y - cy) < 20);
        expect(inside.map((a) => `${name} ${a.symbol}${a.id}`)).toEqual([]);
      }
    }
  });

  it('rejects text that is not SMILES', () => {
    expect(() => parseSmiles('C1CC', 30)).toThrow(/never closed/);
    expect(() => parseSmiles('hello world', 30)).toThrow(/Not a valid SMILES/);
    expect(() => parseMolecule('   ', 30)).toThrow();
  });
});

describe('stereo drawn the way IUPAC recommends', () => {
  const stereoBonds = (text: string) => {
    const doc = parseSmiles(text, 30);
    const symbol = new Map(doc.atoms.map((a) => [a.id, a.symbol]));
    const marked = doc.bonds.filter((b) => b.chirality !== BondChirality.NONE);
    return { doc, marked, ends: marked.map((b) => symbol.get(b.a === b.stereoCentre ? b.b : b.a)) };
  };

  it('draws and wedges the H of ring fusions instead of wedging a ring bond', () => {
    // cis- and trans-decalin: one H on each fusion atom, both on the same side or on opposite sides.
    const cis = stereoBonds('C1CC[C@H]2CCCC[C@H]2C1');
    const trans = stereoBonds('C1CC[C@@H]2CCCC[C@H]2C1');
    expect(cis.ends).toEqual(['H', 'H']);
    expect(trans.ends).toEqual(['H', 'H']);
    expect(cis.marked[0].chirality).toBe(cis.marked[1].chirality);
    expect(trans.marked[0].chirality).not.toBe(trans.marked[1].chirality);
  });

  it('draws the H of a centre whose other bonds all go to rings or stereocentres', () => {
    const { ends } = stereoBonds('O=C1CCCC[C@@H]1[C@H]1CCCCC1=O');
    expect(ends).toEqual(['H', 'H']);
  });

  it('draws no H where a wedge on a side group will do, nor on carbons without a wedge', () => {
    for (const text of ['C[C@H](N)C(=O)O', 'C[C@H]1CCCCC1=O', 'C1CCC2CCCCC2C1', 'CCO']) {
      expect(parseSmiles(text, 30).atoms.some((a) => a.symbol === 'H')).toBe(false);
    }
    // Bridgeheads keep the wedge on the bridge.
    expect(parseSmiles('C1C[C@H]2C[C@@H]1C=C2', 30).atoms.some((a) => a.symbol === 'H')).toBe(false);
  });

  it('keeps the hydrogens it draws apart from the other atoms in steroids', () => {
    const { doc } = stereoBonds('C[C@]12CC[C@H]3[C@@H](CC=C4C[C@@H](O)CC[C@]34C)[C@@H]1CC[C@@H]2O');
    const drawn = doc.atoms.filter((a) => a.symbol === 'H');
    expect(drawn.length).toBe(3);
    for (const h of drawn) {
      const nearest = Math.min(...doc.atoms.filter((a) => a !== h).map((a) => Math.hypot(a.x - h.x, a.y - h.y)));
      expect(nearest).toBeGreaterThan(15);
    }
  });

  it('keeps the H at C14 of steroids out of the five-membered ring, also after clean up', () => {
    const steroids = {
      testosterone: 'C[C@]12CC[C@H]3[C@H]([C@@H]1CC[C@@H]2O)CCC4=CC(=O)CC[C@]34C',
      hydrocortisone: 'C[C@]12C[C@@H]([C@H]3[C@H]([C@@H]1CC[C@@]2(C(=O)CO)O)CCC4=CC(=O)CC[C@]34C)O',
      estradiol: 'C[C@]12CC[C@H]3[C@H]([C@@H]1CC[C@@H]2O)CCC4=C3C=CC(=C4)O',
    };
    for (const [name, text] of Object.entries(steroids)) {
      const ed = new Editor(30);
      ed.insertDocument(parseSmiles(text, 30), new Point2D(300, 300));
      const smiles = toSmiles(ed).text;
      for (const step of ['pasted', 'cleaned up']) {
        if (step === 'cleaned up') ed.relayout(new CoordinateGenerator(new DrawingConfig({ bondLength: 30 })));
        const doc = ed.getDocument();
        const at = new Map(doc.atoms.map((a) => [a.id, new Point2D(a.x, a.y)]));
        const five = smallRings(adjacencyOf(doc)).filter((r) => r.length === 5);
        const drawn = doc.atoms.filter((a) => a.symbol === 'H');
        expect(five.length, name).toBe(1);
        expect(drawn.length, name).toBe(3);
        for (const h of drawn) expect(pointInPolygon(at.get(h.id)!, five[0].map((id) => at.get(id)!)), `${name} ${step}`).toBe(false);
      }
      expect(toSmiles(ed).text, name).toBe(smiles);
    }
  });

  it('keeps the rings and the stereo unchanged when a drawing with such hydrogens is cleaned up', () => {
    const ed = new Editor(30);
    ed.insertDocument(parseSmiles('C[C@]12CC[C@H]3[C@@H](CC=C4C[C@@H](O)CC[C@]34C)[C@@H]1CC[C@@H]2O', 30), new Point2D(300, 300));
    const lengths = (hydrogens: boolean) =>
      ed
        .getMolecule()
        .getBonds()
        .filter((b) => [b.atomId1, b.atomId2].some((id) => ed.getMolecule().getAtom(id)!.element.symbol === 'H') === hydrogens)
        .map((b) => ed.getPosition(b.atomId1)!.distanceTo(ed.getPosition(b.atomId2)!) / 30);
    const before = { smiles: toSmiles(ed).text, frame: lengths(false) };
    ed.relayout(new CoordinateGenerator(new DrawingConfig({ bondLength: 30 })));
    expect(toSmiles(ed).text).toBe(before.smiles);
    lengths(false).forEach((length, i) => expect(length).toBeCloseTo(before.frame[i], 2));
    expect(lengths(true).length).toBe(3);
    for (const length of lengths(true)) expect(length).toBeGreaterThan(0.65);
  });

  it('keeps stereocentres at S and P with three bonds', () => {
    expect(roundTrip('CC[S@](C)=O')).toMatch(/\[S@@?\]/);
    expect(roundTrip('CC[S@](C)=O')).not.toBe(roundTrip('CC[S@@](C)=O'));
    expect(roundTrip('CC[P@](C)Cc1ccccc1')).toMatch(/\[P@@?\]/);
  });

  it('shows an open cis/trans as a wavy bond and does not export it as one isomer', () => {
    const { marked } = stereoBonds('CC=CCCC');
    expect(marked.map((b) => b.chirality)).toEqual([BondChirality.EITHER]);
    expect(roundTrip('CC=CC')).toBe('CC=CC');
    expect(roundTrip('C/C=C/C')).toBe('C\\C=C\\C');
    // Nothing to leave open: two equal groups at one end, a ring, or an end of the chain.
    for (const text of ['CC=C(C)C', 'C1CCC=CC1', 'CC=C', 'CC(=O)C', 'c1ccccc1', 'CC=C=CC']) {
      expect(stereoBonds(text).marked).toEqual([]);
    }
  });

  it('writes consistent cis/trans marks where double bonds branch', () => {
    // Four E propenyl groups on one C=C; every group keeps its own geometry (checked against RDKit).
    expect(roundTrip('C/C=C/C(/C=C/C)=C(/C=C/C)/C=C/C')).toBe(roundTrip(roundTrip('C/C=C/C(/C=C/C)=C(/C=C/C)/C=C/C')));
  });
});

describe('paste MOL files', () => {
  it('reads our own MOL file back: atoms, charges, wedges, coordinates at drawing scale', () => {
    const ed = new Editor(30);
    ed.insertDocument(parseSmiles('O=[N+]([O-])c1ccc(C[C@H](N)C(=O)O)cc1', 30), new Point2D(400, 300));
    const mol = toMolfile(ed).text;
    const doc = parseMolfile(mol, 30);
    expect(doc.atoms.length).toBe(ed.atomCount());
    expect(doc.atoms.filter((a) => a.charge !== 0).length).toBe(2);
    expect(doc.bonds.some((b) => b.chirality !== 0 && b.stereoCentre !== null)).toBe(true);
    expect(roundTrip(mol)).toBe(toSmiles(ed).text);
  });

  it('reads V3000 and aliases (labels)', () => {
    const v3000 = [
      '', '  tsdraw', '',
      '  0  0  0     0  0            999 V3000',
      'M  V30 BEGIN CTAB',
      'M  V30 COUNTS 3 2 0 0 0',
      'M  V30 BEGIN ATOM',
      'M  V30 1 C 0 0 0 0',
      'M  V30 2 C 1.299 0.75 0 0',
      'M  V30 3 O 2.598 0 0 0 CHG=-1',
      'M  V30 END ATOM',
      'M  V30 BEGIN BOND',
      'M  V30 1 1 1 2',
      'M  V30 2 1 2 3',
      'M  V30 END BOND',
      'M  V30 END CTAB',
      'M  END',
    ].join('\n');
    expect(roundTrip(v3000)).toBe('CC[O-]');

    const ed = new Editor(30);
    ed.setAtomText(undefined, 'xyz', new Point2D(100, 100));
    const doc = parseMolfile(toMolfile(ed).text, 30);
    expect(doc.atoms[0].label).toBe('xyz');
  });
});

describe('copy a selection', () => {
  it('copies only the selected atoms and the bonds between them', () => {
    const ed = new Editor(30);
    ed.insertDocument(parseSmiles('CCO', 30), new Point2D(100, 100));
    ed.insertDocument(parseSmiles('c1ccccc1', 30), new Point2D(400, 100));
    const ring = [...ed.selectedAtomIds()];
    const part = new Editor(30);
    part.loadDocument(ed.getDocument(ring));
    expect(toSmiles(part).text).toBe('C1=CC=CC=C1');
  });
});
