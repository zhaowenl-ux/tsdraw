import { describe, it, expect } from 'vitest';
import { Editor } from '../src/app/editor';
import { parseSmiles } from '../src/app/import';
import { drawScene } from '../src/app/view';
import { BondDrawer } from '../src/draw/BondDrawer';
import { CanvasRenderer } from '../src/draw/CanvasRenderer';
import { DrawingConfig } from '../src/draw/DrawingConfig';
import { Point2D } from '../src/draw/Point2D';

/** Draw a SMILES on a stand-in canvas that records its lines and texts. */
function drawing(smiles: string) {
  const lines: Array<[number, number, number, number]> = [];
  const texts: Array<{ text: string; x: number; y: number; align: string }> = [];
  let at: [number, number] = [0, 0];
  const ctx: any = new Proxy(
    { textAlign: 'left' } as any,
    {
      get(target, key) {
        if (key === 'measureText') return (t: string) => ({ width: t.length * 6 });
        if (key === 'moveTo') return (x: number, y: number) => (at = [x, y]);
        if (key === 'lineTo')
          return (x: number, y: number) => {
            lines.push([at[0], at[1], x, y]);
            at = [x, y];
          };
        if (key === 'fillText') return (text: string, x: number, y: number) => texts.push({ text, x, y, align: target.textAlign });
        return key in target ? target[key] : () => undefined;
      },
      set(target, key, value) {
        target[key] = value;
        return true;
      },
    }
  );
  const editor = new Editor(30);
  editor.insertDocument(parseSmiles(smiles, 30), new Point2D(200, 200));
  editor.clearSelection();
  const config = new DrawingConfig({ bondLength: 30 });
  const canvas = { style: {}, getContext: () => ctx } as any;
  (globalThis as any).window ??= globalThis;
  const renderer = new CanvasRenderer(canvas, 400, 400, config);
  drawScene({ editor, renderer, bondDrawer: new BondDrawer(config), tool: { kind: 'select' } as any, cursor: null });
  return { editor, lines, texts };
}

describe('charges', () => {
  it('sit clear of the bonds', () => {
    for (const smiles of ['O=[N+]([O-])c1ccccc1', 'c1cccc2cccc[n+]12', 'CC[N+](CC)(CC)CC', '[O-][n+]1ccccc1']) {
      const { lines, texts } = drawing(smiles);
      const charges = texts.filter((t) => /^\d*[+\u2212]$/.test(t.text));
      expect(charges.length).toBeGreaterThan(0);
      for (const c of charges) {
        const cx = c.align === 'left' ? c.x + 3 : c.x;
        for (const [x1, y1, x2, y2] of lines) {
          for (let k = 0; k <= 20; k++) {
            const x = x1 + ((x2 - x1) * k) / 20;
            const y = y1 + ((y2 - y1) * k) / 20;
            expect(Math.abs(x - cx) < 3 && Math.abs(y - c.y) < 3).toBe(false);
          }
        }
      }
    }
  });

  it('stay at the upper right when nothing is in the way', () => {
    const { editor, texts } = drawing('[Na+]');
    const p = editor.getPosition(editor.getMolecule().getAtoms()[0].id)!;
    const plus = texts.find((t) => t.text === '+')!;
    expect(plus.x).toBeGreaterThan(p.x);
    expect(plus.y).toBeLessThan(p.y);
  });
});

describe('double bonds shared by two rings', () => {
  it('put the second line in the benzene ring', () => {
    const { editor, lines } = drawing('C1CC2=C(C=CC=C2)C1'); // indane, the shared bond double
    const ids = editor.getMolecule().getAtoms().map((a) => a.id);
    const at = (i: number) => editor.getPosition(ids[i])!;
    const six = [2, 3, 4, 5, 6, 7].map(at);
    const c = { x: six.reduce((s, p) => s + p.x, 0) / 6, y: six.reduce((s, p) => s + p.y, 0) / 6 };
    const [p, q] = [at(2), at(3)];
    const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    const inner = lines.filter(([x1, y1, x2, y2]) => {
      const d = Math.hypot((x1 + x2) / 2 - mid.x, (y1 + y2) / 2 - mid.y);
      return d > 1 && d < 8;
    });
    expect(inner.length).toBeGreaterThan(0);
    for (const [x1, y1, x2, y2] of inner) {
      expect(Math.hypot((x1 + x2) / 2 - c.x, (y1 + y2) / 2 - c.y)).toBeLessThan(Math.hypot(mid.x - c.x, mid.y - c.y));
    }
  });
});
