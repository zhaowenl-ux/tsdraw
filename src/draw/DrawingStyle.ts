/**
 * Defines visual style for molecular drawings
 * Controls colors, fonts, line widths, and rendering options
 */
export class DrawingStyle {
  // Atom styling
  atomColor: string = '#000000';           // Atom label color
  atomFontFamily: string = 'Arial, sans-serif';
  atomFontSize: number = 14;               // Pixels (about 0.47 of a 30 px bond; ACS 1996 would be 21)
  atomFontWeight: string = 'normal';
  atomRadius: number = 20;                 // Pixels (for selection, not drawing)

  // Bond styling
  bondColor: string = '#000000';
  bondWidth: number = 1.25;                // Pixels (ACS: 0.6 pt line : 14.4 pt bond)
  doubleLineSpacing: number = 0.09;        // Ratio of bond length, each line from the axis (gap between lines = 2x, i.e. 18%)
  /** Offset double bonds: how far the shorter second line is pulled in at each end (ratio of bond length). */
  doubleInnerInset: number = 0.15;
  tripleLineSpacing: number = 0.20;        // Ratio of bond length
  aromaticDashLength: number = 4;          // Pixels
  aromaticDashSpacing: number = 4;         // Pixels

  // Bond stereochemistry
  wedgeWidth: number = 4;                  // Pixels at end (ACS: 2.0 pt bold width : 14.4 pt bond)
  hashLineSpacing: number = 3;
  /** Aromatic rings: inner circle (true) or Kekulé alternating bonds (false). Display only. */
  aromaticCircles: boolean = false;
  /** Label stereocentres with R/S and their enhanced-stereo group (abs, &1, or1). */
  showStereoLabels: boolean = true;
  /** Colour atom symbols by element (CPK); false draws them in atomColor (black). */
  colorAtomLabels: boolean = false;

  // Implicit hydrogens
  showImplicitHydrogens: boolean = false;
  hydrogenColor: string = '#333333';
  hydrogenFontSize: number = 12;

  // Formal charges
  chargeColor: string = '#CC0000';         // Red for charges
  chargeFontSize: number = 10;

  // Selection and highlighting
  selectionColor: string = '#0066FF';      // Blue
  selectionWidth: number = 2;
  hoverColor: string = '#FF9900';          // Orange
  hoverWidth: number = 2;

  // Background
  backgroundColor: string = '#FFFFFF';
  gridLineColor: string = '#EEEEEE';
  gridLineWidth: number = 0.5;
  showGrid: boolean = false;

  // Layout and spacing
  bondLength: number = 30;                 // Pixels (average C-C bond)
  atomSpacing: number = 1.5;               // Bond length multiplier for spacing

  // Rendering options
  antiAlias: boolean = true;
  quality: 'low' | 'medium' | 'high' = 'high';

  constructor(defaults?: Partial<DrawingStyle>) {
    if (defaults) {
      Object.assign(this, defaults);
    }
  }

  /**
   * Get a dark theme variant
   */
  static darkTheme(): DrawingStyle {
    return new DrawingStyle({
      atomColor: '#FFFFFF',
      bondColor: '#FFFFFF',
      backgroundColor: '#1a1a1a',
      gridLineColor: '#333333',
      chargeColor: '#FF6666',
      hydrogenColor: '#CCCCCC',
      selectionColor: '#00AAFF',
      hoverColor: '#FFAA00',
    });
  }

  /**
   * Get a light theme variant (default)
   */
  static lightTheme(): DrawingStyle {
    return new DrawingStyle();
  }

  /**
   * Get a publication theme (high quality, minimal colors)
   */
  static publicationTheme(): DrawingStyle {
    return new DrawingStyle({
      atomColor: '#000000',
      bondColor: '#000000',
      bondWidth: 1.2,
      atomFontSize: 12,
      hydrogenFontSize: 10,
      backgroundColor: '#FFFFFF',
      showImplicitHydrogens: true,
      quality: 'high',
    });
  }

  /**
   * Get a colorful theme (element colors)
   */
  static colorfulTheme(): DrawingStyle {
    return new DrawingStyle({
      atomFontSize: 14,
      atomRadius: 25,
      quality: 'high',
    });
  }

  /** Colour for an atom symbol: by element when colorAtomLabels is on, otherwise atomColor. */
  atomLabelColor(symbol: string): string {
    return this.colorAtomLabels ? DrawingStyle.getElementColor(symbol) : this.atomColor;
  }

  /**
   * Get element-specific color (CPK color scheme)
   * https://en.wikipedia.org/wiki/CPK_coloring
   */
  static getElementColor(symbol: string): string {
    const elementColors: { [key: string]: string } = {
      'H': '#404040',  // Dark grey (white, as in 3D models, is invisible on the page)
      'C': '#909090',  // Gray
      'N': '#3050F8',  // Blue
      'O': '#FF0D0D',  // Red
      'F': '#90E050',  // Light green
      'P': '#FF7F00',  // Orange
      'S': '#FFFF30',  // Yellow
      'Cl': '#1FF01F', // Green
      'Br': '#A62929', // Brown
      'I': '#940094',  // Purple
      'B': '#FFB5B5',  // Light red
      'Na': '#AB5CF2', // Purple
      'Mg': '#61A6FF', // Light blue
      'Al': '#C8A1FF', // Lavender
      'Si': '#F0C8A0', // Light brown
      'K': '#66339F',  // Dark purple
      'Ca': '#3DFF00', // Green
      'Fe': '#FF6611', // Orange-red
      'Cu': '#C88033', // Copper
      'Zn': '#7D80B0', // Gray-blue
    };

    return elementColors[symbol] || '#C0C0C0'; // Silver default
  }

  /**
   * Clone this style with optional overrides
   */
  clone(overrides?: Partial<DrawingStyle>): DrawingStyle {
    const cloned = new DrawingStyle(this);
    if (overrides) {
      Object.assign(cloned, overrides);
    }
    return cloned;
  }

  /**
   * Convert to JSON
   */
  toJSON(): Record<string, any> {
    const obj: any = {};
    for (const key of Object.keys(this)) {
      obj[key] = (this as any)[key];
    }
    return obj;
  }
}
