# Drawing test results: TSDraw 0.34 and 0.35

Two sets of structures, each pasted into TSDraw as SMILES and checked in the drawing that TSDraw makes. Run on December 31, 2026 on the code at commit `29bae8c` (0.35), and compared with `6e10df4` (0.34).

| Set | | 0.34 | 0.35 |
|---|---|---|---|
| IUPAC examples, 522 structures | right structure | 499 | 511 |
| | legible | 491 | 491 |
| | **pass** | **408** | **464** |
| Public molecules, 300 structures | right structure | 294 | 296 |
| | legible | 255 | 255 |
| | **pass** | **161** | **233** |

No structure that passed in 0.34 fails in 0.35.

## What counts as a pass
All three of these:

1. **Right structure:** atoms, bonds, charges, E/Z and stereocentres, read back with RDKit from the MOL file that TSDraw writes.
2. **Legible:** no atoms on top of each other, crossing bonds, atoms on bonds, groups inside small rings or badly bent rings. A fault counts only when TSDraw's drawing has more of it than RDKit's own drawing of the same molecule.
3. **Style:** nothing that the IUPAC recommendations call wrong or not acceptable, among the rules that the test covers.

Labels without hydrogen (O for OH, N for NH2) are not counted, because TSDraw writes labels that way by choice. Under IUPAC's rules, 149 structures of the first set and 176 of the second have such a label.

## What still fails in 0.35

| Fault | IUPAC set | Public set |
|---|---|---|
| Bonds cross | 17 | 39 |
| Group inside a ring | 1 | 17 |
| Wedge at an inward corner of a large ring | 1 | 13 |
| Bent ring | 12 | 2 |
| Atom on a bond | 2 | 10 |
| Atoms on top of each other | 1 | 7 |
| Unpaired electron lost | 5 | 3 |
| Carbon between two double bonds without a label | 6 | 2 |
| Wedge on a ring bond, or between two stereocentres | 2 | 8 |
| Linear atom drawn bent | 3 | 2 |
| Hydrogen count changed | 4 | 0 |
| E double bond in a ring of 8 or 10 atoms drawn as Z | 2 | 0 |
| Other | 5 | 3 |

One structure can have several faults.

## Limits
- The checks are a script written for this test. IUPAC has not reviewed them, and they cover only part of its rules.
- The IUPAC structures were read from the figures and typed as SMILES by hand, so a few may contain slips. Three uncertain readings are marked in the file.
- The drawings came from TSDraw's own code on a stand-in canvas, not from the app window.
- The public molecules were picked to be hard to draw, so the share that passes is lower than for everyday molecules.
- The hydrogens that 0.35 draws at stereocentres may sit inside a ring. In 10 of the 822 structures one sits inside a ring of five or fewer atoms, which is right but looks crowded. The test does not count that as a fault.

## Files
- `iupac-522.csv`: the structures, the section of the recommendations each one illustrates, and the result for both versions.
- `public-300.csv`: the molecules with their PubChem or ChEMBL number, and the result for both versions.

## Sources
- J. Brecher, Graphical representation standards for chemical structure diagrams (IUPAC Recommendations 2008), Pure Appl. Chem. 2008, 80(2), 277-410, doi 10.1351/pac200880020277. Sections marked GR.
- J. Brecher, Graphical representation of stereochemical configuration (IUPAC Recommendations 2006), Pure Appl. Chem. 2006, 78(10), 1897-1970, doi 10.1351/pac200678101897. Sections marked ST.
- PubChem: 202 of the public molecules.
- ChEMBL: 98 of the public molecules. ChEMBL data is under the Creative Commons Attribution-ShareAlike 3.0 Unported licence, and those rows stay under it.

No figures or text from the IUPAC documents are included.
