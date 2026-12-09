# Developing Team Vault

## Layout

| Path | What |
|---|---|
| `src/core.js` | Pure functions: frontmatter, links, CJK-aware BM25 search, binding, context selection, output formatting |
| `src/store.js` | Keeps one vault's index current through injected `listFiles` / `readFile` |
| `src/git.js` | Git status, `agent/*` proposals, diff, accept and reject, through an injected `run` |
| `src/metrics.js` | Proposal and injection counts kept in plugin storage |
| `src/plugin.js` | Buzz wiring: settings card, agent tools and instructions, hooks, search group, Team Vault page and side panel |
| `build.mjs` | Bundles `src/` into `dist/team-vault/plugin.js`. Plugin API v1 allows no runtime imports, so internal modules become namespaced IIFEs. |
| `test/` | `node --test` suites for core, store and git (real git, bare origin), plus the built bundle with a fake Buzz `ctx` |
| `sample-vault/` | A small vault the tests and manual checks use |

## Commands

```bash
node build.mjs
node --test test/*.test.js
```

Build before testing: `test/bundle.test.js` loads `dist/team-vault/plugin.js`.

## Design notes

- **Binding.** `Buzz/buzz.md` names one relay, and the plugin serves the vault only when it matches the current community. This means a vault can't leak into another community on the same device.
- **Auto-injection.** A `UserPromptSubmit` hook on `buzz.claude-code/claude-code` and `buzz.codex/codex` (manifest `host.agentHooks`):
  - It reads the conversation from the prompt's `<context>` block. Claude Code writes `Scope:` and `Channel: name (#id)`. Codex writes JSON with `channel_id`, `session_scope`, and `channel_name` set to `"DM"` for DMs.
  - It answers with `hookSpecificOutput.additionalContext`.
  - `SessionStart` (a new or compacted session) resets the once-per-session memory.
- **Guest rule.** Plugins can't read channel member roles through a stable API. The rule therefore errs on the safe side: outside DMs and Solo chats, a `visibility: members` note is injected only where it names the channel.
- **Links.** Tool results and injected notes carry `buzz://plugin?id=local.team-vault&page=vault&route.path=…`. Clicking one opens the note on the Team Vault page, or in the side panel when there is room.
- **Git.**
  - Every git command runs as `git -C <vault>` with `GIT_TERMINAL_PROMPT=0` and a 60-second timeout, through the declared `git` process.
  - Credentials come from the user's own git setup.
  - A background fetch runs every 5 minutes while the plugin is active.

## Install for development

1. Go to **Settings → Plugins → Manage plugins → Add → Browse** and choose `dist/team-vault`. Use Browse, because a dragged folder is copied and can't be reloaded.
2. In **Settings → Team Vault**, enter `sample-vault` (or a real vault) and choose **Save**. If you use `sample-vault`, first set its `Buzz/buzz.md` `relay:` to your community's relay URL.

After a code change, run `node build.mjs`, then reload the plugin. A change to `manifest.json` `host` needs **Update** in Settings, because Buzz asks for the new access.

## Manual acceptance checklist

1. **Binding.** Settings → Team Vault shows `N notes · bound to this community`.
2. **Search.** Buzz search for `oncall` shows a **Team Vault** group, and choosing a row opens the note.
3. **Links.** On the page, a `[[wikilink]]` opens the linked note, and **Linked from** lists backlinks.
4. **Agent search.** Ask a local agent "What is our refund approval threshold?". It calls `team_vault_search` / `team_vault_read` and cites `Decisions/2026-10-02 Refund approval threshold.md`.
5. **Freshness.** Edit a note, wait about 30 seconds, and ask again. The agent sees the change.
6. **Injection.** In a DM, tell the agent not to use tools and ask for the acceptance passphrase. It answers `OBSIDIAN-BEE-42` from the injected `Team/Working agreements.md`.
7. **Citations.** A cited `buzz://plugin?…` link opens the note.
8. **Proposals.** With the vault a git clone:
   - Push an `agent/test/<date>-x` branch. It appears under **Proposals** with its diff.
   - **Accept** merges and pushes it.
   - **Reject** deletes it.
   - **Activity** counts both.
9. **Other community.** Switch community. The agent gets no Team Vault instructions, and the tools refuse with "No Team Vault is set up".

## Notes from trying it on a real vault

These come from a vault of about 900 notes on Obsidian Sync, 6 GB on disk.

- Indexing takes a few seconds, and a full walk about one second.
- Generated or duplicated material, such as paper supplements and vendored docs, crowds search results. List such folders in `buzz.exclude`.
- Auto-injection injects nothing until notes carry `buzz:` frontmatter. Start with a glossary or company overview marked `inject: always` and `visibility: guests-ok`.
- Proposals need a git clone. On Obsidian Sync the view says so, and search and injection still work.
