// Team Vault store: keeps one vault's index current through injected host file
// functions, so it runs the same in Buzz (ctx.host) and in Node tests.
import {
  AGENTS_PATH,
  BINDING_PATH,
  MAX_NOTE_BYTES,
  NOTE_SUFFIX,
  VaultIndex,
  buildNote,
  isExcluded,
  isIgnoredPath,
  readBinding,
  relativePath,
  toPosix,
} from "./core.js";

const decoder = new TextDecoder("utf-8");

/**
 * host: { listFiles(dir, { suffix }) -> [{ path, mtimeMs }], readFile(path) -> Uint8Array }
 * Paths from listFiles are absolute; the store keeps vault-relative posix paths.
 */
export function createVaultStore(root, host, { now = () => Date.now() } = {}) {
  const index = new VaultIndex();
  const seen = new Map(); // rel -> mtimeMs
  const listeners = new Set();
  let binding = null;
  let agentsGuide = null;
  let state = { status: "idle", error: null, refreshedAt: 0, skipped: 0 };
  let running = null;

  const emit = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        console.error("Team Vault listener failed", error);
      }
    }
  };

  async function scan() {
    const listed = await host.listFiles(root, { suffix: NOTE_SUFFIX });
    // The binding note names folders to leave out; read it first so they never enter the index.
    const bindingFile = listed.find((file) => relativePath(root, file.path) === BINDING_PATH);
    let exclude = binding?.exclude ?? [];
    if (bindingFile && seen.get(BINDING_PATH) !== bindingFile.mtimeMs) {
      try {
        exclude = readBinding(decoder.decode(await host.readFile(bindingFile.path))).exclude;
      } catch {
        // Unreadable: keep the previous list.
      }
    }
    const present = new Set();
    let changed = false;
    let skipped = 0;
    for (const file of listed) {
      const rel = relativePath(root, file.path);
      if (!rel || isIgnoredPath(rel) || isExcluded(rel, exclude)) continue;
      present.add(rel);
      if (seen.get(rel) === file.mtimeMs) continue;
      let bytes;
      try {
        bytes = await host.readFile(file.path);
      } catch {
        skipped++;
        continue;
      }
      if (bytes.byteLength > MAX_NOTE_BYTES) {
        skipped++;
        continue;
      }
      index.set(buildNote(rel, decoder.decode(bytes), file.mtimeMs));
      seen.set(rel, file.mtimeMs);
      changed = true;
    }
    for (const rel of [...seen.keys()])
      if (!present.has(rel)) {
        seen.delete(rel);
        index.delete(rel);
        changed = true;
      }
    const bindingNote = index.get(BINDING_PATH);
    binding = bindingNote ? readBinding(`---\n${bindingNote.frontmatterRaw}\n---\n`) : null;
    agentsGuide = index.get(AGENTS_PATH)?.body ?? null;
    index.prepare();
    return { changed, skipped };
  }

  /** Rescans changed files. Concurrent callers share one scan. */
  function refresh() {
    if (running) return running;
    running = (async () => {
      const first = state.status === "idle" || state.status === "error";
      if (first) {
        state = { ...state, status: "loading" };
        emit();
      }
      try {
        const { changed, skipped } = await scan();
        state = { status: "ready", error: null, refreshedAt: now(), skipped };
        if (changed || first) emit();
      } catch (error) {
        state = { ...state, status: "error", error: error instanceof Error ? error.message : String(error), refreshedAt: now() };
        emit();
      } finally {
        running = null;
      }
      return state;
    })();
    return running;
  }

  /** Refreshes when the last scan is older than `maxAgeMs`, then answers. */
  async function fresh(maxAgeMs = 10000) {
    const age = now() - state.refreshedAt;
    // A negative age means the clock moved back since the scan: rescan.
    if (state.status !== "ready" || age < 0 || age > maxAgeMs) await refresh();
    return state;
  }

  return {
    root: toPosix(root),
    index,
    refresh,
    fresh,
    state: () => state,
    binding: () => binding,
    agentsGuide: () => agentsGuide,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
