// Loads the built dist/team-vault/plugin.js with a fake Buzz ctx and checks
// everything it registers, end to end against a copy of the sample vault.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn as spawnProcess, execFileSync } from "node:child_process";

const GIT_TEST_ENV = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

const here = fileURLToPath(new URL(".", import.meta.url));
const BUNDLE = resolve(here, "../dist/team-vault/plugin.js");
const MANIFEST = resolve(here, "../dist/team-vault/manifest.json");
const SAMPLE = resolve(here, "../sample-vault");
const ORIGIN = "https://relay.example.com";

let dir;
let registered;
let ctx;

// A React stand-in: enough to call components and walk the element tree.
function fakeReact() {
  return {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useEffect: () => {},
  };
}

function text(node) {
  if (node == null || node === false) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (typeof node.type === "function") return text(node.type(node.props));
  return `${node.props?.label ?? ""} ${node.props?.content ?? ""} ${text(node.children)}`;
}

function makeCtx(storage) {
  const effects = [];
  registered = { tools: [], instructions: [], pages: [], cards: [], supplements: [], hooks: [], panels: [], effects };
  const listFiles = async (root, { suffix }) => {
    const found = [];
    const walk = async (folder) => {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (entry.isFile() && entry.name.endsWith(suffix)) found.push({ path, mtimeMs: (await stat(path)).mtimeMs });
      }
    };
    await walk(root);
    return found;
  };
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
  };
  return {
    react: fakeReact(),
    pluginOwner: { id: "local.team-vault", revision: "test" },
    reflect: { get: () => undefined },
    effect: (fn) => effects.push(fn()),
    host: {
      listFiles,
      readFile: async (path) => new Uint8Array(await readFile(path)),
      spawn: async (id, { args = [], env = {}, onStdout, onStderr } = {}) => {
        assert.equal(id, "git");
        const child = spawnProcess("git", args, { env: { ...process.env, ...GIT_TEST_ENV, ...env } });
        child.stdout.on("data", (data) => onStdout?.(String(data)));
        child.stderr.on("data", (data) => onStderr?.(String(data)));
        const exited = new Promise((done) => child.on("close", (code) => done(code)));
        return { end: async () => child.stdin.end(), kill: async () => child.kill(), exited };
      },
      resolveDirectory: async (path) => {
        const full = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
        if (!(await stat(full)).isDirectory()) throw new Error("not a directory");
        return full;
      },
    },
    relay: { snapshot: () => ({ status: "ready", origin: ORIGIN }), subscribe: () => () => {} },
    agents: {
      addTool: (tool) => registered.tools.push(tool),
      addInstructions: (instructions) => registered.instructions.push(instructions),
      registerHook: (hook) => registered.hooks.push(hook),
      relay: () => ({ snapshot: () => ({ origin: ORIGIN }) }),
    },
    pages: {
      register: (page) => registered.pages.push(page),
      registerSearchSupplement: (supplement) => registered.supplements.push(supplement),
    },
    settingsCards: { register: (card) => registered.cards.push(card) },
    panels: { register: (panel) => registered.panels.push(panel), useTabTitle: () => {} },
    conversation: { ui: { Markdown: (props) => ({ type: "markdown", props, children: [] }) } },
  };
}

const tool = (name) => registered.tools.find((candidate) => candidate.name === name);
const call = (name, args, context = {}) => tool(name).call({ key: "agent-1" }, context, args);
const settle = () => new Promise((done) => setTimeout(done, 50));

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "team-vault-bundle-"));
  await cp(SAMPLE, dir, { recursive: true });
  const binding = join(dir, "Buzz", "buzz.md");
  await writeFile(binding, (await readFile(binding, "utf8")).replace(/relay: .*/, "relay: wss://relay.example.com"));
  const storage = new Map([["team-vault:v1:vaults", JSON.stringify({ "relay.example.com": dir })]]);
  ctx = makeCtx(storage);
  const plugin = await import(pathToFileURL(BUNDLE).href);
  assert.deepEqual(Object.keys(plugin).sort(), ["apply", "inject"]);
  await plugin.apply(ctx);
  await settle();
});

after(async () => {
  for (const cleanup of registered.effects) if (typeof cleanup === "function") cleanup();
  await rm(dir, { recursive: true, force: true });
});

test("manifest follows the contract rules", async () => {
  const manifest = JSON.parse(await readFile(MANIFEST, "utf8"));
  assert.match(manifest.id, /^[a-z][a-z0-9.-]*$/);
  assert.ok(Buffer.byteLength(manifest.id) <= 80 && !manifest.id.includes(".."));
  assert.equal(manifest.apiVersion, 1);
  const allowed = new Set(["id", "name", "apiVersion", "minBuzzVersion", "description", "discovery", "host", "updates"]);
  for (const key of Object.keys(manifest)) assert.ok(allowed.has(key), `unknown manifest key ${key}`);
  assert.deepEqual(manifest.host, { files: true, processes: [{ id: "git", program: "git" }], agentHooks: ["buzz.claude-code/claude-code", "buzz.codex/codex"] });
});

test("registers five tools, instructions, a page, a settings card and a search group", () => {
  assert.deepEqual(registered.tools.map((t) => t.name).sort(), ["team_vault_backlinks", "team_vault_context", "team_vault_help", "team_vault_read", "team_vault_search"]);
  for (const t of registered.tools) {
    assert.match(t.name, /^[a-z][a-z0-9_]{0,63}$/);
    assert.equal(t.inputSchema.type, "object");
  }
  assert.equal(registered.instructions.length, 1);
  assert.ok(Buffer.byteLength(registered.instructions[0].text) < 4096);
  assert.equal(registered.pages[0].id, "vault");
  assert.equal(registered.cards[0].id, "settings");
  assert.equal(registered.supplements[0].title, "Team Vault");
});

test("team_vault_search finds English and Chinese content and cites paths", async () => {
  const english = await call("team_vault_search", { query: "payout retries ledger" });
  assert.match(english, /Projects\/Settlement Service\.md/);
  const chinese = await call("team_vault_search", { query: "退款审批 财务" });
  assert.match(chinese.split("\n\n")[1], /Decisions\/2026-10-02 Refund approval threshold\.md/);
  assert.doesNotMatch(chinese, /\.obsidian/);
  assert.match(await call("team_vault_search", { query: "zzzz-no-such-thing" }), /No vault notes match/);
  await assert.rejects(call("team_vault_search", { query: "  " }), /query is required/);
});

test("team_vault_read resolves names, aliases, wikilinks and headings", async () => {
  const full = await call("team_vault_read", { path: "结算服务" });
  assert.match(full, /^<vault-note path="Projects\/Settlement Service\.md"/);
  assert.match(full, /aliases:/);
  const part = await call("team_vault_read", { path: "[[Settlement Service]]", heading: "Ownership" });
  assert.match(part, /## Ownership/);
  assert.doesNotMatch(part, /Known issues/);
  await assert.rejects(call("team_vault_read", { path: "Nope" }), /No vault note matches/);
});

test("team_vault_backlinks and team_vault_help", async () => {
  const backlinks = await call("team_vault_backlinks", { path: "Oncall Rotation" });
  assert.match(backlinks, /Buzz\/Channels\/payments\.md/);
  assert.match(backlinks, /Projects\/Settlement Service\.md/);
  const help = await call("team_vault_help", {});
  assert.match(help, /bound to relay\.example\.com \(#team-vault\)/);
  assert.match(help, /agent conventions/);
});

test("instructions only reach agents in the bound community", () => {
  const { when } = registered.instructions[0];
  assert.equal(when({ relay: "wss://relay.example.com" }), true);
  assert.equal(when({ relay: "wss://other.example.com" }), false);
});

test("tools refuse another community and an unbound vault", async () => {
  ctx.agents.relay = () => ({ snapshot: () => ({ origin: "https://other.example.com" }) });
  await assert.rejects(call("team_vault_search", { query: "refund" }), /No Team Vault is set up/);
  ctx.agents.relay = () => ({ snapshot: () => ({ origin: ORIGIN }) });
  const binding = join(dir, "Buzz", "buzz.md");
  const original = await readFile(binding, "utf8");
  await writeFile(binding, original.replace("wss://relay.example.com", "wss://elsewhere.example.com"));
  // Step past the tool's 10 s freshness window so it rescans.
  const realNow = Date.now;
  Date.now = () => realNow() + 60000;
  try {
    await assert.rejects(call("team_vault_search", { query: "refund" }), /bound to elsewhere\.example\.com/);
  } finally {
    Date.now = realNow;
    await writeFile(binding, original);
  }
});

test("search supplement answers with page targets in the request's scope", async () => {
  const realNow = Date.now;
  Date.now = () => realNow() + 120000;
  try {
    await call("team_vault_help", {}); // rescan after the previous test restored the binding
  } finally {
    Date.now = realNow;
  }
  const scope = { viewer: "v", communityOrigin: ORIGIN };
  const result = registered.supplements[0].search({ query: "oncall", scope, limit: 5, signal: new AbortController().signal });
  assert.ok(result.items.length >= 1);
  for (const candidate of result.items) assert.match(candidate.id, /^\S+$/, "Buzz drops ids with whitespace");
  const item = result.items.find((candidate) => candidate.id === encodeURIComponent("Projects/Oncall Rotation.md"));
  assert.deepEqual(item.target, { version: 1, kind: "page", pluginId: "local.team-vault", pageId: "vault", scope, route: { version: 1, params: { path: "Projects/Oncall Rotation.md" } } });
  const otherScope = { viewer: "v", communityOrigin: "https://other.example.com" };
  assert.deepEqual(registered.supplements[0].search({ query: "oncall", scope: otherScope, limit: 5 }).items, []);
  assert.equal(registered.pages[0].route.validate({ path: "a.md" }), true);
  assert.equal(registered.pages[0].route.validate(null), true);
  assert.equal(registered.pages[0].route.validate({ path: 3 }), false);
});

test("page and settings components render without throwing", () => {
  const Page = registered.pages[0].component;
  const navigation = { target: { kind: "page", route: { version: 1, params: { path: "Projects/Settlement Service.md" } } } };
  const pageText = text(Page({ navigation }));
  assert.match(pageText, /Team Vault/);
  assert.match(pageText, /Nightly|Settlement Service batches/);
  assert.match(pageText, /Linked from/);
  const markdown = text(Page({ navigation }));
  assert.match(markdown, /team-vault\.invalid\/note\?path=Oncall%20Rotation/, "wikilinks become in-page links");
  const settingsText = text(registered.cards[0].component({ active: () => true }));
  assert.match(settingsText, /relay\.example\.com/);
  assert.match(settingsText, /notes · bound to this community/);
});

// ---- phase 2

const hook = (harness, event) => registered.hooks.find((h) => h.harness === harness && h.event === event);
const promptFor = (lines) => `<base>…</base>\n<context>\n${lines.join("\n")}\n</context>\n\nquestion`;

async function withVaultNotes(extra, run) {
  const files = Object.entries(extra).map(([rel, text]) => [join(dir, rel), text]);
  for (const [path, text] of files) await writeFile(path, text);
  const realNow = Date.now;
  Date.now = () => realNow() + 300000; // past the freshness window, so the store rescans
  try {
    await run();
  } finally {
    Date.now = realNow;
    for (const [path] of files) await rm(path, { force: true });
  }
}

test("hooks: UserPromptSubmit and SessionStart for Claude Code and Codex", () => {
  for (const harness of ["buzz.claude-code/claude-code", "buzz.codex/codex"]) {
    assert.ok(hook(harness, "UserPromptSubmit"));
    assert.ok(hook(harness, "SessionStart"));
  }
});

test("hook injects the channel brief once per session, again after SessionStart", async () => {
  const submit = hook("buzz.claude-code/claude-code", "UserPromptSubmit");
  const start = hook("buzz.claude-code/claude-code", "SessionStart");
  const input = { prompt: promptFor(["Scope: channel", "Channel: payments (#payments-channel-id)"]) };
  const context = { agent: "agent-1", session: "s-1" };
  const first = await submit.run(input, context);
  assert.equal(first.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  const text = first.hookSpecificOutput.additionalContext;
  assert.match(text, /<vault-note path="Buzz\/Channels\/payments\.md"/);
  assert.match(text, /link="buzz:\/\/plugin\?id=local\.team-vault&amp;page=vault&amp;route\.path=Buzz%2FChannels%2Fpayments\.md"/);
  assert.doesNotMatch(text, /<vault-note path="Decisions\//, "members-only always-note withheld in a shared channel");
  assert.deepEqual(await submit.run(input, context), {}, "same notes, same session: nothing new");
  assert.ok((await submit.run(input, { ...context, session: "s-2" })).hookSpecificOutput, "another session gets it");
  start.run({ source: "compact" }, context);
  assert.ok((await submit.run(input, context)).hookSpecificOutput, "after compaction it is injected again");
});

test("hook: DM gets members-only always-notes; another channel only guests-ok notes; no context, nothing", async () => {
  const submit = hook("buzz.codex/codex", "UserPromptSubmit");
  const dm = await submit.run({ prompt: promptFor(["Scope: dm", "Channel: d-1"]) }, { agent: "agent-1", session: "dm" });
  assert.match(dm.hookSpecificOutput.additionalContext, /Refund approval threshold/);
  const other = await submit.run({ prompt: '<context>{"scope":"channel","channel_id":"general-id"}</context>' }, { agent: "agent-1", session: "g" });
  const otherText = other.hookSpecificOutput.additionalContext;
  assert.match(otherText, /Team\/Working agreements\.md/, "guests-ok always-notes go everywhere");
  assert.doesNotMatch(otherText, /<vault-note path="Decisions\//, "members-only notes stay out of shared channels");
  assert.doesNotMatch(otherText, /payments\.md/, "another channel's brief stays out");
  assert.deepEqual(await submit.run({ prompt: "plain text" }, { agent: "agent-1", session: "x" }), {});
});

test("hook re-injects when a note changes, and respects the auto-inject switch", async () => {
  const submit = hook("buzz.claude-code/claude-code", "UserPromptSubmit");
  const input = { prompt: promptFor(["Scope: channel", "Channel: payments (#payments-channel-id)"]) };
  const context = { agent: "agent-1", session: "s-change" };
  assert.ok((await submit.run(input, context)).hookSpecificOutput);
  await withVaultNotes(
    { "Glossary.md": "---\nbuzz:\n  inject: always\n  visibility: guests-ok\n---\n# Glossary\nPSP = payment service provider." },
    async () => {
      const again = await submit.run(input, context);
      assert.match(again.hookSpecificOutput.additionalContext, /PSP = payment service provider/);
      globalThis.localStorage.setItem("team-vault:v1:auto-inject", "off");
      assert.deepEqual(await submit.run(input, { ...context, session: "s-off" }), {});
      globalThis.localStorage.setItem("team-vault:v1:auto-inject", "on");
    },
  );
});

test("team_vault_context tool and plugin links", async () => {
  const text = await call("team_vault_context", {}, { channel: "payments-channel-id" });
  assert.match(text, /Buzz\/Channels\/payments\.md/);
  assert.match(text, /members-only note\(s\) are not shown/);
  const nowhere = await call("team_vault_context", { channel: "#nowhere" });
  assert.match(nowhere, /Team\/Working agreements\.md/);
  assert.doesNotMatch(nowhere, /payments\.md/);
  assert.match(await call("team_vault_search", { query: "oncall" }), /link: buzz:\/\/plugin\?id=local\.team-vault&page=vault&route\.path=Projects%2FOncall%20Rotation\.md/);
  const Page = registered.pages[0].component;
  const viaLink = text_(Page({ navigation: { target: { kind: "plugin", params: { path: "Projects/Oncall Rotation.md" } } } }));
  assert.match(viaLink, /Weekly rotation/);
});

function text_(node) {
  if (node == null || node === false) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text_).join(" ");
  if (typeof node.type === "function") return text_(node.type(node.props));
  return `${node.props?.label ?? ""} ${node.props?.content ?? ""} ${text_(node.children)}`;
}

test("hook: a Codex DM (channel_name \"DM\") gets members-only always-notes", async () => {
  const submit = hook("buzz.codex/codex", "UserPromptSubmit");
  const out = await submit.run(
    { prompt: '<context>{"agent":"a","channel_id":"dm-77","channel_name":"DM","session_scope":"channel"}</context>' },
    { agent: "agent-1", session: "codex-dm" },
  );
  assert.match(out.hookSpecificOutput.additionalContext, /<vault-note path="Decisions\/2026-10-02 Refund approval threshold\.md"/);
});

// ---- phase 3

const gitIn = (cwd, args) => execFileSync("git", args, { cwd, env: { ...process.env, ...GIT_TEST_ENV } }).toString();

test("side panel claims Team Vault note links only, and renders the note", () => {
  const panel = registered.panels.find((candidate) => candidate.id === "note");
  assert.ok(panel.addressable);
  assert.equal(panel.matches("buzz://plugin?id=local.team-vault&page=vault&route.path=Projects%2FOncall%20Rotation.md"), true);
  assert.equal(panel.matches("buzz://plugin?id=buzz.docs&page=docs&route.id=x"), false);
  assert.equal(panel.matches("https://example.com"), false);
  const rendered = text_(panel.component({ target: "buzz://plugin?id=local.team-vault&page=vault&route.path=Projects%2FOncall%20Rotation.md" }));
  assert.match(rendered, /Weekly rotation/);
});

test("proposals: git status, agent branches, accept and reject through the declared git process", async () => {
  // Make the test vault a clone of a bare "relay" and push two agent branches from another clone.
  const work = await mkdtemp(join(tmpdir(), "team-vault-relay-"));
  try {
    const origin = join(work, "origin.git");
    gitIn(work, ["init", "--bare", "-b", "main", origin]);
    await rm(join(dir, ".git"), { recursive: true, force: true }); // the sample vault may itself be a clone
    gitIn(dir, ["init", "-b", "main"]);
    gitIn(dir, ["add", "."]);
    gitIn(dir, ["commit", "-m", "vault"]);
    gitIn(dir, ["remote", "add", "origin", origin]);
    gitIn(dir, ["push", "-u", "origin", "main"]);
    gitIn(dir, ["remote", "set-head", "origin", "main"]);
    const agentClone = join(work, "agent");
    gitIn(work, ["clone", origin, agentClone]);
    for (const [branch, file] of [["agent/ada/20261208-glossary", "Glossary2.md"], ["agent/ada/20261208-junk", "Junk.md"]]) {
      gitIn(agentClone, ["checkout", "-B", branch, "origin/main"]);
      await writeFile(join(agentClone, file), `# ${file}\n`);
      gitIn(agentClone, ["add", "."]);
      gitIn(agentClone, ["commit", "-m", `Add ${file}\n\nBuzz-Agent: npub1agent\nBuzz-Source: https://buzz.example/m/9`]);
      gitIn(agentClone, ["push", "origin", branch]);
    }

    const Page = registered.pages[0].component;
    const until = async (check, what) => {
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        if (check()) return;
        await new Promise((done) => setTimeout(done, 100));
      }
      assert.fail(`timed out waiting for ${what}`);
    };
    // The Proposals view starts a fetch on mount; our fake React runs effects never, so trigger it the way the Fetch button does.
    const card = registered.cards[0].component({ active: () => true });
    const findFetch = (node) => {
      if (!node || typeof node !== "object") return null;
      if (Array.isArray(node)) return node.map(findFetch).find(Boolean) ?? null;
      if (typeof node.type === "function") return findFetch(node.type(node.props));
      if (node.type === "button" && node.children.includes("Fetch")) return node.props.onClick;
      return findFetch(node.children);
    };
    findFetch(card)();
    const settingsNow = () => text_(registered.cards[0].component({ active: () => true }));
    await until(() => /· clean · fetched \d/.test(settingsNow()), "the first fetch");
    const settingsText = settingsNow();
    assert.match(settingsText, /Git: main · 0 behind · 0 ahead · clean · fetched/);

    const proposals = text_(Page({ navigation: { target: { kind: "page", route: { version: 1, params: { view: "proposals" } } } } }));
    assert.match(proposals, /Proposals \(2\)/);
    assert.match(proposals, /Add Glossary2\.md/);
    assert.match(proposals, /agent\/ada\/20261208-junk · npub1agent · 1 file/);

    // The fake React keeps no state, so the Accept/Reject buttons can't be pressed here; drive the same git layer directly.
    const { createVaultGit } = await import(pathToFileURL(resolve(here, "../src/git.js")).href);
    const vg = createVaultGit((args) => new Promise((done) => {
      const child = spawnProcess("git", ["-C", dir, ...args], { env: { ...process.env, ...GIT_TEST_ENV } });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (code) => done({ code, stdout: out, stderr: err }));
    }));
    await vg.accept("agent/ada/20261208-glossary");
    await vg.reject("agent/ada/20261208-junk");
    const proposalsNow = () => text_(Page({ navigation: { target: { kind: "page", route: { version: 1, params: { view: "proposals" } } } } }));
    findFetch(registered.cards[0].component({ active: () => true }))();
    await until(() => /No open proposals/.test(proposalsNow()), "the refetch after accept and reject");
    const after = proposalsNow();
    assert.match(after, /No open proposals/);
    assert.match(gitIn(origin, ["log", "-1", "--format=%s", "main"]), /Merge agent\/ada\/20261208-glossary/);
  } finally {
    await rm(join(dir, ".git"), { recursive: true, force: true });
    await rm(work, { recursive: true, force: true });
  }
});

test("activity view counts injections from the hooks", () => {
  const Page = registered.pages[0].component;
  const activity = text_(Page({ navigation: { target: { kind: "page", route: { version: 1, params: { view: "activity" } } } } }));
  assert.match(activity, /automatic injection\(s\)/);
  assert.match(activity, /Most injected notes/);
  assert.match(activity, /Working agreements — \d+×/);
});
