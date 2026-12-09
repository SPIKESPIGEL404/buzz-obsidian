import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createVaultStore } from "../src/store.js";

const SAMPLE = fileURLToPath(new URL("../sample-vault", import.meta.url));

// Mirrors Buzz's native listFiles: absolute paths, any depth, links not followed.
const fsHost = {
  async listFiles(dir, { suffix }) {
    const found = [];
    const walk = async (folder) => {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) await walk(path);
        else if (entry.isFile() && entry.name.endsWith(suffix)) found.push({ path, mtimeMs: (await stat(path)).mtimeMs });
      }
    };
    await walk(dir);
    return found;
  },
  async readFile(path) {
    return new Uint8Array(await readFile(path));
  },
};

async function copySample() {
  const dir = await mkdtemp(join(tmpdir(), "team-vault-"));
  await cp(SAMPLE, dir, { recursive: true });
  return dir;
}

test("indexes the sample vault, skipping hidden folders", async () => {
  const dir = await copySample();
  try {
    const store = createVaultStore(dir, fsHost);
    const state = await store.refresh();
    assert.equal(state.status, "ready");
    const paths = [...store.index.notes.keys()].sort();
    assert.ok(paths.includes("Projects/Settlement Service.md"));
    assert.ok(!paths.some((path) => path.startsWith(".obsidian")));
    assert.equal(store.binding().channel, "#team-vault");
    assert.match(store.agentsGuide(), /agent conventions/);
    const results = store.index.search("refund approval 退款");
    assert.equal(results[0].note.path, "Decisions/2026-10-02 Refund approval threshold.md");
    const backlinks = store.index.backlinks("Projects/Settlement Service.md").map((ref) => ref.from).sort();
    assert.deepEqual(backlinks, [
      "Buzz/Channels/payments.md",
      "Decisions/2026-10-02 Refund approval threshold.md",
      "Projects/Oncall Rotation.md",
    ]);
    assert.equal(store.index.find("Not A Real Note"), null, "links inside code fences are ignored");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("refresh picks up edits, additions and deletions; fresh() skips young scans", async () => {
  const dir = await copySample();
  try {
    let clock = 1000;
    const store = createVaultStore(dir, fsHost, { now: () => clock });
    let emitted = 0;
    store.subscribe(() => emitted++);
    await store.refresh();
    const before = emitted;

    await writeFile(join(dir, "Projects", "New Idea.md"), "# New Idea\nQuantum ledger reconciliation.");
    const edited = join(dir, "Projects", "Oncall Rotation.md");
    await writeFile(edited, "# Oncall Rotation\nHandoff moved to Tuesday.");
    const later = new Date(Date.now() + 5000);
    await utimes(edited, later, later);
    await rm(join(dir, "Projects", "Launch Plan.md"));

    clock += 1000;
    await store.fresh(10000);
    assert.equal(store.index.get("Projects/New Idea.md"), undefined, "a young scan is reused");

    clock += 20000;
    await store.fresh(10000);
    assert.ok(store.index.get("Projects/New Idea.md"));
    assert.match(store.index.get("Projects/Oncall Rotation.md").body, /Tuesday/);
    assert.equal(store.index.get("Projects/Launch Plan.md"), undefined);
    assert.ok(emitted > before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failing host reports an error state instead of throwing", async () => {
  const store = createVaultStore("/nope", {
    listFiles: async () => {
      throw new Error("Listing /nope took too long");
    },
    readFile: async () => new Uint8Array(),
  });
  const state = await store.refresh();
  assert.equal(state.status, "error");
  assert.match(state.error, /took too long/);
});

test("a clock that moved back makes the next fresh() rescan", async () => {
  const dir = await copySample();
  try {
    let clock = 100000;
    const store = createVaultStore(dir, fsHost, { now: () => clock });
    await store.refresh();
    await writeFile(join(dir, "Late.md"), "# Late");
    clock = 50000; // earlier than the last scan
    await store.fresh(10000);
    assert.ok(store.index.get("Late.md"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("folders listed in buzz.exclude stay out of the index, and come back when removed", async () => {
  const dir = await copySample();
  try {
    let clock = 1000;
    const store = createVaultStore(dir, fsHost, { now: () => clock });
    const bindingPath = join(dir, "Buzz", "buzz.md");
    const original = await readFile(bindingPath, "utf8");
    await writeFile(bindingPath, original.replace("  channel:", "  exclude: [Projects/, Decisions/2026-10-02 Refund approval threshold.md]\n  channel:"));
    await store.refresh();
    assert.equal(store.index.get("Projects/Settlement Service.md"), undefined);
    assert.equal(store.index.get("Decisions/2026-10-02 Refund approval threshold.md"), undefined);
    assert.ok(store.index.get("AGENTS.md"));
    assert.deepEqual(store.binding().exclude, ["Projects", "Decisions/2026-10-02 Refund approval threshold.md"]);
    await writeFile(bindingPath, original);
    const later = new Date(Date.now() + 5000);
    await utimes(bindingPath, later, later);
    clock += 60000;
    await store.fresh(10000);
    assert.ok(store.index.get("Projects/Settlement Service.md"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
