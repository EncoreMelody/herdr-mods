import { CAPABILITIES, MOD_BY_PANEL_ID, TIMEOUTS, hasDrafts, isGuest } from "./protocol.js";
import { applyPushed } from "./guest-sync.js";
import { lookOf, sameLook } from "./look.js";
import { createRpcClient } from "./rpc-client.js";
import { recordDiagnostic } from "./diagnostics.js";
import { isPowerDockEligible, liveContext, panelBlock, powerDockOff, publishMovable, reconcileGit, switchLocal, uid, visiblePanel } from "./bar-bridge.js";
import { beginMove, beginReturn, commitMove, commitReturn, failOrCancelMove,
  isStaleReply, normalizeState, onCompanionExited, onCompanionReady, onSourceFlushed, reconcileContext } from "./state-machine.js";

const failure = code => ({ ok: false, code: code || "TIMEOUT" });
export function createPrimaryController({ api, name, mods, mkdir, entries = () => [], client = createRpcClient }) {
  const primaryAppHome = api.appHome().replace(/[\\/]+$/, "");
  const companionHome = primaryAppHome.replace(/[\\/][^\\/]+$/, "/herdr-power-dock");
  const targetCommand = name + ".pd-sync", dir = primaryAppHome + "/data/power-dock";
  const get = key => api.shared("power-dock." + key);
  const put = (key, value) => api.setShared("power-dock." + key, value);
  const disabled = () => api.shared("herdr-mods.disabled") || [];
  const read = () => normalizeState(get("routing"));
  const save = state => put("routing", state);
  const off = () => powerDockOff(disabled()) || !mods()?.has("power-dock");
  let started = false, closed = false, rollbackSent = false, timer, signature;
  const responses = new Map(), cancelled = new Set(), committing = new Set();

  function reset() {
    const state = read(), next = onCompanionExited(state).state;
    next.context = get("context");
    next.panels.changes.originalContentByLayout = state.panels.changes.originalContentByLayout || {};
    save(next);
  }
  function notice(data) {
    put("pendingNotice", data);
    api.openOverlay({ mod: "power-dock", kind: "dialog", width: 460, height: 260, props: { role: "notice" } });
  }
  function work(cx, fn, pinned = read().activeHost) {
    cx.spawn(async cx => {
      const rpc = client({ primaryAppHome, companionHome, readTextFile: api.readTextFile, execFn: api.exec,
        fetchFn: fetch, getHelperHost: () => get("helperHost"), coreEnabled: () =>
          !disabled().includes("powermods-core") && api.shared("powermods-core.daemon") !== false,
        scheduleFn: (ms, fn) => cx.timer.after(ms, fn) });
      try {
        const conn = await rpc.resolveHost(pinned);
        const send = (route, body, timeoutMs) => conn ? rpc.request({ ...conn, path: "/power-dock/" + route,
          method: body ? "POST" : "GET", body, timeoutMs }) : Promise.resolve(failure("UNREACHABLE"));
        await fn({ cx, conn, send });
      } finally { rpc.dispose(); }
    });
  }
  function log(params, result) {
    return recordDiagnostic({ io: { readTextFile: api.readTextFile,
      writeTextFile: async (file, text) => api.writeTextFile(file, text, await api.readTextFile(file)), mkdir },
      filePath: dir + "/diagnostics.primary-bar.json",
      source: "primary-bar", rawEvent: { reqId: params.reqId, projectHash: get("context")?.projectHash,
        role: "primary", panel: params.panelId, step: params.step,
        outcome: result.ok ? "ok" : "error", code: result.code, elapsedMs: Date.now() - params.at } });
  }
  function command(send, kind, params) {
    const { panelId, projectRev, reqId, mode, draftRevision } = params;
    const props = isGuest(panelId) ? entries().find(e => e.id === panelId)?.props : undefined;
    return send("command", { to: "companion", command: { id: uid(), reqId, kind, projectRev, ts: Date.now(),
      payload: { panelId, modName: MOD_BY_PANEL_ID[panelId], mode, draftRevision, props } } });
  }

  async function inbox({ cx, send, conn }) {
    const state = read();
    if (!state.companionOpen) return;
    const box = await send("inbox?role=primary");
    if (read().helperInstanceId !== state.helperInstanceId) return;
    if (!conn || !box.ok || box.helperInstanceId !== state.helperInstanceId || !box.companionRunning) {
      if (box.ok && (!box.companionRunning || box.helperInstanceId !== state.helperInstanceId)) reset();
      else await checkLocation(cx);
      return;
    }
    for (const reply of box.acks) {
      if (!isStaleReply(read(), reply)) responses.set(reply.reqId, reply);
    }
    for (const cmd of box.commands) {
      if (cmd.kind === "syncShared") applyPushed(api, cmd.payload);
      if (cmd.kind === "syncView") showView(cx, cmd.payload);
      if (cmd.kind === "prepareReturn" && cmd.projectRev === get("context")?.projectRev)
        action(cx, { action: "return", panelId: cmd.payload.panelId, target: cmd.payload.target });
    }
  }
  // An action in the companion (Go to tab, Start agent) chose another terminal: the main window shows it.
  // A space that the companion just made reaches this window a moment later.
  function showView(cx, view, tries = 10) {
    const { space, pane } = view || {};
    if ((space && !api.spaces().some(s => s.id === space)) || (pane && !api.panes().some(p => p.pane === pane))) {
      if (tries && !closed) cx.timer.after(200, cx => showView(cx, view, tries - 1));
      return;
    }
    if (space && !api.spaces().some(s => s.id === space && s.active)) api.run("space.select", { id: space });
    if (pane && api.focused()?.pane !== pane) api.run("pane.focus", { pane });
  }
  async function identify(home) {
    try {
      const r = await api.exec("pwsh", ["-NoProfile", "-File", primaryAppHome + "/mods/power-dock/win-window.ps1",
        "-Action", "identify", "-ProfileDir", home], { timeout: 4000 });
      return JSON.parse(r.stdout);
    } catch { return null; }
  }
  async function checkLocation(cx, panelId) {
    const instance = read().helperInstanceId, other = await identify(companionHome);
    if (closed || instance !== read().helperInstanceId) return;
    if (other && other.code === "COMPANION_NOT_RUNNING") {
      reset();
      if (panelId) switchLocal(api, panelId, true, entries());
      return;
    }
    const state = read();
    for (const p of Object.values(state.panels)) {
      if (p.owner === "companion" || p.reqId) Object.assign(p, { state: "uncertain", reqId: null });
    }
    save(state);
    if (panelId) notice({ panelId, kind: "uncertain", message: "Close the companion window and retry to resume locally.",
      actions: ["open-local", "dismiss-notice"] });
  }

  async function flush(cx, params, timeout) {
    if (isGuest(params.panelId)) return { ok: true, draftRevision: 0 };
    const { panelId, reqId } = params, end = Date.now() + timeout;
    put("flushRequest", { ...get("flushRequest"), [panelId]: { reqId, requestedAt: Date.now() } });
    if (params.visible && hasDrafts(panelId)) api.run(MOD_BY_PANEL_ID[panelId] + ".pd-flush");
    while (Date.now() < end && !cancelled.has(reqId) && !isStaleReply(read(), params)) {
      const reply = get("flushAck")?.[panelId];
      if (reply?.reqId === reqId) return reply;
      await cx.sleep(25);
    }
    return timeout === TIMEOUTS.flushUnmountedMs ? { ok: true, draftRevision: 0 } : failure();
  }

  const placeholder = panelId => panelBlock(api.layout(), panelId)?.content?.props?.role === "moved-placeholder";
  // The bar puts a Git panel back in the layout on its next render. A dialog opened before that shows the placeholder.
  async function showDialog(cx, panelId) {
    for (let i = 0; i < 40 && !closed && placeholder(panelId); i++) await cx.sleep(50);
    if (closed) return;
    if (placeholder(panelId)) switchLocal(api, panelId, true, entries());
    else api.run(name + ".dialog-" + panelId);
  }

  async function transfer(job, params, timeout) {
    const { send, cx, conn } = job;
    const { reqId, panelId, returning } = params;
    const stale = () => closed || off() || isStaleReply(read(), params);
    const stopped = () => stale() || cancelled.has(reqId);
    let result = failure(), placed = false;
    try {
      if (!conn || stopped()) { result = failure("UNREACHABLE"); return; }
      if (!returning) {
        const details = await send("ensure", { primaryAppHome, companionHome, targetCommand, context: get("context"),
          capabilities: CAPABILITIES, requiredPanelId: panelId, targetDisplay: get("targetDisplay") || "auto",
          prefs: { lang: api.shared("herdr-mods.lang"), disabled: disabled() } }, TIMEOUTS.coldLaunchMs);
        if (!details.ok) { result = details; return; }
        if (off()) { await send("close-companion", { reason: "disabled" }); return; }
        const { primaryPid, primaryStartTicks, helperInstanceId } = details;
        save({ ...read(), companionOpen: true, activeHost: conn.host, primaryPid, primaryStartTicks, helperInstanceId });
        if (stopped()) return;
        params.step = "flush";
        const ack = await flush(cx, params, timeout);
        if (!ack.ok || stopped()) { result = failure(ack.code); return; }
        params.draftRevision = ack.draftRevision;
        save(onSourceFlushed(read(), { ...params, ok: true }).state);
      }
      params.step = returning ? "return" : "place";
      placed = true;
      const queued = await command(send, returning ? "prepareReturn" : "placeTentative", params);
      if (!queued.ok) { result = queued; return; }
      const end = Date.now() + (!isGuest(panelId) && get("context")?.machine ? TIMEOUTS.remoteMoveMs : TIMEOUTS.warmMoveMs);
      while (!responses.has(reqId) && !stopped() && Date.now() < end) {
        await cx.sleep(80);
        if (!responses.has(reqId) && !stopped()) await inbox(job);
      }
      const ack = responses.get(reqId);
      if (stopped() || !ack?.ok || ack.kind !== (returning ? "returnReady" : "ready")) {
        result = failure(ack?.code); return;
      }
      const state = returning ? onSourceFlushed(read(), ack).state : read();
      save(onCompanionReady(state, ack).state);
      params.step = "commit";
      committing.add(reqId);
      result = await command(send, returning ? "commitReturn" : "commitMove", params);
      if (!result.ok || stale()) return;
      save((returning ? commitReturn : commitMove)(read(), { ...params, groupId: ack.groupId }).state);
      if (returning && params.target === "dialog") await showDialog(cx, panelId);
      else switchLocal(api, panelId, returning, entries());
    } catch { result = failure("WRITE_FAILED"); }
    finally {
      if (!result.ok && placed) await command(send, returning ? "abortReturn" : "abortTentative", params);
      if (!result.ok && !stale()) {
        save(failOrCancelMove(read(), { ...params, code: result.code, uncertain: committing.has(reqId) }).state);
        if (!cancelled.has(reqId)) notice({ panelId, mode: params.mode, kind: "error",
          message: "PowerDock could not complete the transfer (" + result.code + ").",
          actions: ["retry", "open-local", "dismiss-notice"] });
      }
      responses.delete(reqId);
      committing.delete(reqId);
      cancelled.delete(reqId);
      await log(params, result);
    }
  }

  function action(cx, request) {
    const previous = get("pendingNotice"), panelId = request.panelId || previous?.panelId;
    const state = read(), panel = state.panels[panelId];
    const kind = request.action;
    if (kind === "dismiss-notice") { put("pendingNotice", null); return; }
    if (!panel || off()) return;
    if (kind === "cancel") {
      if (panel.reqId && !committing.has(panel.reqId)) cancelled.add(panel.reqId);
      return;
    }
    if (panel.reqId) return;
    if (panel.state === "uncertain") { cx.spawn(cx => checkLocation(cx, panelId)); return; }
    if (kind === "focus" && panel.owner === "companion") {
      work(cx, async job => {
        const raised = await job.send("window", { action: "raise" }, 6000);
        if (raised.ok) await command(job.send, "selectPanel", { panelId, projectRev: panel.projectRev, reqId: uid() });
        else await inbox(job);
      });
      return;
    }
    if (kind === "open-local" && panel.owner === "primary") return switchLocal(api, panelId, true, entries());
    if (!isPowerDockEligible(panelId, { root: api.layout(), mods: mods(), disabled: disabled(), routing: state, entries: entries() })) return;
    const returning = kind === "return" || (panel.owner === "companion" && ["retry", "open-local"].includes(kind));
    const mode = request.mode || (kind.startsWith("move-") ? kind.slice(5) : previous?.mode || "tab");
    if (!["tab", "beside", "below"].includes(mode)) return;
    // The panel would pause there and never answer.
    if (!returning && !isGuest(panelId) && get("context")?.supported === false) {
      notice({ panelId, mode, kind: "error", message: "The panel stays in the main window.",
        actions: ["open-local", "dismiss-notice"] });
      return;
    }
    // "direct": the person chose to open panels in PowerDock, so the click is the answer.
    if (!returning && !state.firstMoveSeen && !request.direct && kind !== "continue-move") {
      notice({ kind: "first-move", panelId, mode }); return;
    }
    put("pendingNotice", null);
    const params = { mode, panelId, reqId: uid(), projectRev: get("context")?.projectRev || 0,
      at: Date.now(), returning, target: request.target, visible: visiblePanel(api, panelId), step: "ensure" };
    const next = (returning ? beginReturn : beginMove)({ ...state, firstMoveSeen: state.firstMoveSeen || !request.direct }, params);
    if (!next.effects.length) return;
    save(next.state);
    work(cx, job => transfer(job, params, next.effects[0].timeoutMs));
  }

  function render(root, cx) {
    if (!mods()) return false;
    const state = read();
    publishMovable(api, { root, mods: mods(), disabled: disabled(), routing: state, entries: entries() });
    if (off()) {
      if (state.companionOpen && !rollbackSent) {
        rollbackSent = true;
        work(cx, ({ send }) => send("close-companion", { reason: "disabled" }), state.activeHost);
      }
      if (state.companionOpen || Object.values(state.panels).some(p => p.reqId)) reset();
      return reconcileGit(api, root, read(), name);
    }
    rollbackSent = false;
    const current = { ...liveContext(api), look: lookOf(api) }, key = JSON.stringify(current);
    if (signature !== key) {
      signature = key;
      timer?.cancel();
      const apply = cx => {
        if (closed || off()) return;
        const prior = get("context");
        // A change of terminal in the same project moves only the view, and a change of theme only the look:
        // they must not cancel a transfer.
        const same = prior && Object.keys(current).every(k => k === "view" || k === "look" || prior[k] === current[k]);
        const sameView = JSON.stringify(prior?.view) === JSON.stringify(current.view);
        const context = { ...current, projectRev: (prior?.projectRev || 0) + (same ? 0 : 1) };
        if (!same || !sameView || !sameLook(prior?.look, current.look) || !read().context) put("context", context);
        if (!same || !read().context) {
          save(reconcileContext(read(), context).state);
        }
        if (read().companionOpen) work(cx, async job => {
          await job.send("context", { context, targetCommand });
          await inbox(job);
        });
      };
      if (!started && !state.companionOpen) apply(cx);
      else timer = cx.timer.after(TIMEOUTS.coalesceMs, apply);
    }
    if (!started && state.companionOpen) cx.spawn(async cx => {
      const owner = await identify(primaryAppHome);
      if (!closed && owner?.ok && (owner.pid !== state.primaryPid || owner.startTicks !== state.primaryStartTicks)) reset();
    });
    started = true;
    const pending = get("barAction");
    if (pending) {
      put("barAction", null);
      if (Date.now() - pending.at < 30000) action(cx, pending);
    }
    return reconcileGit(api, root, read(), name);
  }

  function handle(c, cx) {
    if (!String(c).startsWith("pd-")) return false;
    if (!started) render(api.layout(), cx);
    const [kind, panelId, mode] = c.split(":");
    if (kind === "pd-status") cx.spawn(async () => {
      const path = dir + "/status.json";
      await mkdir(dir, { recursive: true });
      await api.writeTextFile(path, JSON.stringify({ ...read(), targetCommand, ts: Date.now() }), await api.readTextFile(path));
    });
    else if (kind === "pd-sync" && read().companionOpen) work(cx, inbox);
    else if (kind === "pd-move") action(cx, { action: "move-" + mode, mode, panelId });
    else if (kind === "pd-return") action(cx, { action: "return", panelId, target: mode });
    else if (kind === "pd-cancel") action(cx, { action: "cancel", panelId });
    return true;
  }
  return { render, handle, close() { closed = true; timer?.cancel(); } };
}
