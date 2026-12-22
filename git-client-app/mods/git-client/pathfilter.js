// The match rules of the changed-files filter (filefilter.js), with no Herdr import so node can test them.
// A query is words separated by spaces: every word must be in the path, in any order and any case.
// Plain: the word as it is. Fuzzy: its letters in the same order, with other letters between them.

/** True when the characters of `word` are in `text` in the same order. */
export function isSubsequence(word, text) {
  let i = 0;
  for (let j = 0; i < word.length && j < text.length; j++) if (text[j] === word[i]) i++;
  return i === word.length;
}

export const queryWords = (query) => String(query ?? "").toLowerCase().replace(/\\/g, "/").split(/\s+/).filter(Boolean);

/** The items of `list` (paths, or files with a `path`) that match, in the order of the list. */
export function filterFiles(list, query, fuzzy) {
  const words = queryWords(query);
  if (!words.length) return list;
  return list.filter((item) => {
    const path = (typeof item === "string" ? item : item.path).toLowerCase();
    return words.every((w) => (fuzzy ? isSubsequence(w, path) : path.includes(w)));
  });
}
