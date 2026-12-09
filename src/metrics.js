// Team Vault usage metrics (phase 3): proposals seen, accepted and rejected on
// this device, and how often each note is injected. Kept in `storage`
// (localStorage in Buzz) per vault; nothing leaves the device.

const MAX_EVENTS = 1000;
const DAY = 24 * 60 * 60 * 1000;

export function createMetrics(storage, key, { now = () => Date.now() } = {}) {
  const empty = () => ({ injections: {}, seen: {}, events: [] });
  const load = () => {
    try {
      const value = JSON.parse(storage?.getItem(key) ?? "null");
      if (value && typeof value === "object") return { ...empty(), ...value };
    } catch {
      // Unreadable: start over.
    }
    return empty();
  };
  const save = (data) => {
    data.events = data.events.slice(-MAX_EVENTS);
    storage?.setItem(key, JSON.stringify(data));
  };

  return {
    /** Counts one injection of each note path, with its time. */
    recordInjection(paths) {
      if (!paths.length) return;
      const data = load();
      for (const path of paths) data.injections[path] = (data.injections[path] ?? 0) + 1;
      data.events.push({ type: "injected", at: now(), count: paths.length, paths });
      save(data);
    },
    /** Remembers when each proposal branch was first seen. */
    recordSeen(branches) {
      const data = load();
      let changed = false;
      for (const branch of branches)
        if (!data.seen[branch]) {
          data.seen[branch] = now();
          changed = true;
        }
      if (changed) save(data);
    },
    recordDecision(type, branch) {
      const data = load();
      data.events.push({ type, branch, at: now() });
      save(data);
    },
    /** The last `days` days: proposals first seen, accepted, rejected, accept rate, injections and top notes. */
    summary(days = 7) {
      const data = load();
      const since = now() - days * DAY;
      const recent = data.events.filter((event) => event.at >= since);
      const accepted = recent.filter((event) => event.type === "accepted").length;
      const rejected = recent.filter((event) => event.type === "rejected").length;
      const recentCounts = {};
      for (const event of recent)
        if (event.type === "injected") for (const path of event.paths ?? []) recentCounts[path] = (recentCounts[path] ?? 0) + 1;
      const topNotes = Object.entries(recentCounts)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 5)
        .map(([path, count]) => ({ path, count }));
      return {
        days,
        proposals: Object.values(data.seen).filter((at) => at >= since).length,
        accepted,
        rejected,
        acceptRate: accepted + rejected ? accepted / (accepted + rejected) : null,
        injections: recent.filter((event) => event.type === "injected").length,
        topNotes,
      };
    },
  };
}
