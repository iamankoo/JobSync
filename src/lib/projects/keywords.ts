/**
 * Keyword text helpers shared by the Profile form, the server validation and the matcher. Pure (no I/O, safe in the browser).
 */

/** "Voice AI, RAG; Backend Engineering" -> ["Voice AI", "RAG", "Backend Engineering"]. Splits on comma, semicolon, pipe and line breaks; trims; drops empties and case-insensitive repeats (the first spelling wins). */
export function splitKeywords(text: string | undefined | null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of (text ?? "").split(/[,;|\r\n]+/)) {
    const k = part.replace(/\s+/g, " ").trim();
    if (!k) continue;
    const key = k.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(k);
  }
  return out;
}

/**
 * The comparison form of a keyword: lower case, punctuation that only separates words ("-", "_", "/", ".") becomes a space, "&" becomes "and",
 * other symbols are dropped. "C++" and "C#" become "cpp" and "csharp" so they are not lost with the symbols.
 * "Full-stack", "full stack" and "FULL STACK" all give "full stack".
 */
export function normalizeKeyword(text: string): string {
  return text
    .toLowerCase()
    .replace(/\bc\+\+/g, "cpp")
    .replace(/\bc#/g, "csharp")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
