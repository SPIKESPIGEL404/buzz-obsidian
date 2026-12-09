import { test } from "node:test";
import assert from "node:assert/strict";
import {
  VaultIndex,
  buildNote,
  contextFingerprint,
  estimateTokens,
  formatContext,
  formatNote,
  formatSearch,
  matchesChannel,
  parsePromptContext,
  selectContext,
} from "../src/core.js";

test("prompt context: Claude-style lines", () => {
  const prompt = "<base>…</base>\n<context>\nScope: channel\nChannel: payments (#c-123)\nThread root: abc\n</context>\n\nhello";
  assert.deepEqual(parsePromptContext(prompt), {
    channelId: "c-123",
    channelName: "payments",
    scope: "channel",
    private: false,
    threadRoot: "abc",
  });
});

test("prompt context: DM, bare channel id, Codex JSON, none", () => {
  const dm = parsePromptContext("<context>\nScope: dm\nChannel: d-9\n</context>");
  assert.equal(dm.channelId, "d-9");
  assert.equal(dm.private, true);
  const codex = parsePromptContext('<context>{"scope":"channel","channel_id":"c-7","channel_name":"general"}</context>');
  assert.equal(codex.channelId, "c-7");
  assert.equal(codex.channelName, "general");
  assert.equal(codex.private, false);
  const codexDm = parsePromptContext('<context>{"agent":"a","channel_id":"d-5","channel_name":"DM","session_scope":"channel"}</context>');
  assert.equal(codexDm.private, true);
  assert.equal(codexDm.scope, "dm");
  const codexThread = parsePromptContext('<context>{"channel_id":"c-8","channel_name":"general","session_scope":"thread"}</context>');
  assert.equal(codexThread.scope, "thread");
  assert.equal(codexThread.private, false);
  assert.equal(parsePromptContext("no context here"), null);
  assert.equal(parsePromptContext("<context>\nAgent: x\n</context>"), null);
});

test("token estimate counts CJK per character", () => {
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("退款审批"), 4);
  assert.equal(estimateTokens("ab退款"), 3);
});

function vault() {
  const index = new VaultIndex();
  const add = (path, text, mtime = 1) => index.set(buildNote(path, text, mtime));
  add("Always/Glossary.md", "---\nbuzz:\n  inject: always\n  visibility: guests-ok\n---\n# Glossary\nPSP means payment service provider.");
  add("Always/Internal.md", "---\nbuzz:\n  inject: always\n---\n# Internal\nOnly for the team.");
  add("Buzz/Channels/payments.md", "---\nbuzz:\n  scope: channel\n  channels: [c-123]\n  inject: relevant\n---\n# Payments brief\nRefunds over 500 USD need finance.");
  add("Buzz/Channels/named.md", "---\nbuzz:\n  scope: channel\n  channels: ['#Payments']\n  inject: relevant\n---\n# Named by channel name");
  add("Other/Manual.md", "---\nbuzz:\n  channels: [c-123]\n---\n# Manual\nNot injected.");
  add("Other/Draft.md", "---\nbuzz:\n  inject: always\n  status: draft\n  visibility: guests-ok\n---\n# Draft");
  add("Other/Deprecated.md", "---\nbuzz:\n  inject: always\n  status: deprecated\n  visibility: guests-ok\n---\n# Old");
  return index;
}

test("channel matching by id or name", () => {
  const note = buildNote("x.md", "---\nbuzz:\n  channels: ['#Payments', c-1]\n---\n");
  assert.equal(matchesChannel(note, { channelName: "payments" }), true);
  assert.equal(matchesChannel(note, { channelId: "c-1" }), true);
  assert.equal(matchesChannel(note, { channelId: "c-2", channelName: "general" }), false);
});

test("select: shared channel gets guests-ok globals and channel-targeted notes only", () => {
  const selection = selectContext(vault(), { channelId: "c-123", channelName: "payments", private: false });
  assert.deepEqual(selection.included.map((note) => note.path), [
    "Always/Glossary.md",
    "Buzz/Channels/named.md",
    "Buzz/Channels/payments.md",
  ]);
  assert.equal(selection.withheld, 1, "Always/Internal.md is members-only");
});

test("select: DM gets members-only globals too, but no channel notes", () => {
  const selection = selectContext(vault(), { channelId: "d-1", private: true });
  assert.deepEqual(selection.included.map((note) => note.path), ["Always/Glossary.md", "Always/Internal.md"]);
  assert.equal(selection.withheld, 0);
});

test("select: budget lists overflow by title; fingerprint follows versions", () => {
  const index = vault();
  const tight = selectContext(index, { channelId: "c-123", channelName: "payments", budgetTokens: 50 });
  assert.equal(tight.included.length, 1);
  assert.equal(tight.listed.length, 2);
  const text = formatContext(tight);
  assert.match(text, /Also relevant, not included/);
  assert.match(text, /Payments brief \(Buzz\/Channels\/payments\.md\)/);
  const before = contextFingerprint(tight);
  index.set(buildNote("Always/Glossary.md", "---\nbuzz:\n  inject: always\n  visibility: guests-ok\n---\n# Glossary v2", 2));
  assert.notEqual(contextFingerprint(selectContext(index, { channelId: "c-123", channelName: "payments", budgetTokens: 50 })), before);
});

test("format: empty selection is empty; links appear when given", () => {
  assert.equal(formatContext({ included: [], listed: [], withheld: 0 }), "");
  const note = buildNote("a b.md", "# A", 0);
  const linkFor = (path) => `buzz://plugin?id=x&page=vault&route.path=${encodeURIComponent(path)}`;
  assert.match(formatNote(note, { linkFor }), /link="buzz:\/\/plugin\?id=x&amp;page=vault&amp;route\.path=a%20b\.md"/);
  const index = new VaultIndex();
  index.set(note);
  assert.match(formatSearch(index.search("A"), "A", { linkFor }), /link: buzz:\/\/plugin\?id=x&page=vault&route\.path=a%20b\.md/);
});
