import { test } from "node:test";
import assert from "node:assert/strict";
import { createMetrics } from "../src/metrics.js";

const memory = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)) };
};

test("weekly summary: proposals, decisions, accept rate, top notes", () => {
  let clock = 10 * 24 * 3600 * 1000;
  const storage = memory();
  const m = createMetrics(storage, "k", { now: () => clock });
  m.recordSeen(["agent/a", "agent/b"]);
  m.recordSeen(["agent/a"]); // already seen
  m.recordDecision("accepted", "agent/a");
  m.recordDecision("rejected", "agent/b");
  m.recordDecision("accepted", "agent/c");
  m.recordInjection(["X.md", "Y.md"]);
  m.recordInjection(["X.md"]);
  const s = m.summary(7);
  assert.equal(s.proposals, 2);
  assert.equal(s.accepted, 2);
  assert.equal(s.rejected, 1);
  assert.equal(s.acceptRate, 2 / 3);
  assert.equal(s.injections, 2);
  assert.deepEqual(s.topNotes, [{ path: "X.md", count: 2 }, { path: "Y.md", count: 1 }]);
  clock += 8 * 24 * 3600 * 1000;
  const later = createMetrics(storage, "k", { now: () => clock }).summary(7);
  assert.deepEqual([later.proposals, later.accepted, later.acceptRate, later.topNotes.length], [0, 0, null, 0]);
});

test("survives unreadable storage", () => {
  const storage = memory();
  storage.setItem("k", "{not json");
  assert.equal(createMetrics(storage, "k").summary().proposals, 0);
});
