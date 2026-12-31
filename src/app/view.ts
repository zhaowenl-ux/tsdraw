import { Bond, BondChirality, BondType } from '../core/Bond';
import { bondKey, kekulize } from '../core/Kekule';
import { Molecule } from '../core/Molecule';
import { BondDrawer } from '../draw/BondDrawer';
import { CanvasRenderer } from '../draw/CanvasRenderer';
import { DrawingStyle } from '../draw/DrawingStyle';
import { Renderer } from '../draw/Renderer';
import { Point2D } from '../draw/Point2D';
import { Editor, Tool } from './editor';
import { circlePolygon, moveToward } from './geometry';
import { leadingTokenLength, reverseLabel, trailingTokenLength } from './labels';
import { Arrow, arrowShape } from './arrows';
import { aromaticRings, ringBondKeys } from './aromatic';
import { cipLabels } from './cip';
import { stereoGroupLabel } from '../core/Atom';

/** Radius of the white disc behind an element label, for the 14 px default font (scales with the font size). */
const LABEL_DISC_RADIUS = 9;
/** Distance a bond is shortened where it meets a label, so it does not run into the letter (14 px font). */
const LABEL_TRIM = 10;
const DEFAULT_FONT_SIZE = 14;

/** Label disc radius and bond trim for the style's font size (Settings › Drawing › Label font size). */
function labelMetrics(style: DrawingStyle): { disc: number; trim: number } {
  const k = style.atomFontSize / DEFAULT_FONT_SIZE;
  return { disc: LABEL_DISC_RADIUS * k, trim: LABEL_TRIM * k };
}
/** Highlight ring radius for atoms (selection, chain start, hover). */
const HIGHLIGHT_RADIUS = 6;
const PREVIEW_COLOR = '#8a8fa3';
/** A ring held by the mouse button: in the molecule but not settled yet. */
const UNSETTLED_COLOR = '#a8acb8';
/** Chemistry check: atoms over their valence get a zigzag ring, and their label, in this colour. */
export const VALENCE_ERROR_COLOR = '#FF0000';
/** Number of points on the zigzag ring, and how far they stick in/out from its radius (px). */
const ZIGZAG_TEETH = 14;
const ZIGZAG_DEPTH = 1.8;

export interface SceneState {
  editor: Editor;
  renderer: CanvasRenderer;
  bondDrawer: BondDrawer;
  tool: Tool;
  cursor: Point2D | null;
  /** Extra atoms to mark as attach points (e.g. where a piece being swung will join). */
  marks?: number[];
  /** Lasso path or rectangle corners being dragged out by the select tool. */
  selectionShape?: { kind: 'lasso' | 'rect' | 'circle'; points: Point2D[] } | null;
  /** Atoms of a ring still held by the mouse button (and the atom it hangs on): their bonds are drawn grey. */
  unsettled?: { ids: number[]; pivot: number } | null;
  /** An arrow being dragged out with the arrow tool (drawn grey until released). */
  arrowDraft?: Arrow | null;
}

/**
 * Carbon atoms are drawn as bare vertices (skeletal convention).
 * Any other element, and any isolated carbon, shows its label.
 */
function isLabelled(symbol: string, bondCount: number, charge = 0, isotope = 0): boolean {
  // A charged or isotope-labelled carbon shows its symbol, so the charge / mass number has something to sit on.
  return symbol !== 'C' || bondCount === 0 || charge !== 0 || isotope > 0;
}

/** Draw the whole editor state. Clears the canvas first. */
export function drawScene(state: SceneState): void {
  const { editor, renderer, bondDrawer, tool, cursor } = state;
  const style = renderer.getStyle();
  const molecule = editor.getMolecule();
  const { disc: labelDisc, trim: labelTrim } = labelMetrics(style);

  renderer.clear();

  const labelled = new Set<number>();
  for (const atom of molecule.getAtoms()) {
    if (
      editor.getLabel(atom.id) !== undefined ||
      isLabelled(atom.element.symbol, molecule.getBondsForAtom(atom.id).length, atom.charge, atom.isotope)
    ) {
      labelled.add(atom.id);
    }
  }

  // The mark follows the cursor: an atom under it, otherwise a bond under it (away from its atoms).
  const hoveredAtom = cursor ? editor.hitAtom(cursor) : undefined;
  // Existing atoms the new bond or ring would join (where it starts, and any atom it lands on).
  const attachAtoms = new Set([...(cursor ? editor.attachPoints(tool, cursor) : []), ...(state.marks ?? [])]);
  const hoveredBond = cursor && hoveredAtom === undefined ? editor.hitBond(cursor) : undefined;

  const problems = editor.valenceProblems();
  const unsettled = state.unsettled ? { ids: new Set(state.unsettled.ids), pivot: state.unsettled.pivot } : null;

  // Aromatic bonds are displayed in a Kekulé form (alternating single/double) …
  const kekule = kekulize(molecule);
  // … or, with aromatic circles on, aromatic rings get single lines and an inner circle.
  const circleRings = style.aromaticCircles ? aromaticRings(molecule, kekule) : [];
  const circleBonds = ringBondKeys(circleRings);

  // Bonds first, so atom discs sit on top of them.
  for (const modelBond of molecule.getBonds()) {
    let bond = displayBond(modelBond, kekule);
    if (circleBonds.has(bondKey(bond.atomId1, bond.atomId2)) && bond.type !== BondType.SINGLE) {
      bond = new Bond(bond.atomId1, bond.atomId2, BondType.SINGLE, bond.chirality);
    }
    const endpoints = bondEndpoints(editor, bond, labelled, labelTrim);
    if (!endpoints) continue;
    const [start, end] = endpoints;
    // Double bonds: in a ring the short second line goes inside the ring; in a chain it goes on the
    // side of the substituents. Undefined means both lines centred on the bond (C=O, C=C with no substituents).
    const centre = bond.isDouble()
      ? ringCentre(editor, molecule, bond, kekule) ?? substituentSide(editor, molecule, bond, labelled)
      : undefined;

    const isSelected = editor.isSelected(bond.atomId1, bond.atomId2);

    if (unsettled && isUnsettledBond(bond, unsettled)) {
      bondDrawer.drawWithColor(bond, start, end, UNSETTLED_COLOR, renderer, undefined, centre);
    } else if (isSelected) {
      bondDrawer.drawSelected(bond, start, end, renderer, undefined, centre);
    } else if (hoveredBond === modelBond) {
      bondDrawer.drawHovered(bond, start, end, renderer, undefined, centre);
    } else {
      bondDrawer.draw(bond, start, end, renderer, undefined, centre);
    }
  }

  for (const ring of circleRings) drawAromaticCircle(renderer, editor, ring, unsettled);

  // Atoms.
  for (const atom of molecule.getAtoms()) {
    const pos = editor.getPosition(atom.id);
    if (!pos) continue;

    // Text labels (NO2, COOH, ...) go down first so their selection/hover ring stays visible on top.
    const text = editor.getLabel(atom.id);
    if (text !== undefined) drawTextLabel(renderer, editor, molecule, atom.id, pos, text);

    // A labelled atom's white disc would hide a small ring, so its ring sits just outside the label.
    const ringRadius = labelled.has(atom.id) ? Math.max(HIGHLIGHT_RADIUS, labelDisc + 1) : HIGHLIGHT_RADIUS;
    if (editor.isSelected(atom.id)) {
      renderer.drawAtomSelection(pos, ringRadius);
    }
    if (hoveredAtom === atom.id || attachAtoms.has(atom.id)) {
      renderer.drawAtomHover(pos, ringRadius);
    }
    const overValence = problems.has(atom.id);
    if (overValence && !labelled.has(atom.id)) {
      drawValenceMark(renderer, pos, ringRadius + 3);
    }
    if (!labelled.has(atom.id) || text !== undefined) continue;

    renderer.drawCircle(pos, labelDisc, style.backgroundColor, style.backgroundColor, 0);
    // Deuterium and tritium are written D and T rather than 2H and 3H.
    const heavyH = atom.element.symbol === 'H' && (atom.isotope === 2 || atom.isotope === 3);
    renderer.drawAtom(
      pos,
      heavyH ? (atom.isotope === 2 ? 'D' : 'T') : atom.element.symbol,
      atom.charge,
      labelDisc,
      overValence ? VALENCE_ERROR_COLOR : style.atomLabelColor(atom.element.symbol),
      heavyH ? 0 : atom.isotope,
      atom.charge ? chargeSpot(renderer, editor, atom.id, labelled, labelDisc, labelTrim) : undefined
    );
    if (overValence) drawValenceMark(renderer, pos, ringRadius + 3);
  }

  if (style.showStereoLabels) drawStereoLabels(renderer, editor, labelled, labelDisc);

  // Reaction arrows.
  const hoveredArrow =
    cursor && hoveredAtom === undefined && hoveredBond === undefined && tool.kind === 'select' ? editor.hitArrow(cursor) : undefined;
  for (const arrow of editor.getArrows()) {
    const selected = editor.isArrowSelected(arrow.id);
    if (selected || hoveredArrow === arrow.id) {
      drawArrow(renderer, arrow, selected ? style.selectionColor : style.hoverColor, style.bondWidth + 4, 0.35, style.bondWidth);
    }
    drawArrow(renderer, arrow, style.bondColor, style.bondWidth);
    if (selected) {
      // Grips at both ends: drag one to stretch or turn the arrow.
      for (const end of [arrow.from, arrow.to]) renderer.drawCircle(end, 3.5, style.selectionColor, '#FFFFFF', 1.5);
    }
  }
  if (state.arrowDraft) drawArrow(renderer, state.arrowDraft, PREVIEW_COLOR, style.bondWidth);

  if (state.selectionShape) drawSelectionShape(renderer, state.selectionShape);
  if (cursor) drawPreview(state, cursor);
}

/** Colour of the R/S and abs / &n / or n annotations next to stereocentres. */
const STEREO_LABEL_COLOR = '#6a3fa0';

/**
 * Stereo annotations: the CIP descriptor of each stereocentre the wedges define, "(R)" / "(S)", and the
 * enhanced-stereo group set on an atom (abs, &1, or1). Written in the widest gap between the atom's bonds.
 */
function drawStereoLabels(renderer: CanvasRenderer, editor: Editor, labelled: Set<number>, labelDisc: number): void {
  const style = renderer.getStyle();
  const molecule = editor.getMolecule();
  const descriptors = cipLabels(editor);
  const size = Math.max(9, Math.round(style.chargeFontSize * 0.9));
  for (const atom of molecule.getAtoms()) {
    const parts: string[] = [];
    const cip = descriptors.get(atom.id);
    if (cip) parts.push(`(${cip})`);
    if (atom.stereoGroup) parts.push(stereoGroupLabel(atom.stereoGroup));
    if (parts.length === 0) continue;
    const pos = editor.getPosition(atom.id);
    if (!pos) continue;
    const text = parts.join(' ');
    const width = renderer.measureText(text, size, style.atomFontFamily, 'italic').width;
    const at = stereoLabelSpot(editor, atom.id, labelled, labelDisc, width, size);
    renderer.drawText(text, at, STEREO_LABEL_COLOR, size, style.atomFontFamily, 'center', 'italic');
  }
}

/**
 * Where to centre a stereo annotation of the given size next to an atom: of 24 directions round the
 * atom, the one whose text box keeps furthest from the other atoms (their labels) and the bonds,
 * preferring the widest gap between the atom's own bonds when several are clear.
 */
function stereoLabelSpot(editor: Editor, id: number, labelled: Set<number>, labelDisc: number, width: number, height: number): Point2D {
  const molecule = editor.getMolecule();
  const c = editor.getPosition(id)!;
  const free = freeDirection(editor, id);
  const hw = width / 2;
  const hh = height / 2;
  // Obstacles near the atom: other atoms (with their label disc) and points along nearby bonds.
  const range = 3 * editor.bondLength + width;
  const obstacles: Array<{ p: Point2D; r: number }> = [];
  for (const a of molecule.getAtoms()) {
    const p = editor.getPosition(a.id);
    if (!p || a.id === id || p.distanceTo(c) > range) continue;
    obstacles.push({ p, r: labelled.has(a.id) ? labelDisc : 1 });
    // The mass number of an isotope sits up and to the left of the symbol.
    if (a.isotope && labelled.has(a.id)) obstacles.push({ p: new Point2D(p.x - labelDisc * 1.1, p.y - labelDisc * 0.7), r: labelDisc * 0.6 });
  }
  for (const bond of molecule.getBonds()) {
    const p = editor.getPosition(bond.atomId1);
    const q = editor.getPosition(bond.atomId2);
    if (!p || !q || (p.distanceTo(c) > range && q.distanceTo(c) > range)) continue;
    for (let k = 1; k < 8; k++) obstacles.push({ p: new Point2D(p.x + ((q.x - p.x) * k) / 8, p.y + ((q.y - p.y) * k) / 8), r: 1 });
  }
  const own = labelled.has(id) ? labelDisc : 3;
  let best = { score: -Infinity, at: c };
  for (let i = 0; i < 24 * 3; i++) {
    const t = ((i % 24) / 24) * 2 * Math.PI;
    const step = Math.floor(i / 24); // 0: next to the atom; 1, 2: further out when crowded
    const dx = Math.cos(t);
    const dy = Math.sin(t);
    const reach = own + 3 + Math.abs(dx) * hw + Math.abs(dy) * hh + step * 0.4 * editor.bondLength;
    const at = new Point2D(c.x + dx * reach, c.y + dy * reach);
    let clearance = Infinity;
    for (const o of obstacles) {
      // Distance from the obstacle to the text box, less its own radius.
      const ex = Math.max(Math.abs(o.p.x - at.x) - hw, 0);
      const ey = Math.max(Math.abs(o.p.y - at.y) - hh, 0);
      clearance = Math.min(clearance, Math.hypot(ex, ey) - o.r);
    }
    const score = Math.min(clearance, 6) + 2 * (dx * free.x + dy * free.y) - 4 * step;
    if (score > best.score) best = { score, at };
  }
  return best.at;
}

/**
 * Where to centre the charge of a labelled atom: the usual upper right of the symbol, or, when a bond or another
 * label is in the way there, the first of the other corners and sides that is clear (IUPAC GR-5.1).
 * Undefined means the usual place.
 */
function chargeSpot(
  renderer: CanvasRenderer,
  editor: Editor,
  id: number,
  labelled: Set<number>,
  labelDisc: number,
  labelTrim: number
): Point2D | undefined {
  const style = renderer.getStyle();
  const molecule = editor.getMolecule();
  const atom = molecule.getAtom(id)!;
  const c = editor.getPosition(id)!;
  const hw = renderer.measureText(Renderer.chargeText(atom.charge), style.chargeFontSize, style.atomFontFamily).width / 2;
  const hh = style.chargeFontSize * 0.35;
  const near = editor.bondLength + 3 * labelDisc;
  const obstacles: Array<{ p: Point2D; r: number }> = [];
  for (const other of molecule.getAtoms()) {
    const p = editor.getPosition(other.id);
    if (p && other.id !== id && labelled.has(other.id) && p.distanceTo(c) < near) obstacles.push({ p, r: labelDisc * 0.8 });
  }
  for (const bond of molecule.getBonds()) {
    const ends = bondEndpoints(editor, bond, labelled, labelTrim);
    if (!ends || Math.min(ends[0].distanceTo(c), ends[1].distanceTo(c)) > near) continue;
    const [p, q] = ends;
    // Half the width of what is drawn: one line, two or three lines, a wedge.
    const r = bond.type === BondType.SINGLE ? (bond.chirality === BondChirality.NONE ? 1 : 3) : 4;
    const steps = Math.max(8, Math.ceil(p.distanceTo(q) / 2));
    for (let k = 0; k <= steps; k++) obstacles.push({ p: new Point2D(p.x + ((q.x - p.x) * k) / steps, p.y + ((q.y - p.y) * k) / steps), r });
  }
  const side = labelDisc - 1 + hw;
  const up = labelDisc - 1;
  const places: Array<[number, number]> = [[side, -up], [-side, -up], [side, up], [-side, up], [0, -up - hh - 1], [0, up + hh + 1], [side + 1, 0], [-side - 1, 0]];
  let best = { clear: -Infinity, at: -1 };
  places.forEach(([dx, dy], i) => {
    if (atom.isotope && dx < 0 && dy <= 0) return; // the mass number is there
    let clear = 1;
    for (const o of obstacles) {
      const ex = Math.max(Math.abs(o.p.x - c.x - dx) - hw, 0);
      const ey = Math.max(Math.abs(o.p.y - c.y - dy) - hh, 0);
      clear = Math.min(clear, Math.hypot(ex, ey) - o.r);
    }
    if (clear > best.clear + 0.01) best = { clear, at: i };
  });
  return best.at > 0 ? new Point2D(c.x + places[best.at][0], c.y + places[best.at][1]) : undefined;
}

/** Unit vector from an atom into the widest gap between its bonds (straight up for a lone atom). */
function freeDirection(editor: Editor, id: number): { x: number; y: number } {
  const c = editor.getPosition(id)!;
  const angles = editor
    .getMolecule()
    .getConnectedAtoms(id)
    .map((n) => editor.getPosition(n.id))
    .filter((p): p is Point2D => !!p)
    .map((p) => Math.atan2(p.y - c.y, p.x - c.x))
    .sort((a, b) => a - b);
  if (angles.length === 0) return { x: 0, y: -1 };
  let best = { gap: -1, mid: 0 };
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i];
    const b = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI;
    if (b - a > best.gap) best = { gap: b - a, mid: (a + b) / 2 };
  }
  return { x: Math.cos(best.mid), y: Math.sin(best.mid) };
}

/** Draw a reaction arrow. With `alpha` < 1 it is a soft halo (selection / hover). */
function drawArrow(renderer: CanvasRenderer, arrow: Arrow, color: string, width: number, alpha = 1, shapeWidth = width): void {
  const ctx = renderer.getContext();
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const shape = arrowShape(arrow, shapeWidth);
  for (const [a, b] of shape.lines) renderer.drawLine(a, b, color, width);
  for (const head of shape.heads) renderer.drawPolygon(head, color, alpha < 1 ? color : undefined, alpha < 1 ? width : 1);
  for (const path of shape.open) renderer.drawPath(path, color, width, false);
  ctx.restore();
}

/** A bond of the held ring: both ends in the ring (or one end on the atom it hangs from). */
function isUnsettledBond(bond: Bond, u: { ids: Set<number>; pivot: number }): boolean {
  const in1 = u.ids.has(bond.atomId1);
  const in2 = u.ids.has(bond.atomId2);
  return (in1 && in2) || (in1 && bond.atomId2 === u.pivot) || (in2 && bond.atomId1 === u.pivot);
}

/**
 * Valence-error mark: a closed zigzag ring in pure red, so it cannot be mistaken for the
 * smooth blue selection ring or the orange hover ring.
 */
function drawValenceMark(renderer: CanvasRenderer, centre: Point2D, radius: number): void {
  const points: Point2D[] = [];
  const n = ZIGZAG_TEETH * 2;
  for (let i = 0; i < n; i++) {
    const angle = (2 * Math.PI * i) / n;
    const r = radius + (i % 2 === 0 ? ZIGZAG_DEPTH : -ZIGZAG_DEPTH);
    points.push(new Point2D(centre.x + r * Math.cos(angle), centre.y + r * Math.sin(angle)));
  }
  renderer.drawPath(points, VALENCE_ERROR_COLOR, 1.3, true);
}

const SELECTION_OUTLINE = '#0066FF';

/** Dashed outline of the lasso or rectangle being dragged. */
function drawSelectionShape(renderer: CanvasRenderer, shape: { kind: 'lasso' | 'rect' | 'circle'; points: Point2D[] }): void {
  let outline = shape.points;
  if (shape.kind === 'circle') {
    if (outline.length < 2) return;
    const centre = outline[0];
    outline = circlePolygon(centre, outline[outline.length - 1], 72);
    // A small cross marks the centre the circle is dragged from.
    const d = 4;
    renderer.drawDashedLine(new Point2D(centre.x - d, centre.y), new Point2D(centre.x + d, centre.y), SELECTION_OUTLINE, 1, 8, 0);
    renderer.drawDashedLine(new Point2D(centre.x, centre.y - d), new Point2D(centre.x, centre.y + d), SELECTION_OUTLINE, 1, 8, 0);
  }
  if (shape.kind === 'rect') {
    if (outline.length < 2) return;
    const [a, b] = [outline[0], outline[outline.length - 1]];
    outline = [a, new Point2D(b.x, a.y), b, new Point2D(a.x, b.y)];
  }
  if (outline.length < 2) return;
  for (let i = 0; i < outline.length; i++) {
    const next = outline[(i + 1) % outline.length];
    // The lasso's closing edge is drawn too, so the user sees the region that will be taken.
    renderer.drawDashedLine(outline[i], next, SELECTION_OUTLINE, 1, 4, 3);
  }
}

/**
 * Draw a text label (NO2, COOH, ...) on an atom. Digits are drawn as subscripts.
 * The first group (N of NO2) sits on the atom; when the atom's bonds come from the right,
 * the label is written the other way round (O2N) so the group still reads into the bond.
 */
function drawTextLabel(
  renderer: CanvasRenderer,
  editor: Editor,
  molecule: Molecule,
  atomId: number,
  pos: Point2D,
  label: string
): void {
  const style = renderer.getStyle();
  const size = style.atomFontSize;
  const subSize = Math.round(size * 0.72);
  const font = style.atomFontFamily;
  const weight = style.atomFontWeight;

  // Which side the bonds come from.
  let dx = 0;
  for (const nb of molecule.getConnectedAtoms(atomId)) {
    const q = editor.getPosition(nb.id);
    if (q) dx += q.x - pos.x;
  }
  const flipped = dx > 1;
  const display = flipped ? reverseLabel(label) : label;

  // Runs of letters (normal) and digits (subscript).
  const runs = (display.match(/[0-9]+|[^0-9]+/g) ?? []).map((t) => {
    const sub = /^[0-9]/.test(t);
    const width = renderer.measureText(t, sub ? subSize : size, font, weight).width;
    return { t, sub, width };
  });
  const total = runs.reduce((w, r) => w + r.width, 0);

  // Centre the anchoring group (first group, or last one when flipped) on the atom.
  const widthOf = (s: string) => renderer.measureText(s, size, font, weight).width;
  let left: number;
  if (flipped) {
    const anchor = display.slice(display.length - trailingTokenLength(display));
    left = pos.x + widthOf(anchor) / 2 - total;
  } else {
    const anchor = display.slice(0, leadingTokenLength(display));
    left = pos.x - widthOf(anchor) / 2;
  }

  // White box behind the text so bonds do not run through it.
  const pad = 2;
  const top = pos.y - size * 0.6 - pad;
  const bottom = pos.y + size * 0.6 + pad;
  renderer.drawPolygon(
    [
      new Point2D(left - pad, top),
      new Point2D(left + total + pad, top),
      new Point2D(left + total + pad, bottom),
      new Point2D(left - pad, bottom),
    ],
    style.backgroundColor
  );

  let x = left;
  for (const run of runs) {
    const y = run.sub ? pos.y + size * 0.3 : pos.y;
    renderer.drawText(run.t, new Point2D(x, y), style.atomColor, run.sub ? subSize : size, font, 'left', weight);
    x += run.width;
  }
}

/**
 * Inner circle of an aromatic ring (IUPAC GR-6.1): centred in the ring and kept clear of the bonds
 * by about the gap of a ring double bond. Drawn in the selection colour when the whole ring is selected.
 */
function drawAromaticCircle(
  renderer: CanvasRenderer,
  editor: Editor,
  ring: number[],
  unsettled: { ids: Set<number>; pivot: number } | null
): void {
  const style = renderer.getStyle();
  const pts = ring.map((id) => editor.getPosition(id));
  if (pts.some((p) => !p)) return;
  const points = pts as Point2D[];
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  // Distance from the centre to the nearest ring edge (the apothem of a regular ring).
  let apothem = Infinity;
  let edgeSum = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    edgeSum += len;
    apothem = Math.min(apothem, Math.abs((q.x - p.x) * (p.y - cy) - (p.x - cx) * (q.y - p.y)) / len);
  });
  const gap = (edgeSum / points.length) * style.doubleLineSpacing * 2.2;
  const radius = apothem - gap;
  if (!(radius > 2)) return;
  const selected = ring.every((id, i) => editor.isSelected(id, ring[(i + 1) % ring.length]));
  const held = unsettled !== null && ring.every((id) => unsettled.ids.has(id) || id === unsettled.pivot);
  const color = held ? UNSETTLED_COLOR : selected ? style.selectionColor : style.bondColor;
  renderer.drawCircle(new Point2D(cx, cy), radius, color, undefined, style.bondWidth);
}

/** The bond as it should be drawn: aromatic bonds take their Kekulé single/double order. */
function displayBond(bond: Bond, kekule: Map<string, BondType>): Bond {
  if (bond.type !== BondType.AROMATIC) return bond;
  const type = kekule.get(bondKey(bond.atomId1, bond.atomId2)) ?? BondType.SINGLE;
  return new Bond(bond.atomId1, bond.atomId2, type, bond.chirality);
}

/**
 * For a double bond outside a ring, a point on the side where the second (shorter) line should go:
 * the side holding most of the substituents of its two atoms, so the bond reads into the chain.
 * Returns undefined to draw both lines centred: when neither atom has other bonds (ethylene),
 * or when one end is a labelled atom with no other bonds (C=O, C=N, C=S at the end of a chain).
 */
function substituentSide(editor: Editor, molecule: Molecule, bond: Bond, labelled: Set<number>): Point2D | undefined {
  const a = bond.atomId1;
  const b = bond.atomId2;
  const pa = editor.getPosition(a);
  const pb = editor.getPosition(b);
  if (!pa || !pb) return undefined;
  const others = (id: number, partner: number) =>
    molecule.getConnectedAtoms(id).map((x) => x.id).filter((x) => x !== partner);
  const onA = others(a, b);
  const onB = others(b, a);
  if (onA.length + onB.length === 0) return undefined;
  if ((onA.length === 0 && labelled.has(a)) || (onB.length === 0 && labelled.has(b))) return undefined;

  const dx = pb.x - pa.x;
  const dy = pb.y - pa.y;
  const sideOf = (id: number) => {
    const q = editor.getPosition(id);
    return q ? Math.sign(dx * (q.y - pa.y) - dy * (q.x - pa.x)) : 0;
  };
  const sides = [...onA, ...onB].map(sideOf);
  let side = Math.sign(sides.reduce((sum, x) => sum + x, 0));
  if (side === 0) side = sides.find((x) => x !== 0) ?? 0; // e.g. trans: one each side, pick the first
  if (side === 0) return undefined; // substituents straight in line: keep it centred
  // A point one bond length off the middle of the bond, on that side.
  const len = Math.max(Math.hypot(dx, dy), 1e-9);
  return new Point2D((pa.x + pb.x) / 2 - (dy / len) * side * len, (pa.y + pb.y) / 2 + (dx / len) * side * len);
}

/**
 * Centre of the ring a double bond's second line is drawn in (centroid of its atoms), or undefined if the bond
 * is not in a ring. Of several small rings: a benzene ring first, then the one with more double bonds, then the
 * smaller one (IUPAC GR-1.10.4).
 */
function ringCentre(editor: Editor, molecule: Molecule, bond: Bond, kekule: Map<string, BondType>): Point2D | undefined {
  const a = bond.atomId1;
  const b = bond.atomId2;
  const neighbours = (v: number) => molecule.getConnectedAtoms(v).map((n) => n.id);
  /** Shortest path from `from` to `to` that avoids some atoms and is at most `limit` atoms long. */
  const path = (from: number, to: number, avoid: number[], limit: number): number[] | null => {
    const prev = new Map<number, number>([[from, -1]]);
    let layer = [from];
    for (let length = 1; layer.length && !prev.has(to) && length < limit; length++) {
      const next: number[] = [];
      for (const v of layer) {
        for (const w of neighbours(v)) {
          if (prev.has(w) || avoid.includes(w) || (v === a && w === b)) continue;
          prev.set(w, v);
          next.push(w);
        }
      }
      layer = next;
    }
    if (!prev.has(to)) return null;
    const found: number[] = [];
    for (let v = to; v !== -1; v = prev.get(v)!) found.push(v);
    return found;
  };
  const smallest = path(a, b, [], Infinity);
  if (!smallest) return undefined;

  let ring = smallest;
  const sideA = neighbours(a).filter((n) => n !== b);
  const sideB = neighbours(b).filter((n) => n !== a);
  if (sideA.length > 1 && sideB.length > 1) {
    const isDouble = (p: number, q: number) => displayBond(molecule.getBond(p, q)!, kekule).type === BondType.DOUBLE;
    const rank = (r: number[]): number => {
      const doubles = r.filter((v, i) => isDouble(v, r[(i + 1) % r.length])).length;
      const benzene = r.length === 6 && doubles === 3 && r.every((v, i) => isDouble(v, r[(i + 1) % 6]) !== isDouble(r[(i + 1) % 6], r[(i + 2) % 6]));
      return (benzene ? 1000 : 0) + doubles * 10 - r.length;
    };
    let best = rank(smallest);
    for (const x of sideA) {
      for (const y of sideB) {
        const rest = path(x, y, [a, b], 6);
        if (!rest) continue;
        const candidate = [a, ...rest.reverse(), b];
        if (rank(candidate) > best) {
          best = rank(candidate);
          ring = candidate;
        }
      }
    }
  }

  let x = 0;
  let y = 0;
  for (const v of ring) {
    const p = editor.getPosition(v);
    if (!p) return undefined;
    x += p.x;
    y += p.y;
  }
  return new Point2D(x / ring.length, y / ring.length);
}

/** Bond end points, shortened at labelled atoms and ordered so a stereo bond starts at its centre. */
function bondEndpoints(editor: Editor, bond: Bond, labelled: Set<number>, trim: number = LABEL_TRIM): [Point2D, Point2D] | null {
  let aId = bond.atomId1;
  let bId = bond.atomId2;

  if (bond.chirality === BondChirality.WEDGE || bond.chirality === BondChirality.HASH) {
    const centre = editor.getStereoCentre(bond.atomId1, bond.atomId2) ?? bond.atomId1;
    if (centre === bond.atomId2) {
      aId = bond.atomId2;
      bId = bond.atomId1;
    }
  }

  const a = editor.getPosition(aId);
  const b = editor.getPosition(bId);
  if (!a || !b) return null;

  // The mass number may shorten the bond further, but at least half of the bond stays visible.
  const length = a.distanceTo(b);
  const spare = Math.max(0, length * 0.5 - (labelled.has(aId) ? trim : 0) - (labelled.has(bId) ? trim : 0));
  const extraA = labelled.has(aId) ? Math.min(isotopeTrim(editor, aId, a, b, trim), spare) : 0;
  const extraB = labelled.has(bId) ? Math.min(isotopeTrim(editor, bId, b, a, trim), spare - extraA) : 0;
  const start = labelled.has(aId) ? moveToward(a, b, trim + extraA) : a;
  const end = labelled.has(bId) ? moveToward(b, a, trim + extraB) : b;
  return [start, end];
}

/**
 * Extra shortening of a bond arriving at an isotope-labelled atom from the left, where the mass number
 * (13C, 2H) sits, so the bond stops short of it.
 */
function isotopeTrim(editor: Editor, id: number, at: Point2D, toward: Point2D, trim: number): number {
  const atom = editor.getMolecule().getAtom(id);
  const isotope = atom?.isotope ?? 0;
  if (!isotope || editor.getLabel(id) !== undefined || (atom?.element.symbol === 'H' && isotope <= 3)) return 0;
  const len = Math.hypot(toward.x - at.x, toward.y - at.y) || 1;
  const ux = (toward.x - at.x) / len;
  const uy = (toward.y - at.y) / len;
  if (ux > -0.2 || uy > 0.6) return 0; // not from the left / upper left
  // Digits are about 0.45 of the label font wide; `trim` is about 0.7 of the font size.
  return String(isotope).length * trim * 0.5 * -ux;
}

/** Ghost lines/outlines showing what the next click would produce. */
function drawPreview(state: SceneState, cursor: Point2D): void {
  const { editor, renderer, tool } = state;

  if (tool.kind === 'bond') {
    const segment = editor.bondPreview(cursor, tool.type);
    if (segment) {
      renderer.drawDashedLine(segment[0], segment[1], PREVIEW_COLOR, 1.2, 4, 4);
    }
    return;
  }

  if (tool.kind === 'ring') {
    renderer.drawPath(editor.ringPreview(cursor, tool.size, tool.ringKind), PREVIEW_COLOR, 1.2, true);
    const stem = editor.ringPreviewStem(cursor, tool.size, tool.ringKind);
    if (stem) renderer.drawLine(stem[0], stem[1], PREVIEW_COLOR, 1.2);
    return;
  }

  if (tool.kind === 'atom' || tool.kind === 'text') {
    if (editor.hitAtom(cursor) === undefined) {
      renderer.drawAtomHover(cursor, HIGHLIGHT_RADIUS);
    }
  }
}
