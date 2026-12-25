import type React from 'react';

/**
 * Typing filters for form fields. Each one removes characters a field must not
 * contain, so they never appear while typing or pasting. No error messages.
 */

const BANGLA_DIGITS = '০১২৩৪৫৬৭৮৯';

/** Bangla digits (০-৯) to English digits (0-9). */
const toEnglishDigits = (value: string) =>
  value.replace(/[০-৯]/g, (d) => String(BANGLA_DIGITS.indexOf(d)));

/**
 * Person names (English or Bangla): letters in any script, spaces, and . - '
 * Digits (0-9, ০-৯) and other symbols are removed.
 */
export const nameOnly = (value: string) =>
  value.replace(/[^\p{L}\p{M}\s.'-]/gu, '').replace(/\s{2,}/g, ' ');

/** Phone numbers: digits, with an optional leading +. At most 14 characters. */
export const phoneOnly = (value: string) => {
  const v = toEnglishDigits(value).trim();
  const plus = v.startsWith('+') ? '+' : '';
  return (plus + v.replace(/\D/g, '')).slice(0, 14);
};

/** NID / passport numbers: letters and digits only, in capitals. */
export const idNumberOnly = (value: string) =>
  toEnglishDigits(value).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 20);

/** Digits only, e.g. TIN. */
export const digitsOnly = (value: string) => toEnglishDigits(value).replace(/\D/g, '');

/** Bank account numbers: digits and hyphens. */
export const accountNumberOnly = (value: string) => toEnglishDigits(value).replace(/[^0-9-]/g, '');

/**
 * Keys a number box must refuse: exponent and sign characters, and the decimal
 * point when only whole numbers are allowed.
 */
export const blockNonNumericKeys = (
  event: React.KeyboardEvent<HTMLInputElement>,
  wholeNumbersOnly = false
) => {
  // Arrow up/down would step the amount (e.g. 0.01 → 0.02); amounts are typed only.
  const blocked = wholeNumbersOnly
    ? ['e', 'E', '+', '-', '.', ',', 'ArrowUp', 'ArrowDown']
    : ['e', 'E', '+', '-', 'ArrowUp', 'ArrowDown'];
  if (blocked.includes(event.key)) event.preventDefault();
};
