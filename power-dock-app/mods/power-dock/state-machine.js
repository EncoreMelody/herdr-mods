import { MOD_BY_PANEL_ID, PROTOCOL_VERSION, TIMEOUTS, hasDrafts, isGuest } from "./protocol.js";

function local(id, projectRev = 0) {
  return { owner: "primary", state: "local", reqId: null, groupId: null, projectRev, modName: MOD_BY_PANEL_ID[id] };
}

export function createControllerState() {
  const panels = {};
  for (const id of Object.keys(MOD_BY_PANEL_ID)) panels[id] = local(id);
  return { version: PROTOCOL_VERSION, companionOpen: false, activeHost: null,
    primaryPid: null, primaryStartTicks: null, helperInstanceId: null, firstMoveSeen: false, panels };
}

// Adds the panels that a routing saved by an older version does not know.
export function normalizeState(saved) {
  const base = createControllerState();
  return saved?.panels ? { ...saved, panels: { ...base.panels, ...saved.panels } } : base;
}

const result = (state, effects = []) => ({ state, effects });
function update(state, id, patch) {
  return { ...state, panels: { ...state.panels, [id]: { ...state.panels[id], ...patch } } };
}

export function isStaleReply(state, reply) {
  const panel = state.panels[reply.panelId];
  return !panel || !panel.reqId || panel.reqId !== reply.reqId || panel.projectRev !== reply.projectRev ||
    (reply.protocolVersion != null && reply.protocolVersion !== PROTOCOL_VERSION);
}

function begin(state, params, returning) {
  const { panelId, reqId, projectRev } = params;
  const panel = state.panels[panelId];
  if (!reqId || panel?.state !== (returning ? "in-companion" : "local") ||
      projectRev < panel.projectRev) return result(state);
  const next = update(state, panelId, { reqId, projectRev, error: null, ready: false, flushed: false,
    state: returning ? "moving-to-primary" : "moving-to-companion" });
  const effect = returning ? { type: "prepareReturn" } : {
    type: "flushRequest", timeoutMs: params.visible && hasDrafts(panelId) ?
      TIMEOUTS.flushMountedMs : TIMEOUTS.flushUnmountedMs };
  return result(next, [{ ...effect, panelId, reqId, projectRev }]);
}

export const beginMove = (state, params) => begin(state, params, false);
export const beginReturn = (state, params) => begin(state, params, true);

export function onSourceFlushed(state, reply) {
  if (isStaleReply(state, reply)) return result(state);
  if (!reply.ok) return failOrCancelMove(state, reply);
  const panel = state.panels[reply.panelId];
  if (panel.flushed) return result(state);
  return result(update(state, reply.panelId, { flushed: true, draftRevision: reply.draftRevision ?? 0 }),
    [{ ...reply, type: panel.owner === "primary" ? "placeTentative" : "returnReady" }]);
}

export function onCompanionReady(state, reply) {
  if (isStaleReply(state, reply)) return result(state);
  if (!reply.ok) return failOrCancelMove(state, reply);
  const panel = state.panels[reply.panelId];
  if (!panel.flushed || panel.ready) return result(state);
  return result(update(state, reply.panelId, { ready: true }),
    [{ ...reply, type: panel.owner === "primary" ? "commitMove" : "commitReturn" }]);
}

function commit(state, params, returning) {
  const { panelId, groupId } = params;
  if (isStaleReply(state, params)) return result(state);
  const panel = state.panels[panelId];
  if (!panel.flushed || !panel.ready || panel.state !== (returning ? "moving-to-primary" : "moving-to-companion"))
    return result(state);
  const next = update(state, panelId, { owner: returning ? "primary" : "companion",
    state: returning ? "local" : "in-companion", reqId: null, groupId: returning ? null : groupId });
  return result({ ...next, companionOpen: true }, [{ type: returning ? "restoreLocal" : "hideLocal", panelId }]);
}

export const commitMove = (state, params) => commit(state, params, false);
export const commitReturn = (state, params) => commit(state, params, true);

export function failOrCancelMove(state, params) {
  if (isStaleReply(state, params)) return result(state);
  const { panelId, code, uncertain } = params;
  const returning = state.panels[panelId].owner === "companion";
  const previous = returning ? "in-companion" : "local";
  const next = update(state, panelId, { state: uncertain ? "uncertain" : previous, reqId: null,
    ready: false, flushed: false, error: code || null });
  return result(next, [{ ...params, type: returning ? "abortReturn" : "abortTentative" }]);
}

export function onCompanionExited(state) {
  const next = createControllerState();
  next.firstMoveSeen = state.firstMoveSeen;
  const effects = [];
  for (const [panelId, panel] of Object.entries(state.panels)) {
    next.panels[panelId].projectRev = panel.projectRev;
    if (panel.state !== "local") effects.push({ type: "resetRouting", panelId });
  }
  return result(next, effects);
}

export function reconcileContext(state, context) {
  if (context.projectRev <= (state.context?.projectRev ?? -1)) return result(state);
  const effects = [];
  for (const [panelId, panel] of Object.entries(state.panels)) {
    // A guest reads the project on its own: a transfer goes on when the person changes the project.
    if (panel.reqId && isGuest(panelId)) continue;
    if (panel.reqId) {
      const cancelled = failOrCancelMove(state, { ...panel, panelId, code: "CONFLICTING_TARGET" });
      state = cancelled.state;
      effects.push(...cancelled.effects);
    }
    state = update(state, panelId, { projectRev: context.projectRev });
  }
  if (state.companionOpen) effects.push({ type: "syncContext", context, delayMs: TIMEOUTS.coalesceMs });
  return result({ ...state, context }, effects);
}
