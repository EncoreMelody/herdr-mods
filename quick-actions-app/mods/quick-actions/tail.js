// Retain the visible rows and the line count. The complete job log stays on disk.
const LIMIT = 600;

export function visibleOutput(text, previous, skipped = 0) {
  const lines = text.trimEnd().split(/\r?\n/);
  const cut = skipped + Math.max(0, lines.length - LIMIT);
  const shown = lines.slice(-LIMIT);
  if (previous && previous.cut === cut && previous.lines.length === shown.length &&
      shown.every((line, i) => line === previous.lines[i])) return previous;
  return { lines: shown, cut };
}

// For growing files the next read starts at the first visible line. Count earlier
// lines on the initial read only. A replacement or truncation resets the cursor.
const SCRIPT = String.raw`
const fs = require("node:fs");
const [file, limit, old] = JSON.parse(process.argv[1]);
const fd = fs.openSync(file, "r");
const { dev, ino, birthtimeMs, size, mtimeMs } = fs.fstatSync(fd);
const id = [dev, ino, birthtimeMs].join("/");
if (old && old.id === id && size === old.size && mtimeMs === old.mtimeMs) {
  process.stdout.write("null");
} else {
  // A restarted job may have replaced the content of the same file.
  function sample(end) {
    const bytes = Buffer.alloc(Math.min(128, end));
    fs.readSync(fd, bytes, 0, bytes.length, end - bytes.length);
    return bytes.toString("base64");
  }
  const growing = old && old.id === id && size > old.size && sample(old.size) === old.sample;
  let pos = growing ? old.pos : 0;
  let cut = growing ? old.cut : 0;
  const buf = Buffer.allocUnsafe(65536);
  // Ignore trailing whitespace before counting visible lines, including long blank runs.
  let end = size;
  while (end > pos) {
    const start = Math.max(pos, end - buf.length);
    const n = fs.readSync(fd, buf, 0, end - start, start);
    if (n !== end - start) throw Error("Output truncated");
    const chunk = buf.subarray(0, n).toString();
    const trimmed = chunk.trimEnd();
    if (trimmed) {
      end -= Buffer.byteLength(chunk.slice(trimmed.length));
      break;
    }
    end = start;
  }
  const starts = [pos];
  while (pos < end) {
    const n = fs.readSync(fd, buf, 0, Math.min(end - pos, buf.length), pos);
    if (!n) throw Error("Output truncated");
    for (let i = 0; i < n; i++) if (buf[i] === 10) starts.push(pos + i + 1);
    pos += n;
    if (starts.length > limit) cut += starts.splice(0, starts.length - limit).length;
  }
  pos = starts[0];
  const tail = Buffer.alloc(end - pos);
  for (let i = 0; i < tail.length;) {
    const n = fs.readSync(fd, tail, i, tail.length - i, pos + i);
    if (!n) throw Error("Output truncated");
    i += n;
  }
  process.stdout.write(JSON.stringify({ cursor: { id, size, mtimeMs, pos, cut, sample: sample(size) }, text: tail.toString("utf8") }));
}
fs.closeSync(fd);
`;

export async function fileOutput(path, previous, exec, readTextFile) {
  const cursor = previous?.path === path ? previous.cursor : null;
  try {
    const result = await exec("node", ["-e", SCRIPT, JSON.stringify([path, LIMIT, cursor])], { timeout: 10000 });
    if (result.code === 0) {
      const next = JSON.parse(result.stdout);
      if (!next) return previous;
      const output = visibleOutput(next.text, previous, next.cursor.cut);
      output.path = path;
      output.cursor = next.cursor;
      return output;
    }
  } catch { /* Node is optional. */ }
  const text = await readTextFile(path).catch(() => null);
  return visibleOutput(text ?? "", previous);
}
