/** Forgiving name search: finds parts of words ("dine", "chi") and small spelling mistakes ("sardinas"). */
export const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function distance(a: string, b: string) {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length];
}

/** 0 = the typed text is inside the name, 1 = close enough with a typo, null = no match. */
export function matchRank(query: string, name: string): 0 | 1 | null {
  const n = norm(name);
  const words = n.split(/[^a-z0-9]+/).filter(Boolean);
  let rank: 0 | 1 = 0;
  for (const t of norm(query).split(/\s+/).filter(Boolean)) {
    if (n.includes(t)) continue;
    if (t.length < 4) return null;
    const tol = t.length >= 7 ? 2 : 1;
    if (!words.some((w) => distance(t, w) <= tol || distance(t, w.slice(0, t.length)) <= tol)) return null;
    rank = 1;
  }
  return rank;
}
