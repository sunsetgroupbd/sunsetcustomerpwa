// Nominee relation options. Spouse is included because it is commonly allowed
// in nomination forms even though it is not a blood relation; in-law relations
// are intentionally left to the "Others" custom field.

export const OTHER_RELATION_VALUE = '__other__';

export const NOMINEE_RELATIONS: string[] = [
  // Spouse
  'Husband',
  'Wife',

  // Parents
  'Father',
  'Mother',

  // Children
  'Son',
  'Daughter',

  // Grandparents
  'Grandfather (Paternal)',
  'Grandmother (Paternal)',
  'Grandfather (Maternal)',
  'Grandmother (Maternal)',

  // Grandchildren
  'Grandson',
  'Granddaughter',

  // Great-grandparents
  'Great-Grandfather',
  'Great-Grandmother',

  // Siblings
  'Brother',
  'Sister',

  // Uncles / aunts (blood relations only)
  "Uncle (Father's Brother)",
  "Uncle (Mother's Brother)",
  "Aunt (Father's Sister)",
  "Aunt (Mother's Sister)",

  // Nephews / nieces
  "Nephew (Brother's Son)",
  "Niece (Brother's Daughter)",
  "Nephew (Sister's Son)",
  "Niece (Sister's Daughter)",

  // Cousins
  "Cousin (Paternal Uncle's Child)",
  "Cousin (Paternal Aunt's Child)",
  "Cousin (Maternal Uncle's Child)",
  "Cousin (Maternal Aunt's Child)",
];

export const NOMINEE_RELATION_OPTIONS = [
  { value: '', label: 'Select relation' },
  ...NOMINEE_RELATIONS.map((relation) => ({ value: relation, label: relation })),
  { value: OTHER_RELATION_VALUE, label: 'Others' },
];

export const isKnownRelation = (value?: string | null): boolean =>
  !!value && NOMINEE_RELATIONS.includes(value);
