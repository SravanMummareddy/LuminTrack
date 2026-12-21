/** A phone number as comparable digits, however it was typed: no punctuation,
 *  extension or country code. "+1 (555) 010-2233 x4" → "5550102233". */
export function phoneKey(phone: string): string {
  return phone
    .replace(/(x|ext).*$/i, "")
    .replace(/\D/g, "")
    .slice(-10);
}

/** Same number? Too few digits ("N/A", "tbd") never match. */
export function samePhone(a: string, b: string): boolean {
  const key = phoneKey(a);
  return key.length >= 7 && key === phoneKey(b);
}
