import { adfToMarkdown } from "./adf.js";

// The cached page crosses the overlay boundary. Keep the full text without the nested ADF tree.
export function prepareDescription(fields) {
  fields.description = adfToMarkdown(fields.description);
  return fields.description;
}

export function openIssuePage(open, issue, base, cached) {
  if (cached) {
    try {
      return open("issues", { ...base, page: cached });
    } catch {
      // Let the dialog fetch the page if the overlay rejected the cached data.
    }
  }
  try {
    return open("issues", { ...base, page: null });
  } catch (error) {
    if (base.list.length === 1 && base.list[0] === issue && !Object.keys(base.kids).length) throw error;
    return open("issues", { ...base, list: [issue], kids: {}, page: null });
  }
}
