import { Element } from './Element';
import { Vector3D } from './Vector3D';

/**
 * Enhanced stereochemistry group of a stereocentre (MDL V3000 / ChemDraw convention):
 * - abs: the configuration drawn is the absolute one (single known enantiomer);
 * - and n: a racemic mixture — the centres of group n are drawn relative to each other, both enantiomers present ("&n");
 * - or n: one enantiomer, but which one is unknown ("or n").
 */
export type StereoGroupKind = 'abs' | 'and' | 'or';
export interface StereoGroup {
  kind: StereoGroupKind;
  /** Group number for 'and'/'or' (1, 2, ...); 0 for 'abs'. */
  group: number;
}

/** Short label of a stereo group as drawn next to the atom: abs, &1, or1. */
export function stereoGroupLabel(g: StereoGroup): string {
  return g.kind === 'abs' ? 'abs' : g.kind === 'and' ? `&${g.group}` : `or${g.group}`;
}

/**
 * Represents an atom in a molecule
 * Properties: atom ID in molecule, Element reference, charge, isotope, stereo group, 3D coordinates
 */
export class Atom {
  readonly id: number; // Unique ID within the molecule
  readonly element: Element; // Reference to the Element
  charge: number; // Formal charge
  /** Mass number of a specific isotope (13 for 13C, 2 for deuterium); 0 = natural isotope mixture. */
  isotope: number = 0;
  /** Enhanced stereo group of a stereocentre (abs, &n, or n); null when not set. */
  stereoGroup: StereoGroup | null = null;
  position: Vector3D; // 3D coordinates

  constructor(
    id: number,
    element: Element,
    position: Vector3D = new Vector3D(0, 0, 0),
    charge: number = 0
  ) {
    if (id < 0) {
      throw new Error('Atom ID must be non-negative');
    }

    if (!element.isValidCharge(charge)) {
      console.warn(
        `Charge ${charge} may not be typical for ${element.symbol}, but is allowed`
      );
    }

    this.id = id;
    this.element = element;
    this.position = position;
    this.charge = charge;
  }

  /**
   * Get the atomic number
   */
  getAtomicNumber(): number {
    return this.element.atomicNumber;
  }

  /**
   * Get the element symbol
   */
  getSymbol(): string {
    return this.element.symbol;
  }

  /**
   * Get the element name
   */
  getName(): string {
    return this.element.name;
  }

  /**
   * Get the default valence for this atom's element
   */
  getDefaultValence(): number {
    return this.element.getDefaultValence();
  }

  /**
   * Set the charge (with validation warning)
   */
  setCharge(charge: number): void {
    if (!this.element.isValidCharge(charge)) {
      console.warn(
        `Charge ${charge} may not be typical for ${this.element.symbol}, but is allowed`
      );
    }
    this.charge = charge;
  }

  /**
   * Set the isotope by mass number; 0 (or a negative / non-integer value) means the natural mixture.
   * Mass numbers outside the element's isotope list are allowed, with a warning (they must still be >= Z).
   */
  setIsotope(massNumber: number): void {
    if (!Number.isInteger(massNumber) || massNumber <= 0) {
      this.isotope = 0;
      return;
    }
    if (massNumber < this.element.atomicNumber) {
      throw new Error(`Mass number ${massNumber} is smaller than the atomic number of ${this.element.symbol}`);
    }
    if (!this.element.isKnownIsotope(massNumber)) {
      console.warn(`${massNumber}${this.element.symbol} is not a listed isotope, but is allowed`);
    }
    this.isotope = massNumber;
  }

  /** Exact mass of this atom's isotope, or the element's average atomic weight when no isotope is set. */
  getMass(): number {
    if (this.isotope === 0) return this.element.atomicWeight;
    return this.element.getIsotope(this.isotope)?.mass ?? this.isotope;
  }

  /** Set (or clear, with null) the enhanced stereo group. */
  setStereoGroup(group: StereoGroup | null): void {
    this.stereoGroup = group ? { kind: group.kind, group: group.kind === 'abs' ? 0 : Math.max(1, group.group) } : null;
  }

  /**
   * Set the 3D position
   */
  setPosition(x: number, y: number, z: number = 0): void {
    this.position.x = x;
    this.position.y = y;
    this.position.z = z;
  }

  /**
   * Set position from a Vector3D
   */
  setPositionVector(pos: Vector3D): void {
    this.position = pos.clone();
  }

  /**
   * Get position as a Vector3D
   */
  getPosition(): Vector3D {
    return this.position.clone();
  }

  /**
   * Calculate distance to another atom
   */
  distanceTo(other: Atom): number {
    return this.position.distanceTo(other.position);
  }

  /**
   * Create a copy of this atom
   */
  clone(newId?: number): Atom {
    const copy = new Atom(
      newId !== undefined ? newId : this.id,
      this.element,
      this.position.clone(),
      this.charge
    );
    copy.isotope = this.isotope;
    copy.stereoGroup = this.stereoGroup ? { ...this.stereoGroup } : null;
    return copy;
  }

  /**
   * Convert to JSON-serializable object
   */
  toJSON(): {
    id: number;
    atomicNumber: number;
    symbol: string;
    charge: number;
    isotope?: number;
    stereoGroup?: StereoGroup;
    position: { x: number; y: number; z: number };
  } {
    return {
      id: this.id,
      atomicNumber: this.element.atomicNumber,
      symbol: this.element.symbol,
      charge: this.charge,
      ...(this.isotope ? { isotope: this.isotope } : {}),
      ...(this.stereoGroup ? { stereoGroup: { ...this.stereoGroup } } : {}),
      position: this.position.toJSON(),
    };
  }

  /**
   * Convert to string representation
   */
  toString(): string {
    const chargeStr = this.charge === 0 ? '' : ` ${this.charge > 0 ? '+' : ''}${this.charge}`;
    const isoStr = this.isotope ? `${this.isotope}` : '';
    return `Atom(id=${this.id}, ${isoStr}${this.element.symbol}${chargeStr}, pos=${this.position.toString()})`;
  }
}
