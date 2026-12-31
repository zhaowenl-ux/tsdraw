import { describe, it, expect } from 'vitest';
import { Editor } from '../src/app/editor';
import { TOOL_SHORTCUTS } from '../src/app/shortcuts';
import { Point2D } from '../src/draw/Point2D';

describe('one-key tool shortcuts', () => {
  it('C O N H S P I F pick those elements; a click then places or changes an atom', () => {
    for (const symbol of ['C', 'O', 'N', 'H', 'S', 'P', 'I', 'F']) {
      const tool = TOOL_SHORTCUTS[symbol.toLowerCase()];
      expect(tool).toMatchObject({ kind: 'atom', symbol });
      const ed = new Editor(30);
      ed.applyTool(tool, new Point2D(100, 100));
      expect(ed.getMolecule().getAtoms().map((a) => a.element.symbol)).toEqual([symbol]);
      const other = TOOL_SHORTCUTS[symbol === 'N' ? 'o' : 'n'];
      ed.applyTool(other, new Point2D(100, 100));
      expect(ed.atomCount()).toBe(1);
      expect(ed.getMolecule().getAtoms()[0].element.symbol).toBe(symbol === 'N' ? 'O' : 'N');
    }
  });

  it('the digits, A and B keep their bonds and rings', () => {
    expect(Object.keys(TOOL_SHORTCUTS).sort().join('')).toBe('0123456789abcfhinops');
    expect(['1', '2', '3', '9', '0'].every((k) => TOOL_SHORTCUTS[k].kind === 'bond')).toBe(true);
    for (const size of [4, 5, 6, 7, 8]) expect(TOOL_SHORTCUTS[size]).toEqual({ kind: 'ring', size, ringKind: 'single' });
    expect(TOOL_SHORTCUTS.a).toEqual({ kind: 'ring', size: 5, ringKind: 'aromatic' });
    expect(TOOL_SHORTCUTS.b).toEqual({ kind: 'ring', size: 6, ringKind: 'aromatic' });
  });
});
