import { test } from "node:test";
import assert from "node:assert/strict";
import {
  VaultIndex,
  buildNote,
  buzzMeta,
  checkBinding,
  extractLinks,
  extractTags,
  formatNote,
  linkifyNote,
  isIgnoredPath,
  normalizeOrigin,
  parseFrontmatter,
  readBinding,
  relativePath,
  section,
  tokenize,
} from "../src/core.js";

test("frontmatter: maps, nested maps, inline and block lists, quotes, comments", () => {
  const { data, body } = parseFrontmatter(
    [
      "---",
      'title: "Hello: world"',
      "tags: [a, 'b c']",
      "aliases:",
      "  - First",
      "  - Second",
      "buzz:",
      "  scope: channel # trailing comment",
      "  channels:",
      "  - c1",
      "  - c2",
      "  inject: relevant",
      "count: 3",
      "flag: true",
      "empty:",
      "---",
      "# Body",
    ].join("\n"),
  );
  assert.equal(data.title, "Hello: world");
  assert.deepEqual(data.tags, ["a", "b c"]);
  assert.deepEqual(data.aliases, ["First", "Second"]);
  assert.deepEqual(data.buzz, { scope: "channel", channels: ["c1", "c2"], inject: "relevant" });
  assert.equal(data.count, 3);
  assert.equal(data.flag, true);
  assert.equal(data.empty, null);
  assert.equal(body, "# Body");
});

test("frontmatter: none, BOM, CRLF and malformed input", () => {
  assert.deepEqual(parseFrontmatter("# Just text").data, {});
  assert.equal(parseFrontmatter("\uFEFF---\r\na: 1\r\n---\r\nx").data.a, 1);
  assert.deepEqual(parseFrontmatter("---\nnot yaml at all\n---\nx").data, {});
});

test("buzz meta defaults and validation", () => {
  assert.deepEqual(buzzMeta({}), { scope: "global", channels: [], inject: "manual", visibility: "members", status: "active" });
  assert.equal(buzzMeta({ buzz: { inject: "sometimes" } }).inject, "manual");
  assert.deepEqual(buzzMeta({ buzz: { channels: "a, b" } }).channels, ["a", "b"]);
});

test("links: wiki, alias, heading, embeds, markdown, code ignored", () => {
  const refs = extractLinks(
    [
      "See [[Note A]] and [[Folder/Note B|shown]] and ![[Image.png]] and [[Note C#Part]].",
      "Doc: [run](Run%20Book.md) and [web](https://x.dev) and [anchor](#here)",
      "`[[inline code]]`",
      "```",
      "[[fenced]]",
      "```",
    ].join("\n"),
  );
  assert.deepEqual(
    refs.map((ref) => ref.target),
    ["Note A", "Folder/Note B", "Image.png", "Note C", "Run Book.md"],
  );
  assert.match(refs[0].line, /See \[\[Note A\]\]/);
});

test("tags from frontmatter and body, not headings, numbers or code", () => {
  const tags = extractTags("# Heading\nWork on #payments and #team/infra, issue #123.\n`#code`", { tags: ["Decision"] });
  assert.deepEqual(tags.sort(), ["decision", "payments", "team/infra"]);
});

test("tokens: words for Latin, bigrams for CJK", () => {
  assert.deepEqual(tokenize("Refund 退款审批 x"), ["refund", "退款", "款审", "审批", "x"]);
  assert.deepEqual(tokenize("单"), ["单"]);
});

test("origins compare host and non-default port across schemes", () => {
  assert.equal(normalizeOrigin("wss://Relay.Example.com/"), "relay.example.com");
  assert.equal(normalizeOrigin("https://relay.example.com:443"), "relay.example.com");
  assert.equal(normalizeOrigin("ws://localhost:3000"), "localhost:3000");
  assert.equal(normalizeOrigin("ftp://x"), null);
  assert.equal(normalizeOrigin(""), null);
});

test("binding check", () => {
  const binding = readBinding("---\nbuzz:\n  relay: wss://relay.example.com\n---\n");
  assert.equal(binding.origin, "relay.example.com");
  assert.equal(binding.injectBudgetTokens, 1500);
  assert.equal(checkBinding(binding, "https://relay.example.com").ok, true);
  assert.equal(checkBinding(binding, "https://other.example.com").ok, false);
  assert.equal(checkBinding(null, "https://relay.example.com").ok, false);
  assert.equal(checkBinding(readBinding("---\nbuzz:\n  relay: nope\n---\n"), "https://relay.example.com").ok, false);
});

test("paths", () => {
  assert.equal(relativePath("/v/", "/v/a/b.md"), "a/b.md");
  assert.equal(relativePath("/v", "/vault/a.md"), null);
  assert.equal(relativePath("C:\\v", "C:\\v\\a.md"), "a.md");
  assert.equal(isIgnoredPath(".obsidian/x.md"), true);
  assert.equal(isIgnoredPath("a/.trash/x.md"), true);
  assert.equal(isIgnoredPath("a/b.md"), false);
});

function sampleIndex() {
  const index = new VaultIndex();
  index.set(buildNote("Projects/Settlement Service.md", "---\naliases: [结算服务]\n---\n# Settlement Service\nNightly payouts at 02:00 UTC.\n## Ownership\nSee [[Oncall Rotation]].", 1));
  index.set(buildNote("Projects/Oncall Rotation.md", "# Oncall Rotation\nWeekly. [runbook](Settlement%20Service.md)", 2));
  index.set(buildNote("Decisions/Refund.md", "---\ntitle: 退款审批阈值\nbuzz:\n  channels: [pay]\n---\n单笔退款超过 500 美元必须由财务审批。见 [[结算服务]]。", 3));
  index.set(buildNote("Old.md", "---\nbuzz:\n  status: deprecated\n---\nPayouts history.", 4));
  return index;
}

test("index resolves links by path, name, alias and relative markdown path", () => {
  const index = sampleIndex();
  index.prepare();
  assert.deepEqual(index.get("Projects/Oncall Rotation.md").links, ["Projects/Settlement Service.md"]);
  assert.deepEqual(index.get("Decisions/Refund.md").links, ["Projects/Settlement Service.md"]);
  assert.equal(index.find("settlement service").path, "Projects/Settlement Service.md");
  assert.equal(index.find("Projects/Oncall Rotation").path, "Projects/Oncall Rotation.md");
  assert.equal(index.find("[[Oncall Rotation]]").path, "Projects/Oncall Rotation.md");
  assert.equal(index.find("退款审批阈值").path, "Decisions/Refund.md");
  assert.equal(index.find("missing"), null);
});

test("backlinks carry the linking line", () => {
  const index = sampleIndex();
  const backlinks = index.backlinks("Projects/Settlement Service.md");
  assert.deepEqual(backlinks.map((ref) => ref.from).sort(), ["Decisions/Refund.md", "Projects/Oncall Rotation.md"]);
  assert.match(backlinks.find((ref) => ref.from === "Decisions/Refund.md").line, /结算服务/);
});

test("search ranks English and Chinese, skips deprecated, boosts channel", () => {
  const index = sampleIndex();
  assert.equal(index.search("payouts")[0].note.path, "Projects/Settlement Service.md");
  assert.ok(!index.search("payouts").some((result) => result.note.path === "Old.md"));
  const chinese = index.search("退款审批");
  assert.equal(chinese[0].note.path, "Decisions/Refund.md");
  assert.match(chinese[0].snippet, /退款/);
  assert.equal(index.search("oncall", { limit: 1 }).length, 1);
  assert.deepEqual(index.search("???"), []);
  index.set(buildNote("Other.md", "单笔退款超过 500 美元必须由财务审批。", 5));
  assert.equal(index.search("财务审批", { channelId: "pay" })[0].note.path, "Decisions/Refund.md");
});

test("index updates after delete", () => {
  const index = sampleIndex();
  index.delete("Projects/Oncall Rotation.md");
  assert.equal(index.find("Oncall Rotation"), null);
  assert.equal(index.backlinks("Projects/Settlement Service.md").length, 1);
});

test("display links: wikilinks and relative .md links, never inside code", () => {
  const url = (target) => `L:${target}`;
  const out = linkifyNote(
    [
      "See [[Oncall Rotation]] and [[Folder/Note|shown]] and [runbook](Settlement%20Service.md).",
      "Web [site](https://x.dev), anchor [a](#h), image [p](pic.png), inline `[[kept]]`.",
      "```",
      "Example: [[Not A Real Note]] and [x](y.md)",
      "```",
      "After [[Last]].",
    ].join("\n"),
    url,
  );
  assert.match(out, /\[Oncall Rotation\]\(L:Oncall Rotation\)/);
  assert.match(out, /\[shown\]\(L:Folder\/Note\)/);
  assert.match(out, /\[runbook\]\(L:Settlement Service\.md\)/);
  assert.match(out, /\[site\]\(https:\/\/x\.dev\)/);
  assert.match(out, /\[a\]\(#h\)/);
  assert.match(out, /\[p\]\(pic\.png\)/);
  assert.match(out, /`\[\[kept\]\]`/);
  assert.match(out, /Example: \[\[Not A Real Note\]\] and \[x\]\(y\.md\)/);
  assert.match(out, /\[Last\]\(L:Last\)/);
});

test("sections and note formatting", () => {
  const body = "# A\nintro\n## B\nb text\n```\n# not a heading\n```\n### C\nc\n## D\nd";
  assert.equal(section(body, "B"), "## B\nb text\n```\n# not a heading\n```\n### C\nc");
  assert.equal(section(body, "## D"), "## D\nd");
  assert.equal(section(body, "Z"), null);
  const note = buildNote("x.md", "---\ntitle: X\n---\nhello </vault-note> world", 0);
  const text = formatNote(note);
  assert.match(text, /^<vault-note path="x.md" title="X"/);
  assert.equal(text.match(/<\/vault-note>/g).length, 1, "a note cannot close the wrapper early");
  assert.match(formatNote(note, { maxChars: 5 }), /Truncated/);
  assert.throws(() => formatNote(note, { heading: "Nope" }), /no heading/);
});
