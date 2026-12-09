import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createVaultGit } from "../src/git.js";

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};

const sh = (cwd, args) =>
  new Promise((resolve) =>
    execFile("git", args, { cwd, env: ENV }, (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })),
  );
const must = async (cwd, args) => {
  const result = await sh(cwd, args);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
};

let root;
let origin;
let vault;
let agent;
let vg;

async function proposal(branch, file, text, { trailers = true, base = "main" } = {}) {
  await must(agent, ["fetch", "origin"]);
  await must(agent, ["checkout", "-B", branch, `origin/${base}`]);
  await writeFile(join(agent, file), text);
  await must(agent, ["add", "."]);
  const message = trailers ? `Add ${file}\n\nBuzz-Agent: npub1agent\nBuzz-Source: https://buzz.example/m/1` : `Add ${file}`;
  await must(agent, ["commit", "-m", message]);
  await must(agent, ["push", "-u", "origin", branch]);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "team-vault-git-"));
  origin = join(root, "origin.git");
  vault = join(root, "vault");
  agent = join(root, "agent");
  await must(root, ["init", "--bare", "-b", "main", origin]);
  await must(root, ["clone", origin, vault]);
  await writeFile(join(vault, "Note.md"), "# Note\nfirst\n");
  await must(vault, ["add", "."]);
  await must(vault, ["commit", "-m", "init"]);
  await must(vault, ["push", "-u", "origin", "main"]);
  await must(vault, ["remote", "set-head", "origin", "main"]);
  await must(root, ["clone", origin, agent]);
  vg = createVaultGit((args) => sh(vault, args));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("status, base branch and ahead/behind", async () => {
  assert.equal(await vg.isRepo(), true);
  assert.equal(await vg.baseBranch(), "main");
  assert.deepEqual(await vg.status(), { branch: "main", upstream: "origin/main", ahead: 0, behind: 0, dirty: 0 });
  await writeFile(join(agent, "Other.md"), "x");
  await must(agent, ["add", "."]);
  await must(agent, ["commit", "-m", "other"]);
  await must(agent, ["push", "origin", "HEAD:main"]);
  await vg.fetch();
  await writeFile(join(vault, "Local.md"), "y");
  assert.deepEqual(await vg.status(), { branch: "main", upstream: "origin/main", ahead: 0, behind: 1, dirty: 1 });
  const plain = createVaultGit((args) => sh(root, args));
  assert.equal(await plain.isRepo(), false);
});

test("proposals list agent branches with trailers, files and merge state", async () => {
  await proposal("agent/ada/20261208-glossary", "Glossary.md", "# Glossary\nPSP\n");
  await proposal("agent/ada/20261208-plain", "Plain.md", "# Plain\n", { trailers: false });
  await must(agent, ["checkout", "-B", "feature/x", "origin/main"]);
  await must(agent, ["push", "origin", "feature/x"]);
  await vg.fetch();
  const { base, proposals } = await vg.proposals();
  assert.equal(base, "main");
  assert.deepEqual(proposals.map((p) => p.branch).sort(), ["agent/ada/20261208-glossary", "agent/ada/20261208-plain"]);
  const glossary = proposals.find((p) => p.branch.endsWith("glossary"));
  assert.equal(glossary.agent, "npub1agent");
  assert.equal(glossary.source, "https://buzz.example/m/1");
  assert.equal(glossary.subject, "Add Glossary.md");
  assert.equal(glossary.commits, 1);
  assert.deepEqual(glossary.files, ["Glossary.md"]);
  assert.equal(glossary.merged, false);
  assert.equal(proposals.find((p) => p.branch.endsWith("plain")).agent, "");
});

test("diff shows the proposal against the base", async () => {
  await proposal("agent/ada/20261208-glossary", "Glossary.md", "# Glossary\nPSP\n");
  await vg.fetch();
  const { stat, patch } = await vg.diff("agent/ada/20261208-glossary");
  assert.match(stat, /Glossary\.md \| 2 \+\+/);
  assert.match(patch, /\+# Glossary/);
  await assert.rejects(vg.diff("main"), /Not an agent proposal branch/);
  await assert.rejects(vg.diff("agent/../main"), /Not an agent proposal branch/);
});

test("accept merges, pushes and deletes the branch, catching up a behind vault first", async () => {
  await proposal("agent/ada/20261208-glossary", "Glossary.md", "# Glossary\nPSP\n");
  await writeFile(join(agent, "Elsewhere.md"), "z");
  await must(agent, ["checkout", "main"]);
  await must(agent, ["pull", "origin", "main"]);
  await must(agent, ["add", "."]);
  await must(agent, ["commit", "-m", "elsewhere"]);
  await must(agent, ["push", "origin", "HEAD:main"]);
  const result = await vg.accept("agent/ada/20261208-glossary");
  assert.deepEqual(result, { base: "main", deleted: true });
  assert.equal(await readFile(join(vault, "Glossary.md"), "utf8"), "# Glossary\nPSP\n");
  assert.equal(await readFile(join(vault, "Elsewhere.md"), "utf8"), "z");
  assert.match(await must(origin, ["log", "-1", "--format=%s", "main"]), /Merge agent\/ada\/20261208-glossary/);
  assert.equal((await sh(origin, ["rev-parse", "--verify", "agent/ada/20261208-glossary"])).code !== 0, true);
  assert.deepEqual((await vg.proposals()).proposals, []);
});

test("accept refuses a dirty vault, a vault on another branch, and a conflicting proposal", async () => {
  await proposal("agent/ada/20261208-note", "Note.md", "# Note\nagent version\n");
  await writeFile(join(vault, "Scratch.md"), "dirty");
  await assert.rejects(vg.accept("agent/ada/20261208-note"), /uncommitted change/);
  await rm(join(vault, "Scratch.md"));
  await must(vault, ["checkout", "-b", "side"]);
  await assert.rejects(vg.accept("agent/ada/20261208-note"), /Switch the vault to main/);
  await must(vault, ["checkout", "main"]);
  await writeFile(join(vault, "Note.md"), "# Note\nhuman version\n");
  await must(vault, ["commit", "-am", "human edit"]);
  await must(vault, ["push", "origin", "main"]);
  await assert.rejects(vg.accept("agent/ada/20261208-note"), /does not merge cleanly/);
  assert.deepEqual(await vg.status(), { branch: "main", upstream: "origin/main", ahead: 0, behind: 0, dirty: 0 });
});

test("a refused push undoes the local merge", async () => {
  await proposal("agent/ada/20261208-glossary", "Glossary.md", "# Glossary\n");
  await writeFile(join(origin, "hooks", "pre-receive"), "#!/bin/sh\necho 'main is protected' >&2\nexit 1\n", { mode: 0o755 });
  await assert.rejects(vg.accept("agent/ada/20261208-glossary"), /refused the push to main.*main is protected/);
  assert.deepEqual(await vg.status(), { branch: "main", upstream: "origin/main", ahead: 0, behind: 0, dirty: 0 });
  await assert.rejects(readFile(join(vault, "Glossary.md")), /ENOENT/);
});

test("reject deletes the remote branch", async () => {
  await proposal("agent/ada/20261208-glossary", "Glossary.md", "# Glossary\n");
  await vg.fetch();
  await vg.reject("agent/ada/20261208-glossary");
  assert.deepEqual((await vg.proposals()).proposals, []);
  await assert.rejects(vg.reject("feature/x"), /Not an agent proposal branch/);
});
