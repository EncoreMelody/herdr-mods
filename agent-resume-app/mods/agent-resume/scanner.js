// Pure scan state machine for agent-resume (no `herdr` imports so unit tests run in Node).

export const SCAN_MS = 3000;
export const EXIT_MS = 10000;
export const NO_HOOK_MS = 10000;
export const INSPECT_BACKOFF_MS = [3000, 6000, 12000, 24000, 48000, 60000];

export function sameFolderNorm(a, b) {
  const norm = (p) => String(p ?? "").replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return !!a && !!b && norm(a) === norm(b);
}

export function sessionStateOf(info) {
  const l = info?.labels ?? {};
  if (info?.status) return "active";
  if (info && l["resume.tried"] && l["resume.tried"] === String(info.pid)) return "failed";
  if (info && String(info.pid) !== l["resume.pid"]) return "waiting";
  return "stopped";
}

export async function refreshPidWith(inspectFn, hcFn, address, livePid = null, recordedPid = null) {
  if (livePid != null && String(livePid) === String(recordedPid ?? "")) return true;
  const info = await inspectFn(address);
  if (!info || !info.status) return false;
  if (String(info.pid) === info.labels?.["resume.pid"]) return true;
  const r = await hcFn(["label", address, `resume.pid=${info.pid}`, "resume.tried="]);
  return r.code === 0;
}

function terminalSig(t) {
  return `${t.status ?? ""}|${JSON.stringify(t.labels ?? {})}`;
}

export class ResumeScanner {
  constructor() {
    this.firstSeen = {}; // "<address>#<pid>" -> ms first seen
    this.active = {}; // address -> true after agent status observed
    this.quietSince = {}; // address -> ms status disappeared
    this.unlabeledSince = {}; // address -> ms unlabeled agent first seen
    this.agentSince = {}; // address -> ms agent started (0: predates mod)
    this.inspectCache = new Map(); // address -> { sig, info, nextAt, step }
    this.scans = 0;
  }

  recordInspect(address, t, info, now) {
    const sig = terminalSig(t);
    const prev = this.inspectCache.get(address);
    const sameSig = prev && prev.sig === sig;
    const step = sameSig ? prev.step + 1 : 0;
    const delay = INSPECT_BACKOFF_MS[Math.min(step, INSPECT_BACKOFF_MS.length - 1)];
    this.inspectCache.set(address, { sig, info: info ?? prev?.info ?? null, nextAt: now + delay, step });
  }

  markExited(address) {
    delete this.active[address];
    delete this.quietSince[address];
    delete this.agentSince[address];
  }

  shouldResumeAfterSettle(info, settleMs, now) {
    const key = `${info.address}#${info.pid}`;
    if (!this.firstSeen[key]) this.firstSeen[key] = now;
    return now - this.firstSeen[key] >= settleMs;
  }

  unlabeledAgents(allTerminals, allAgents, now, noHook, agentForApp) {
    const byAddress = new Map(allTerminals.map((t) => [t.address, t]));
    const found = [];
    const seen = new Set();
    for (const a of allAgents) {
      const agent = agentForApp(a.app);
      const term = byAddress.get(a.address);
      if (!agent || !term || term.parent || term.labels?.["resume.agent"]) continue;
      if (agent !== "codex" && !noHook) continue;
      seen.add(a.address);
      this.unlabeledSince[a.address] ??= this.scans === 0 ? 0 : now;
      const wait = agent === "codex" ? 0 : NO_HOOK_MS;
      if (now - (this.unlabeledSince[a.address] || now - NO_HOOK_MS) >= wait) {
        this.agentSince[a.address] = this.unlabeledSince[a.address];
        found.push({ address: a.address, agent, since: this.unlabeledSince[a.address] });
      }
    }
    for (const address of Object.keys(this.unlabeledSince)) {
      if (!seen.has(address)) delete this.unlabeledSince[address];
    }
    return found;
  }

  plan({ list, terminals, agents, config, now, agentForApp, autoResume }) {
    const toResume = [];
    const toInspect = [];
    let waiting = 0;
    const toCheckExit = [];
    const toRefresh = [];
    const toForget = [];
    const liveAddrs = new Set(list.map((t) => t.address));
    for (const addr of [...this.inspectCache.keys()]) {
      if (!liveAddrs.has(addr)) this.inspectCache.delete(addr);
    }

    const appOf = new Map(agents.map((a) => [a.address, agentForApp(a.app)]));
    for (const t of list) {
      const runs = appOf.get(t.address);
      if (t.status && runs && runs !== t.labels["resume.agent"]) {
        toForget.push(t);
        delete this.active[t.address];
        delete this.agentSince[t.address];
        this.inspectCache.delete(t.address);
        continue;
      }
      if (t.status) {
        if (!this.active[t.address]) {
          if (!(t.address in this.agentSince)) this.agentSince[t.address] = this.scans === 0 ? 0 : now;
          if (t.pid == null || String(t.pid) !== String(t.labels?.["resume.pid"] ?? "")) {
            toRefresh.push(t);
          }
        }
        this.active[t.address] = true;
        delete this.quietSince[t.address];
        this.inspectCache.delete(t.address);
        continue;
      }
      if (this.active[t.address]) {
        this.quietSince[t.address] ??= now;
        if (now - this.quietSince[t.address] >= EXIT_MS) toCheckExit.push(t);
        continue;
      }

      const mayAuto = autoResume(t, list, config);
      if (t.pid != null) {
        const st = sessionStateOf(t);
        if (st === "waiting") {
          if (mayAuto) toResume.push(t);
          else waiting++;
        }
      } else {
        const sig = terminalSig(t);
        let cached = this.inspectCache.get(t.address);
        if (cached && cached.sig !== sig) {
          this.inspectCache.delete(t.address);
          cached = null;
        }
        if (cached?.info) {
          const st = sessionStateOf(cached.info);
          if (st === "waiting") {
            if (mayAuto) toResume.push(t);
            else waiting++;
          } else if (now >= cached.nextAt) {
            toInspect.push(t);
          }
        } else if (!cached || now >= cached.nextAt) {
          toInspect.push(t);
        }
      }
    }

    const toRecord = this.unlabeledAgents(terminals, agents, now, config.noHook, agentForApp);
    const codexTerms = list.filter((t) => t.status && t.labels["resume.agent"] === "codex");
    const toUnname = list.filter((t) => {
      const named = t.labels["namer.session"];
      const current = t.labels["resume.session"];
      return named && current && named !== current && t.labels["herdr.tab"];
    });
    this.scans++;

    const hasAsyncWork =
      toForget.length > 0 ||
      toCheckExit.length > 0 ||
      toRefresh.length > 0 ||
      toRecord.length > 0 ||
      codexTerms.length > 0 ||
      toUnname.length > 0 ||
      toResume.length > 0 ||
      toInspect.length > 0;

    return { toForget, toCheckExit, toRefresh, toRecord, codexTerms, toUnname, toResume, toInspect, waiting, hasAsyncWork };
  }
}
