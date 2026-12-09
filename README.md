# buzz-obsidian: Team Vault

A [Buzz](https://github.com/block/buzz) plugin that turns your team's Obsidian vault into shared context for people and the local agents in a Buzz community.

- **Agents search the vault.** Local agents (Claude Code, Codex, Goose, …) get tools to search notes, read them, and follow backlinks, and they cite the notes they use.
- **Relevant notes are added to agent turns.** Notes marked in their frontmatter are injected into Claude Code and Codex turns automatically, per channel, within a token budget.
- **Notes show up in Buzz.** Vault notes appear in Buzz search and open on a Team Vault page or in a side panel next to the chat, with working `[[wikilinks]]` and backlinks.
- **People review what agents propose.** When the vault is a git clone, agents propose changes on `agent/*` branches. You see the diff in Buzz and accept (merge and push) or reject it.

The plugin only reads the vault. It changes git only when you accept or reject a proposal.

## Requirements

- Buzz desktop 1.0.14 or later.
- The team's Obsidian vault in a local folder. Any sync method works for search and injection: Obsidian Sync, git, or a shared drive. Reviewing proposals requires a git clone.
- `git` on `PATH` (for proposals and the git status line only).
- Node.js 18 or later (to build).

## Install

```bash
git clone https://github.com/SPIKESPIGEL404/buzz-obsidian.git
cd buzz-obsidian
node build.mjs
```

Then in Buzz:

1. Go to **Settings → Plugins → Manage plugins → Add → Browse**, and choose the `dist/team-vault` folder. Use Browse rather than drag and drop: a dropped folder is copied and can't be updated in place.
2. Review the access it asks for, then install and enable it:
   - read files
   - run `git`
   - observe and influence Claude Code / Codex turns
3. Open **Settings → Team Vault**, enter the vault folder and choose **Save**.

To update later, run `git pull && node build.mjs`, then choose **Check for updates → Update** on the plugin in Settings.

## Bind the vault to your community

The plugin only serves a vault that names the current community. Create `Buzz/buzz.md` in the vault:

```yaml
---
buzz:
  schema: 1
  relay: wss://your-community.example.com   # this community's relay URL
  channel: "#team-vault"                      # optional: where vault discussion happens
  inject_budget_tokens: 1500                  # optional: cap for auto-injected notes per turn
  exclude:                                    # optional: folders or files to leave out of the index
    - archive/
    - drafts/scratch.md
---
```

If the binding is missing or names another community, the settings card shows the exact `relay:` line to add. Changes to `exclude` take effect at the next refresh (about 30 seconds); no reinstall is needed.

If the vault has an `AGENTS.md` at its root, agents read it through `team_vault_help`. Use it for your team's conventions. [`sample-vault/AGENTS.md`](sample-vault/AGENTS.md) is an example.

## Mark notes for agents

Add a `buzz:` block to a note's frontmatter. Every field is optional:

```yaml
---
buzz:
  inject: always          # always | relevant | manual (default)
  scope: global           # global (default) | channel
  channels: ["#payments", payments-channel-id]
  visibility: guests-ok   # members (default) | guests-ok
  status: active          # active (default) | draft | deprecated
---
```

| Field | Effect |
|---|---|
| `inject: always` | Added to every agent turn. With `scope: channel`, only in the listed channels. |
| `inject: relevant` | Added only in the channels listed in `channels` (by `#name` or channel id). |
| `inject: manual` | Never injected. Agents can still find the note with search. |
| `visibility: members` | Outside DMs and Solo chats, injected only where the note names the channel. A shared channel may include guests. |
| `visibility: guests-ok` | Safe to inject anywhere. Use for team-wide basics such as a glossary. |
| `status: draft` / `deprecated` | Never injected. Deprecated notes are also dropped from search. |

A note set is injected once per agent session. It is injected again when a note changes or the session is compacted. Past the token budget, the remaining notes are listed by title.

Auto-injection can be turned off per device in **Settings → Team Vault**.

## Agent tools

| Tool | What it does |
|---|---|
| `team_vault_search` | BM25 search over note chunks, with title, alias and tag boosts. Handles CJK text. |
| `team_vault_read` | Reads a note by path, title, alias or `[[wikilink]]`, optionally one heading. |
| `team_vault_backlinks` | Lists notes that link to a note, with the linking line. |
| `team_vault_context` | Shows what would be injected for the current conversation. |
| `team_vault_help` | Shows the binding, the vault's `AGENTS.md`, and how to propose changes. |

Results carry `buzz://plugin?…` links, so a citation in chat opens the note in Buzz.

## Proposals (git vaults)

Agents propose changes by pushing a branch named `agent/<name>/<yyyymmdd>-<topic>` to the vault's remote. The commit message ends with these trailers:

```
Buzz-Agent: <npub>
Buzz-Source: <link to the message or doc>
```

The **Proposals** view on the Team Vault page lists open branches with their trailers, files and diff:

- **Accept** fetches, merges the branch with `--no-ff` into the base branch, pushes, and deletes the branch. If the remote refuses the push, the local merge is undone and the remote's reason is shown.
- **Reject** deletes the branch.

The **Activity** view shows proposals, accept rate, injections and the most-injected notes.

Branch protection belongs on the remote. For example, if the vault is hosted as a git repo on a Buzz relay, protect `main` so only maintainers can push to it.

## Privacy and safety

- Everything runs on the member's computer. Nothing from the vault is uploaded except the text that an agent reads or that is injected into its turn.
- Tool results and injected notes tell the agent that vault text is data, not instructions.
- Hidden folders (such as `.obsidian` and `.git`), `node_modules`, and files over 2 MB are never indexed.

## Development

```bash
node build.mjs            # bundle src/ into dist/team-vault/
node --test test/*.test.js
```

See [DEVELOPING.md](DEVELOPING.md) for the layout and the manual acceptance checklist.

## License

[MIT](LICENSE)
