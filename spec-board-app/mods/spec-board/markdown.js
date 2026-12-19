// Escapes unescaped `|` inside GFM table inline code spans (and overflowing
// double-quoted strings). Per GFM, `|` splits table cells before inline code
// spans are parsed; splitting a code span leaves an unpaired backtick that
// inverts later spans and triggers a UTF-8 boundary panic in gpui-kit's
// inline_flow.rs when wrapping a multi-byte character such as `→`.
//
// Uses native indexOf jumps and regex replace so large documents stay well
// inside QuickJS's per-render timeout.

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const DELIM_CELL = /^\s*:?-{1,}:?\s*$/;
const BLOCK_BREAK = /^\s{0,3}(?:#{1,6}(?:\s|$)|>)/;
const PIPE_RE = /(\\*)(\|)/g;

function splitEol(line) {
  return line.endsWith("\r")
    ? { body: line.slice(0, -1), eol: "\r" }
    : { body: line, eol: "" };
}

function isEscaped(str, index) {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && str[i] === "\\"; i--) slashes++;
  return (slashes & 1) === 1;
}

function matchFenceOpen(line) {
  const m = FENCE_OPEN.exec(line);
  if (!m) return null;
  const marker = m[1];
  const info = m[2];
  if (marker[0] === "`" && info.includes("`")) return null;
  return { char: marker[0], len: marker.length };
}

function isFenceClose(line, fence) {
  const m = FENCE_OPEN.exec(line);
  if (!m) return false;
  return m[1][0] === fence.char && m[1].length >= fence.len && /^\s*$/.test(m[2]);
}

function isDelimiterRow(line) {
  if (!line.includes("|")) return false;
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !isEscaped(s, s.length - 1)) s = s.slice(0, -1);
  if (!s.length) return false;
  return s.split("|").every((cell) => DELIM_CELL.test(cell));
}

function countTableCols(line) {
  let s = line.trim();
  if (!s.length) return 0;
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !isEscaped(s, s.length - 1)) s = s.slice(0, -1);
  let pipes = 0;
  let idx = s.indexOf("|");
  while (idx >= 0) {
    if (!isEscaped(s, idx)) pipes++;
    idx = s.indexOf("|", idx + 1);
  }
  return pipes + 1;
}

function escapeUnescapedPipes(str) {
  if (!str.includes("|")) return str;
  return str.replace(PIPE_RE, (m, slashes) => ((slashes.length & 1) ? m : slashes + "\\|"));
}

function backtickRunLength(str, start) {
  let end = start;
  while (end < str.length && str[end] === "`") end++;
  return end - start;
}

function findClosingTicks(str, from, len) {
  let i = str.indexOf("`", from);
  while (i >= 0) {
    const run = backtickRunLength(str, i);
    if (run === len) return i;
    i = str.indexOf("`", i + run);
  }
  return -1;
}

function escapeCodeSpanPipes(line) {
  let i = line.indexOf("`");
  if (i < 0) return line;
  let out = "";
  let last = 0;
  while (i >= 0) {
    if (isEscaped(line, i)) {
      i = line.indexOf("`", i + 1);
      continue;
    }
    const len = backtickRunLength(line, i);
    const close = findClosingTicks(line, i + len, len);
    if (close >= 0) {
      const bodyStart = i + len;
      const body = line.slice(bodyStart, close);
      if (body.includes("|")) {
        const escaped = escapeUnescapedPipes(body);
        if (escaped !== body) {
          out += line.slice(last, bodyStart) + escaped;
          last = close;
        }
      }
      i = line.indexOf("`", close + len);
    } else {
      i = line.indexOf("`", i + len);
    }
  }
  return last === 0 ? line : out + line.slice(last);
}

function findClosingQuote(line, from) {
  let i = from;
  while (i < line.length) {
    const q = line.indexOf('"', i);
    if (q < 0) return -1;
    const t = line.indexOf("`", i);
    if (t >= 0 && t < q) {
      if (isEscaped(line, t)) {
        i = t + 1;
        continue;
      }
      const len = backtickRunLength(line, t);
      const close = findClosingTicks(line, t + len, len);
      i = close >= 0 ? close + len : t + len;
      continue;
    }
    if (isEscaped(line, q)) {
      i = q + 1;
      continue;
    }
    return q;
  }
  return -1;
}

function escapeQuotedPipes(line) {
  let out = "";
  let last = 0;
  let i = 0;
  while (i < line.length) {
    const q = line.indexOf('"', i);
    if (q < 0) break;
    const t = line.indexOf("`", i);
    if (t >= 0 && t < q) {
      if (isEscaped(line, t)) {
        i = t + 1;
        continue;
      }
      const len = backtickRunLength(line, t);
      const close = findClosingTicks(line, t + len, len);
      i = close >= 0 ? close + len : t + len;
      continue;
    }
    if (isEscaped(line, q)) {
      i = q + 1;
      continue;
    }
    const close = findClosingQuote(line, q + 1);
    if (close < 0) break;
    const body = line.slice(q + 1, close);
    if (body.includes("|")) {
      const escaped = escapeUnescapedPipes(body);
      if (escaped !== body) {
        out += line.slice(last, q + 1) + escaped;
        last = close;
      }
    }
    i = close + 1;
  }
  return last === 0 ? line : out + line.slice(last);
}

function escapeTableRowPipes(line, expectedCols) {
  const pass1 = escapeCodeSpanPipes(line);
  if (countTableCols(pass1) <= expectedCols) return pass1;
  return escapeQuotedPipes(pass1);
}

export function sanitizeMarkdown(text) {
  if (typeof text !== "string" || !text.includes("|")) return text;
  const lines = text.split("\n");
  let fence = null;
  let changed = false;

  for (let i = 0; i < lines.length; i++) {
    const cur = splitEol(lines[i]);
    if (fence) {
      if (isFenceClose(cur.body, fence)) fence = null;
      continue;
    }
    const open = matchFenceOpen(cur.body);
    if (open) {
      fence = open;
      continue;
    }
    if (i + 1 >= lines.length || !cur.body.includes("|")) continue;
    const next = splitEol(lines[i + 1]);
    if (!isDelimiterRow(next.body)) continue;

    const expectedCols = countTableCols(next.body);
    const headerOut = escapeTableRowPipes(cur.body, expectedCols);
    if (headerOut !== cur.body) {
      lines[i] = headerOut + cur.eol;
      changed = true;
    }

    let j = i + 2;
    for (; j < lines.length; j++) {
      const row = splitEol(lines[j]);
      if (!row.body.trim() || !row.body.includes("|")) break;
      if (matchFenceOpen(row.body) || BLOCK_BREAK.test(row.body)) break;
      const rowOut = escapeTableRowPipes(row.body, expectedCols);
      if (rowOut !== row.body) {
        lines[j] = rowOut + row.eol;
        changed = true;
      }
    }
    i = j - 1;
  }

  return changed ? lines.join("\n") : text;
}
