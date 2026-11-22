/**
 * Strictly validates an ISO calendar date string (YYYY-MM-DD) and checks exact UTC age.
 * Handles leap years accurately and rejects impossible dates like 2000-02-30.
 */
export function parseStrictIsoDate(dateStr: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

export function calculateAgeYears(dateStr: string, referenceDate: Date = new Date()): number | null {
  const parsed = parseStrictIsoDate(dateStr);
  if (!parsed) return null;

  const refYear = referenceDate.getUTCFullYear();
  const refMonth = referenceDate.getUTCMonth() + 1;
  const refDay = referenceDate.getUTCDate();

  let age = refYear - parsed.year;
  if (refMonth < parsed.month || (refMonth === parsed.month && refDay < parsed.day)) {
    age -= 1;
  }
  return age;
}

export function isAtLeastAge(dateStr: string, minAge: number, referenceDate: Date = new Date()): boolean {
  const age = calculateAgeYears(dateStr, referenceDate);
  return age !== null && age >= minAge && age <= 130;
}
