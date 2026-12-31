import { BondChirality, BondType } from '../core/Bond';
import { Tool } from './editor';

/**
 * One-key tool shortcuts (lower case; they work with Shift or Caps Lock too):
 * 1–3 single/double/triple bond, 4–8 four- to eight-membered ring,
 * 9 wedge (up) bond, 0 hashed (down) bond, a aromatic 5-ring, b benzene,
 * c o n h s p i f the element of that symbol, as its toolbar button picks it.
 */
export const TOOL_SHORTCUTS: Record<string, Tool> = {
  '1': { kind: 'bond', type: BondType.SINGLE },
  '2': { kind: 'bond', type: BondType.DOUBLE },
  '3': { kind: 'bond', type: BondType.TRIPLE },
  '4': { kind: 'ring', size: 4, ringKind: 'single' },
  '5': { kind: 'ring', size: 5, ringKind: 'single' },
  '6': { kind: 'ring', size: 6, ringKind: 'single' },
  '7': { kind: 'ring', size: 7, ringKind: 'single' },
  '8': { kind: 'ring', size: 8, ringKind: 'single' },
  '9': { kind: 'bond', type: BondType.SINGLE, style: BondChirality.WEDGE },
  '0': { kind: 'bond', type: BondType.SINGLE, style: BondChirality.HASH },
  a: { kind: 'ring', size: 5, ringKind: 'aromatic' },
  b: { kind: 'ring', size: 6, ringKind: 'aromatic' },
  c: { kind: 'atom', symbol: 'C' },
  o: { kind: 'atom', symbol: 'O' },
  n: { kind: 'atom', symbol: 'N' },
  h: { kind: 'atom', symbol: 'H', isotope: 0 },
  s: { kind: 'atom', symbol: 'S' },
  p: { kind: 'atom', symbol: 'P' },
  i: { kind: 'atom', symbol: 'I' },
  f: { kind: 'atom', symbol: 'F' },
};
