import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { parseArgs } from "node:util";
import { alive, atomicJson, createPowerDockHelper } from "./helper-core.mjs";
import { PROTOCOL_VERSION } from "./protocol.js";

const { values } = parseArgs({ options: Object.fromEntries(
  ["data-dir", "primary-home", "companion-home", "diag-path"].map(key => [key, { type: "string" }])) });
const dataDir = values["data-dir"];
const primaryHome = values["primary-home"];
const companionHome = values["companion-home"];
if (!dataDir || !primaryHome || !companionHome) process.exit(2);
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
process.chdir(dataDir);
const lock = path.join(dataDir, "helper.lock");
const discovery = path.join(dataDir, "helper.json");
const startedAt = Date.now();
const helperInstanceId = randomUUID();
const token = randomBytes(32).toString("hex");

function acquire(retry = true) {
  try {
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt }), { flag: "wx", mode: 0o600 });
    return true;
  } catch (err) {
    if (err.code !== "EEXIST" || !retry) return false;
    try {
      const { pid } = JSON.parse(fs.readFileSync(lock, "utf8"));
      if (!Number.isSafeInteger(pid) || pid <= 0 || alive(pid)) return false;
      // Serialize reclaimers of this dead owner. Never unlink another launcher's lock.
      const claim = lock + ".reclaim-" + pid;
      fs.linkSync(lock, claim);
      try {
        if (JSON.parse(fs.readFileSync(lock, "utf8")).pid !== pid) return false;
        fs.unlinkSync(lock);
        return acquire(false);
      } finally {
        fs.unlinkSync(claim);
      }
    } catch { return false; }
  }
}

if (!acquire()) process.exit(0);
process.on("exit", () => {
  for (const file of [discovery, lock]) {
    try {
      const owner = JSON.parse(fs.readFileSync(file, "utf8"));
      if (owner.pid === process.pid && owner.startedAt === startedAt) fs.unlinkSync(file);
    } catch { continue; }
  }
});

async function serve(req, res) {
  const reply = (status, body) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (req.headers.origin !== undefined || req.headers.host !== "127.0.0.1:" + port)
    return reply(403, { ok: false, code: "FORBIDDEN" });
  const supplied = Buffer.from(req.headers["x-powerdock-token"] || "");
  if (supplied.length !== token.length || !timingSafeEqual(supplied, Buffer.from(token, "utf8")))
    return reply(401, { ok: false, code: "UNAUTHORIZED" });
  if (!req.url.startsWith("/power-dock/")) return reply(404, { ok: false, code: "NOT_FOUND" });
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 524288) {
      req.resume();
      return reply(413, { ok: false, code: "CAPACITY_EXCEEDED" });
    }
    chunks.push(chunk);
  }
  const body = size ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  const result = await helper.handleRequest({ method: req.method, url: req.url, body });
  reply(result.status, result.body);
  if (req.url === "/power-dock/ensure" && !helper.hasActiveCompanion()) stopIfIdle();
}

const server = http.createServer((req, res) => {
  serve(req, res).catch(() => {
    res.writeHead(400);
    res.end(JSON.stringify({ ok: false, code: "CORRUPT_JSON" }));
  });
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
let idle;
function stopIfIdle(delay = 500) {
  clearTimeout(idle);
  idle = setTimeout(() => {
    if (!helper.hasActiveCompanion()) {
      helper.dispose();
      server.close();
    }
  }, delay);
}
const helper = createPowerDockHelper({ dataDir, primaryHome, companionHome, diagPath: values["diag-path"],
  helperInstanceId, token, port, onCompanionExit: stopIfIdle });
atomicJson(discovery, { version: 1, port, pid: process.pid, token, helperInstanceId,
  protocolVersion: PROTOCOL_VERSION, startedAt });
stopIfIdle(15000);
