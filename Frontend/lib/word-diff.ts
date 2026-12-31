/** A stretch of text that both versions share, that was taken out, or that was put in. */
export interface DiffPart {
  type: "same" | "removed" | "added";
  text: string;
}

/**
 * The words that differ between two versions of a text, in reading order. A
 * paragraph break counts as a word of its own, so paragraphs stay visible.
 */
export function diffWords(before: string, after: string): DiffPart[] {
  const split = (text: string) => text.match(/\n+|[^\S\n]+|[^\s]+/g) ?? [];
  const a = split(before);
  const b = split(after);
  // What the two start and end with in common needs no comparing.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);

  // Longest common subsequence: common[i][j] of x from i and y from j.
  const width = y.length + 1;
  const common = new Uint16Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      common[i * width + j] =
        x[i] === y[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);

  const parts: DiffPart[] = [];
  let removed = "";
  let added = "";
  const flush = () => {
    if (removed) parts.push({ type: "removed", text: removed });
    if (added) parts.push({ type: "added", text: added });
    removed = added = "";
  };
  const same = (text: string) => {
    flush();
    const last = parts[parts.length - 1];
    if (last?.type === "same") last.text += text;
    else parts.push({ type: "same", text });
  };
  if (head) same(a.slice(0, head).join(""));
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      // A lone space between two changed words belongs to the change.
      const inside = x[i] === " " && (removed || added) && x[i + 1] !== y[j + 1];
      if (inside) {
        if (removed) removed += " ";
        if (added) added += " ";
      } else same(x[i]);
      i += 1;
      j += 1;
    } else if (j >= y.length || (i < x.length && common[(i + 1) * width + j] >= common[i * width + j + 1])) removed += x[i++];
    else added += y[j++];
  }
  if (tail) same(a.slice(a.length - tail).join(""));
  flush();
  return parts;
}

/** How many separate corrections a diff holds: a word replaced by another is one. */
export function countChanges(parts: DiffPart[]): number {
  return parts.filter((part, i) => part.type !== "same" && !(part.type === "added" && parts[i - 1]?.type === "removed")).length;
}
