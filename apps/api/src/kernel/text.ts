/**
 * Deterministic Arabic orthographic normalization (FR-17, FR-22).
 * Unifies hamza forms, taa marbuta, alif maqsura, removes diacritics & tatweel.
 */
export function normalizeArabic(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
