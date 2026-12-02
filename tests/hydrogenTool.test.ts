import { describe, it, expect } from 'vitest';
import { Editor, describeTool } from '../src/app/editor';
import { Point2D } from '../src/draw/Point2D';

const P = (x: number, y: number) => new Point2D(x, y);
const atomAt = (ed: Editor, p: Point2D) => ed.getMolecule().getAtom(ed.hitAtom(p)!)!;

describe('hydrogen tool with deuterium and tritium', () => {
  it('places H, D and T atoms', () => {
    const ed = new Editor(40);
    ed.applyTool({ kind: 'atom', symbol: 'H', isotope: 0 }, P(100, 100));
    ed.applyTool({ kind: 'atom', symbol: 'H', isotope: 2 }, P(200, 100));
    ed.applyTool({ kind: 'atom', symbol: 'H', isotope: 3 }, P(300, 100));
    expect([P(100, 100), P(200, 100), P(300, 100)].map((p) => [atomAt(ed, p).element.symbol, atomAt(ed, p).isotope])).toEqual([
      ['H', 0],
      ['H', 2],
      ['H', 3],
    ]);
  });

  it('turns a carbon into D, D into T, T back into H, with undo', () => {
    const ed = new Editor(40);
    ed.applyTool({ kind: 'atom', symbol: 'C' }, P(100, 100));
    ed.applyTool({ kind: 'atom', symbol: 'H', isotope: 2 }, P(100, 100));
    expect([atomAt(ed, P(100, 100)).element.symbol, atomAt(ed, P(100, 100)).isotope]).toEqual(['H', 2]);
    ed.applyTool({ kind: 'atom', symbol: 'H', isotope: 3 }, P(100, 100));
    expect(atomAt(ed, P(100, 100)).isotope).toBe(3);
    ed.applyTool({ kind: 'atom', symbol: 'H', isotope: 0 }, P(100, 100));
    expect(atomAt(ed, P(100, 100)).isotope).toBe(0);
    ed.undo();
    expect(atomAt(ed, P(100, 100)).isotope).toBe(3);
  });

  it('a tool without an isotope leaves an existing isotope alone', () => {
    const ed = new Editor(40);
    ed.applyTool({ kind: 'atom', symbol: 'O' }, P(100, 100));
    ed.setAtomIsotope(ed.hitAtom(P(100, 100))!, 18);
    ed.applyTool({ kind: 'atom', symbol: 'O' }, P(100, 100));
    expect(atomAt(ed, P(100, 100)).isotope).toBe(18);
  });

  it('names the tools', () => {
    expect(describeTool({ kind: 'atom', symbol: 'H', isotope: 2 })).toBe('Atom D (deuterium)');
    expect(describeTool({ kind: 'atom', symbol: 'H', isotope: 3 })).toBe('Atom T (tritium)');
    expect(describeTool({ kind: 'atom', symbol: 'H', isotope: 0 })).toBe('Atom H');
  });
});
