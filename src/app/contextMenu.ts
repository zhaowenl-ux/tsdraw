import { StereoGroup, stereoGroupLabel } from '../core/Atom';
import { BondChirality, BondType } from '../core/Bond';
import { Editor } from './editor';
import { cipLabel, isCipStereocentre } from './cip';

/**
 * Right-click menus on the canvas.
 * - Atom: charge, isotope, stereo (R / S / unspecified, and the enhanced-stereo group abs / &n / or n), delete.
 * - Bond: order (single, double, triple), stereo (plain, wedge, hash, wavy, flip the narrow end), delete.
 * Uses the dark cascading style of the app menu (.menu-panel / .menu-cat / .menu-item).
 */

export interface ContextMenuHost {
  editor: Editor;
  /** Called after the drawing changed (redraw, status). */
  changed(): void;
  /** Short message for the user (e.g. why something could not be done). */
  notice(message: string): void;
}

export interface ContextMenu {
  openForAtom(atomId: number, clientX: number, clientY: number): void;
  openForBond(a: number, b: number, clientX: number, clientY: number): void;
  close(): void;
  isOpen(): boolean;
}

const SUPERSCRIPT: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
  '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
};
/** 13 + C -> "¹³C". */
export function isotopeText(massNumber: number, symbol: string): string {
  return String(massNumber).replace(/\d/g, (d) => SUPERSCRIPT[d]) + symbol;
}

/** Charge as chemists write it: +, 2+, −, 3−, and "0" for neutral. */
export function chargeText(charge: number): string {
  if (charge === 0) return '0 (neutral)';
  const n = Math.abs(charge);
  return `${n === 1 ? '' : n}${charge > 0 ? '+' : '−'}`;
}

const CHARGES = [3, 2, 1, 0, -1, -2, -3];

type Item =
  | { kind: 'item'; label: string; hint?: string; checked?: boolean; disabled?: boolean; title?: string; run: () => void }
  | { kind: 'sub'; label: string; items: Item[] }
  | { kind: 'sep' }
  | { kind: 'header'; label: string }
  | { kind: 'custom'; build: (close: () => void) => HTMLElement };

const CHEVRON =
  '<svg class="menu-cat-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

export function initContextMenu(host: ContextMenuHost): ContextMenu {
  const root = document.createElement('div');
  root.className = 'context-menu';
  root.setAttribute('role', 'menu');
  document.body.append(root);

  let open = false;
  const close = () => {
    if (!open) return;
    open = false;
    root.classList.remove('active');
    root.replaceChildren();
  };

  /** Run an editor change, then refresh; `failed` is shown when the change did not happen. */
  const apply = (change: () => boolean, failed?: string) => () => {
    const done = change();
    if (!done && failed) host.notice(failed);
    host.changed();
  };

  const renderItems = (items: Item[], panel: HTMLElement) => {
    for (const item of items) {
      if (item.kind === 'sep') {
        panel.append(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
      } else if (item.kind === 'header') {
        const h = document.createElement('div');
        h.className = 'context-menu-header';
        h.textContent = item.label;
        panel.append(h);
      } else if (item.kind === 'custom') {
        panel.append(item.build(close));
      } else if (item.kind === 'sub') {
        const cat = document.createElement('div');
        cat.className = 'menu-cat';
        cat.setAttribute('role', 'menuitem');
        cat.setAttribute('aria-haspopup', 'true');
        cat.innerHTML = `<span></span>${CHEVRON}`;
        cat.querySelector('span')!.textContent = item.label;
        const sub = document.createElement('div');
        sub.className = 'menu-panel submenu';
        sub.setAttribute('role', 'menu');
        renderItems(item.items, sub);
        cat.append(sub);
        // Touch / click also opens it (hover does on a mouse).
        cat.addEventListener('click', (e) => {
          if (e.target !== cat && (e.target as HTMLElement).closest('.submenu')) return;
          e.stopPropagation();
          panel.querySelectorAll(':scope > .menu-cat.open').forEach((c) => c !== cat && c.classList.remove('open'));
          cat.classList.toggle('open');
        });
        panel.append(cat);
      } else {
        const el = document.createElement('div');
        el.className = 'menu-item context-menu-item' + (item.disabled ? ' disabled' : '');
        el.setAttribute('role', 'menuitemradio');
        el.setAttribute('aria-checked', String(!!item.checked));
        if (item.disabled) el.setAttribute('aria-disabled', 'true');
        if (item.title) el.title = item.title;
        const check = document.createElement('span');
        check.className = 'context-check';
        check.textContent = item.checked ? '✓' : '';
        const label = document.createElement('span');
        label.textContent = item.label;
        el.append(check, label);
        if (item.hint) {
          const hint = document.createElement('span');
          hint.className = 'menu-kbd';
          hint.textContent = item.hint;
          el.append(hint);
        }
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          if (item.disabled) return;
          close();
          item.run();
        });
        panel.append(el);
      }
    }
  };

  const show = (items: Item[], x: number, y: number) => {
    root.replaceChildren();
    const panel = document.createElement('div');
    panel.className = 'menu-panel context-menu-panel';
    renderItems(items, panel);
    root.append(panel);
    root.classList.add('active');
    open = true;
    // Keep the menu on screen; open submenus to the left near the right edge.
    const rect = panel.getBoundingClientRect();
    const left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 4));
    const top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 4));
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
    root.classList.toggle('flip', left + rect.width + 280 > window.innerWidth);
    root.classList.toggle('lift', top + rect.height + 200 > window.innerHeight);
  };

  // ---------- atom ----------

  const atomItems = (id: number): Item[] => {
    const ed = host.editor;
    const atom = ed.getMolecule().getAtom(id)!;
    const el = atom.element;
    const label = ed.getLabel(id);
    const name = label !== undefined ? `Group ${label}` : `${el.name} (${atom.isotope ? isotopeText(atom.isotope, el.symbol) : el.symbol})`;

    const charge: Item = {
      kind: 'sub',
      label: `Charge${atom.charge ? `: ${chargeText(atom.charge)}` : ''}`,
      items: CHARGES.map((c) => ({
        kind: 'item' as const,
        label: chargeText(c),
        checked: atom.charge === c,
        run: apply(() => ed.setAtomCharge(id, c)),
      })),
    };

    const isotopeRows: Item[] = [
      { kind: 'item', label: 'Natural abundance', checked: atom.isotope === 0, run: apply(() => ed.setAtomIsotope(id, 0)) },
      { kind: 'sep' },
      ...el.isotopes.map(
        (iso): Item => ({
          kind: 'item',
          label: isotopeText(iso.massNumber, el.symbol) + (el.symbol === 'H' && iso.massNumber === 2 ? '  (D)' : el.symbol === 'H' && iso.massNumber === 3 ? '  (T)' : ''),
          hint: iso.abundance > 0 ? `${iso.abundance < 0.01 ? iso.abundance.toPrecision(2) : +iso.abundance.toFixed(2)} %` : 'not natural',
          title: `${iso.massNumber}${el.symbol}: ${iso.mass.toFixed(6)} u`,
          checked: atom.isotope === iso.massNumber,
          run: apply(() => ed.setAtomIsotope(id, iso.massNumber)),
        })
      ),
      { kind: 'sep' },
      {
        kind: 'custom',
        build: (closeMenu) => {
          const row = document.createElement('label');
          row.className = 'context-menu-input';
          row.textContent = 'Mass number';
          const input = document.createElement('input');
          input.type = 'number';
          input.min = String(el.atomicNumber);
          input.max = '400';
          input.step = '1';
          input.placeholder = String(el.getMostAbundantIsotope()?.massNumber ?? '');
          if (atom.isotope) input.value = String(atom.isotope);
          input.addEventListener('click', (e) => e.stopPropagation());
          input.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Escape') closeMenu();
            if (e.key !== 'Enter') return;
            const n = input.value.trim() === '' ? 0 : Number(input.value);
            if (!Number.isInteger(n) || n < 0 || (n > 0 && n < el.atomicNumber) || n > 400) {
              host.notice(`Mass number for ${el.symbol} must be a whole number from ${el.atomicNumber} up (empty = natural)`);
              return;
            }
            closeMenu();
            apply(() => ed.setAtomIsotope(id, n))();
          });
          row.append(input);
          return row;
        },
      },
    ];
    const isotope: Item = {
      kind: 'sub',
      label: `Isotope${atom.isotope ? `: ${isotopeText(atom.isotope, el.symbol)}` : ''}`,
      items: isotopeRows,
    };

    const centre = label === undefined && isCipStereocentre(ed, id);
    const current = cipLabel(ed, id);
    const hasStereoBonds = ed.stereoBondsAt(id).length > 0;
    const notCentre = 'Not a stereocentre: it needs four different substituents (CIP rules 1–2)';
    const setConfig = (target: 'R' | 'S') =>
      apply(() => ed.setAtomConfiguration(id, target, cipLabel), `Could not draw ${target} here: add or move a bond first`);
    const group = atom.stereoGroup;
    const sameGroup = (g: StereoGroup | null) =>
      g === null ? group === null : group !== null && g.kind === group.kind && (g.kind === 'abs' || g.group === group.group);
    const groupItem = (g: StereoGroup | null, text: string, hint?: string): Item => ({
      kind: 'item',
      label: text,
      hint,
      checked: sameGroup(g),
      run: apply(() => ed.setAtomStereoGroup(id, g)),
    });
    const nAnd = ed.maxStereoGroup('and');
    const nOr = ed.maxStereoGroup('or');
    const range = (n: number) => Array.from({ length: n + 1 }, (_, i) => i + 1);
    const stereo: Item = {
      kind: 'sub',
      label: `Stereo${current ? `: ${current}` : ''}${group ? ` ${stereoGroupLabel(group)}` : ''}`,
      items: [
        { kind: 'item', label: 'R', checked: current === 'R', disabled: !centre, title: centre ? 'Rectus: wedge/hash so the centre is R' : notCentre, run: setConfig('R') },
        { kind: 'item', label: 'S', checked: current === 'S', disabled: !centre, title: centre ? 'Sinister: wedge/hash so the centre is S' : notCentre, run: setConfig('S') },
        {
          kind: 'item',
          label: 'Unspecified',
          hint: 'remove wedges',
          checked: centre && !current,
          disabled: !hasStereoBonds,
          run: apply(() => ed.setAtomConfiguration(id, null, cipLabel)),
        },
        { kind: 'sep' },
        { kind: 'header', label: 'Enhanced stereo' },
        groupItem(null, 'No group'),
        groupItem({ kind: 'abs', group: 0 }, 'abs', 'absolute'),
        ...range(nAnd).map((n) => groupItem({ kind: 'and', group: n }, `&${n}`, n > nAnd ? 'new · racemic' : 'racemic')),
        ...range(nOr).map((n) => groupItem({ kind: 'or', group: n }, `or${n}`, n > nOr ? 'new · relative' : 'relative')),
      ],
    };

    return [
      { kind: 'header', label: name },
      charge,
      isotope,
      stereo,
      { kind: 'sep' },
      { kind: 'item', label: 'Delete atom', hint: 'Del', run: apply(() => ed.deleteAtom(id)) },
    ];
  };

  // ---------- bond ----------

  const bondItems = (a: number, b: number): Item[] => {
    const ed = host.editor;
    const molecule = ed.getMolecule();
    const bond = molecule.getBond(a, b)!;
    const sym = (id: number) => ed.getLabel(id) ?? molecule.getAtom(id)!.element.symbol;
    const single = bond.type === BondType.SINGLE;
    const orders: Array<[BondType, string]> = [
      [BondType.SINGLE, 'Single'],
      [BondType.DOUBLE, 'Double'],
      [BondType.TRIPLE, 'Triple'],
    ];
    const orderName = bond.type === BondType.AROMATIC ? 'Aromatic' : orders.find(([t]) => t === bond.type)?.[1] ?? '';
    const styles: Array<[BondChirality, string, string]> = [
      [BondChirality.NONE, 'Plain', ''],
      [BondChirality.WEDGE, 'Wedge', 'up'],
      [BondChirality.HASH, 'Hash', 'down'],
      [BondChirality.EITHER, 'Wavy', 'either / both'],
    ];
    const onlySingle = 'Only single bonds can be wedged';
    return [
      { kind: 'header', label: `Bond ${sym(bond.atomId1)}–${sym(bond.atomId2)}` },
      {
        kind: 'sub',
        label: `Bond order: ${orderName}`,
        items: orders.map(([t, text]) => ({
          kind: 'item' as const,
          label: text,
          checked: bond.type === t,
          run: apply(() => ed.setBondOrder(a, b, t)),
        })),
      },
      {
        kind: 'sub',
        label: 'Stereo bond',
        items: [
          ...styles.map(
            ([c, text, hint]): Item => ({
              kind: 'item',
              label: text,
              hint,
              checked: bond.chirality === c,
              disabled: !single && c !== BondChirality.NONE,
              title: !single && c !== BondChirality.NONE ? onlySingle : undefined,
              run: apply(() => ed.setBondStereo(a, b, c)),
            })
          ),
          { kind: 'sep' },
          {
            kind: 'item',
            label: 'Flip narrow end',
            disabled: bond.chirality === BondChirality.NONE,
            title: 'Move the stereocentre (narrow end) to the other atom',
            run: apply(() => ed.flipBondStereo(a, b)),
          },
        ],
      },
      { kind: 'sep' },
      { kind: 'item', label: 'Delete bond', hint: 'Del', run: apply(() => ed.deleteBond(a, b)) },
    ];
  };

  // Close on any click elsewhere, Escape, scrolling or resizing.
  document.addEventListener('pointerdown', (e) => {
    if (open && !root.contains(e.target as Node)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') close();
  });
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);

  return {
    openForAtom: (id, x, y) => {
      if (host.editor.getMolecule().hasAtom(id)) show(atomItems(id), x, y);
    },
    openForBond: (a, b, x, y) => {
      if (host.editor.getMolecule().getBond(a, b)) show(bondItems(a, b), x, y);
    },
    close,
    isOpen: () => open,
  };
}
