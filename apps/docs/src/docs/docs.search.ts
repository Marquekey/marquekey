export interface SearchEntry {
  slug: string;
  title: string;
  description: string;
  headings: string[];
  text: string;
  anchor?: string | undefined;
  method?: string | undefined;
}

const WEIGHTS = { title: 8, headings: 4, description: 2, text: 1 } as const;
const MAX_RESULTS = 12;

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function searchPages(entries: readonly SearchEntry[], query: string) {
  const terms = tokenize(query);
  if (terms.length === 0) {
    return [];
  }
  const results = entries.map((entry) => {
    const fields = {
      title: tokenize(entry.title),
      headings: tokenize(entry.headings.join(" ")),
      description: tokenize(entry.description),
      text: tokenize(entry.text),
    };
    let score = 0;
    for (const term of terms) {
      const termScore = Math.max(
        0,
        ...Object.entries(fields).map(([field, tokens]) =>
          tokens.some((token) => token.startsWith(term)) ? WEIGHTS[field as keyof typeof WEIGHTS] : 0,
        ),
      );
      score = termScore === 0 ? Number.NEGATIVE_INFINITY : score + termScore;
    }
    return {
      slug: entry.slug,
      anchor: entry.anchor,
      method: entry.method,
      title: entry.title,
      description: entry.description,
      score,
    };
  });
  return results
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, MAX_RESULTS);
}
