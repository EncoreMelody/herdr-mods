// Lightweight zero-throw accessor for the optional local helper daemon exposed by powermods-core.

export function localDaemon() {
  try {
    const d = globalThis.powermods?.daemon;
    if (!d || typeof d.available !== "function" || typeof d.contextProbe !== "function") return null;
    return d.available() ? d : null;
  } catch {
    return null;
  }
}
