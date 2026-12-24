// The paper sizes a printed sheet or document can have, in points (72 to the inch), with the number Excel's files
// give each (code). Spreadsheet and TOMLIN Write both offer these.
export type Paper = 'a4' | 'letter' | 'legal' | 'a3';
export const PAPERS: Record<Paper, { label: string; w: number; h: number; code: number }> = {
  a4: { label: 'A4 (210 × 297 mm)', w: 595.28, h: 841.89, code: 9 },
  letter: { label: 'Letter (8.5 × 11 in)', w: 612, h: 792, code: 1 },
  legal: { label: 'Legal (8.5 × 14 in)', w: 612, h: 1008, code: 5 },
  a3: { label: 'A3 (297 × 420 mm)', w: 841.89, h: 1190.55, code: 8 },
};
