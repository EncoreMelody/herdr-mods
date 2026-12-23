// OpenCode TUI plugin: report this TUI's agent state to Herdr through OSC 7501.
//
// Herdr (the herdr-app window) shows an agent in its Agents panel when the
// terminal's program reports a state (OSC 7501): "working", "blocked", "idle"
// (or "done", "error"). Any OpenCode TUI that runs inside a Herdr terminal
// becomes an agent this way, however it was started (Herdr's + menu, a tab,
// `opencode` typed into a shell pane).
//
// Emitted sequence: ESC ] 7501 ; state=<state> : app=opencode BEL
// (state and app are sub-fields separated by ":", not ";".)
//
// The state machine mirrors Herdr's own opencode pipe integration: the shown
// session's root subtree is working while any of its sessions runs, blocked
// while it waits on a permission or a question, idle otherwise. Output is
// written only when the state changes.
//
// Registered in OpenCode's `cli.json` (V2) or `tui.jsonc` (V1). Remove that
// entry to disable.

const APP = "opencode";
let lastState;

function emit(state) {
  if (state !== "working" && state !== "blocked" && state !== "idle") return;
  if (state === lastState) return;
  if (!process.stdout?.isTTY) return;
  lastState = state;
  try {
    process.stdout.write("\x1b]7501;state=" + state + ":app=" + APP + "\x07");
  } catch {
    // no terminal (a check run, a pipe): nothing to report
  }
}

export default { id: "herdr.osc-status", setup, tui };

// ---------------------------------------------------------------------------
// OpenCode V2 TUI plugin API: api.ui.router, api.data.session/..., api.data.listen
// ---------------------------------------------------------------------------
function setup(api) {
  let disposed = false;
  let selected;
  let state = "idle";
  let blockers = new Map();
  const sessions = new Map();
  // Event callbacks may precede cache updates. Retain each delta until the
  // cache reflects it, so late hydration cannot undo a reply or lose an ask.
  const blockerChanges = new Map();

  function root(id) {
    const seen = new Set();
    while (typeof id === "string" && !seen.has(id)) {
      seen.add(id);
      const session = api.data.session.get(id) ?? sessions.get(id);
      if (!session) return;
      if (!session.parentID) return id;
      id = session.parentID;
    }
  }

  function current() {
    try {
      const route = api.ui.router.current();
      return route.type === "session" ? root(route.sessionID) : undefined;
    } catch {
      return undefined;
    }
  }

  function publish() {
    if (disposed) return;
    emit(blockers.size ? "blocked" : state);
  }

  function changeBlocker(id, kind, requestID, present) {
    if (typeof requestID !== "string") return;
    const key = `${kind}:${requestID}`;
    blockerChanges.set(key, { id, kind, present });
    if (present) blockers.set(key, id);
    else blockers.delete(key);
  }

  function reconcileBlockers() {
    const next = new Map();
    const hydrated = new Set();
    let members;
    try {
      members = new Set([selected, ...(api.data.session.family(selected) ?? []), ...blockers.values()]);
    } catch {
      return false;
    }
    for (const member of members) {
      if (root(member) !== selected) continue;
      for (const kind of ["permission", "form"]) {
        let items;
        try {
          items = api.data.session[kind].list(member);
        } catch {
          items = undefined;
        }
        if (items === undefined) {
          for (const [key, owner] of blockers) {
            if (owner === member && key.startsWith(`${kind}:`)) next.set(key, owner);
          }
          continue;
        }
        hydrated.add(`${kind}:${member}`);
        for (const item of items) next.set(`${kind}:${item.id}`, member);
      }
    }
    for (const [key, change] of blockerChanges) {
      if (hydrated.has(`${change.kind}:${change.id}`) && next.has(key) === change.present) {
        blockerChanges.delete(key);
      } else if (change.present) {
        next.set(key, change.id);
      } else {
        next.delete(key);
      }
    }
    const changed = (blockers.size > 0) !== (next.size > 0) || blockers.size !== next.size;
    blockers = next;
    return changed;
  }

  function syncSelection() {
    if (disposed) return;
    const id = current();
    if (id !== selected) {
      selected = id;
      blockerChanges.clear();
      if (id) {
        try {
          state = api.data.session.status(id) === "running" ? "working" : "idle";
        } catch {
          state = "idle";
        }
      } else {
        state = "idle";
      }
    }
    reconcileBlockers();
    publish();
  }

  function receive({ details: event }) {
    if (disposed) return;
    const data = event?.data;
    if (data == null) return;
    if (event.type === "session.created") {
      sessions.set(data.sessionID, { id: data.sessionID, parentID: data.parentID });
    }
    if (event.type === "session.deleted") {
      sessions.delete(data.sessionID);
      for (const [key, owner] of blockers) if (owner === data.sessionID) blockers.delete(key);
      for (const [key, change] of blockerChanges) {
        if (change.id === data.sessionID) blockerChanges.delete(key);
      }
      syncSelection();
      return;
    }
    syncSelection();
    const id = event.type === "form.created" ? data.form?.sessionID : data.sessionID;
    if (!selected || root(id) !== selected) return;
    switch (event.type) {
      case "permission.asked":
        changeBlocker(id, "permission", data.id, true);
        break;
      case "permission.replied":
        changeBlocker(id, "permission", data.requestID, false);
        break;
      case "form.created":
        changeBlocker(id, "form", data.form?.id, true);
        break;
      case "form.replied":
      case "form.cancelled":
        changeBlocker(id, "form", data.id, false);
        break;
      case "session.execution.started":
        if (id !== selected) return;
        state = "working";
        break;
      case "session.execution.succeeded":
      case "session.execution.interrupted":
        if (id !== selected) return;
        state = "idle";
        break;
      case "session.execution.failed":
        if (id !== selected) return;
        state = "blocked";
        break;
      default:
        return;
    }
    publish();
  }

  let unsubscribe;
  try {
    unsubscribe = api.data.listen(receive);
  } catch {
    unsubscribe = () => {};
  }
  syncSelection();
  emit("idle");
  const poll = setInterval(syncSelection, 250);
  poll.unref?.();
  return () => {
    disposed = true;
    clearInterval(poll);
    try {
      unsubscribe();
    } catch {}
    sessions.clear();
    blockers.clear();
    blockerChanges.clear();
  };
}

// ---------------------------------------------------------------------------
// OpenCode V1 TUI plugin API: api.event, api.client, api.route, api.state
// ---------------------------------------------------------------------------
async function tui(api) {
  let disposed = false;
  let context;

  function routeID() {
    try {
      const route = api.route.current;
      return route?.name === "session" ? route.params?.sessionID : undefined;
    } catch {
      return undefined;
    }
  }

  function root(id, get) {
    const seen = new Set();
    while (typeof id === "string" && !seen.has(id)) {
      seen.add(id);
      if (id === context?.boundary) return id;
      const session = get(id);
      if (!session) return id;
      if (!session.parentID) return id;
      id = session.parentID;
    }
  }

  function state(ctx) {
    if (ctx.settled) return "idle";
    for (const request of ctx.blockers.values()) {
      if (root(request.sessionID, (s) => ctx.sessions.get(s) ?? api.state.session.get(s)) === ctx.selected) return "blocked";
    }
    if (ctx.errors.has(ctx.selected)) return "blocked";
    for (const id of ctx.statuses.keys()) {
      if (root(id, (s) => ctx.sessions.get(s) ?? api.state.session.get(s)) === ctx.selected) return "working";
    }
    if (ctx.hydrated) {
      const owners = new Set([...ctx.statuses.keys(), ...[...ctx.blockers.values()].map((r) => r.sessionID)]);
      let resolved = true;
      for (const id of owners) {
        if (root(id, (s) => ctx.sessions.get(s) ?? api.state.session.get(s)) === undefined) resolved = false;
      }
      if (resolved && ctx.selected) return "idle";
    }
    return undefined;
  }

  function publish(ctx) {
    if (disposed || ctx !== context || !ctx.selected) return;
    const value = state(ctx);
    if (value !== undefined) emit(value);
  }

  async function read(request) {
    try {
      const result = await request({ signal: AbortSignal.timeout(5_000), throwOnError: true });
      return result?.data;
    } catch {
      return undefined;
    }
  }

  async function hydrate(ctx) {
    if (ctx.loading) return;
    ctx.loading = true;
    try {
      const statuses = await read((o) => api.client.session.status(undefined, o));
      if (!statuses || typeof statuses !== "object" || Array.isArray(statuses)) return;
      ctx.statuses = new Map(Object.entries(statuses)
        .filter(([, status]) => status?.type === "busy" || status?.type === "retry"));
      ctx.hydrated = true;
      publish(ctx);
    } finally {
      ctx.loading = false;
    }
  }

  function apply(ctx, event) {
    const data = event.properties;
    if (!data) return;
    const id = data.sessionID ?? data.info?.id;
    if (typeof id !== "string") return;
    switch (event.type) {
      case "session.created":
      case "session.updated":
        if (data.info) ctx.sessions.set(id, data.info);
        break;
      case "session.deleted":
        ctx.sessions.delete(id);
        ctx.statuses.delete(id);
        ctx.errors.delete(id);
        ctx.blockers.clear();
        if (ctx.selected === id) ctx.settled = true;
        break;
      case "session.status":
      case "session.idle": {
        const status = event.type === "session.idle" ? "idle" : data.status?.type;
        if (status === "busy" || status === "retry") {
          ctx.statuses.set(id, status);
          ctx.errors.delete(id);
        } else if (status === "idle") {
          ctx.statuses.delete(id);
          ctx.errors.delete(id);
        }
        break;
      }
      case "session.error":
        if (data.error?.name !== "MessageAbortedError") ctx.errors.add(id);
        break;
      case "permission.asked":
      case "question.asked":
        if (typeof data.id === "string") ctx.blockers.set(`${event.type.split(".")[0]}:${data.id}`, data);
        break;
      case "permission.replied":
      case "question.replied":
      case "question.rejected":
        ctx.blockers.delete(`${event.type.split(".")[0]}:${data.requestID}`);
        break;
    }
  }

  function syncSelection(reset = false) {
    if (disposed) return;
    const id = routeID();
    if (reset || id !== context?.route) {
      if (typeof id !== "string" || !id) {
        context = undefined;
        lastState = undefined;
        emit("idle");
        return;
      }
      const boundary = context?.settled ? undefined : context?.selected;
      const ctx = {
        route: id, boundary, selected: undefined, sessions: new Map(),
        statuses: new Map(), blockers: new Map(), errors: new Set(),
        hydrated: false, loading: false, settled: false,
      };
      context = ctx;
      const ancestor = root(id, (s) => ctx.sessions.get(s) ?? api.state.session.get(s));
      if (ancestor) {
        ctx.boundary = ancestor === boundary ? boundary : ancestor;
        ctx.selected = ancestor;
      }
      void hydrate(ctx);
    }
    const ctx = context;
    if (!ctx) return;
    if (!ctx.selected) {
      const ancestor = root(ctx.route, (s) => ctx.sessions.get(s) ?? api.state.session.get(s));
      if (ancestor) {
        ctx.selected = ancestor;
        ctx.boundary = ancestor;
      }
    }
    publish(ctx);
  }

  const subscriptions = [
    "session.created", "session.updated", "session.deleted", "session.status", "session.idle", "session.error",
    "permission.asked", "permission.replied", "question.asked", "question.replied", "question.rejected",
  ].map((type) => {
    try {
      return api.event.on(type, (event) => {
        if (disposed) return;
        const ctx = context;
        if (ctx) apply(ctx, event);
        syncSelection();
      });
    } catch {
      return () => {};
    }
  });
  for (const type of ["server.connected", "server.instance.disposed", "global.disposed"]) {
    try {
      subscriptions.push(api.event.on(type, () => syncSelection(true)));
    } catch {}
  }
  const poll = setInterval(syncSelection, 250);
  poll.unref?.();
  api.lifecycle?.onDispose?.(() => {
    disposed = true;
    clearInterval(poll);
    for (const unsubscribe of subscriptions) {
      try {
        unsubscribe();
      } catch {}
    }
  });
  syncSelection();
  emit("idle");
}
