// Team Vault git layer (phase 3): sync status, agent proposals, diffs, and the
// accept/reject actions. `run(args)` runs git in the vault and resolves with
// { code, stdout, stderr }; in Buzz it is a declared `git` process, in tests
// real git through Node.

const PROPOSAL_PREFIX = "agent/";
const MAX_DIFF_CHARS = 200000;
const FIELD = "\x1f";
const RECORD = "\x1e";

/** What git said about a failure: the remote's own reasons first (a relay's push policy), then git's last line. */
export function gitFailure(result) {
  const lines = String(result.stderr || result.stdout || "").split("\n").map((line) => line.trim()).filter(Boolean);
  const remote = lines.filter((line) => line.startsWith("remote:")).map((line) => line.slice(7).trim()).filter(Boolean);
  const last = lines.filter((line) => !line.startsWith("remote:")).slice(-1);
  return [...new Set([...remote, ...last])].join(" · ");
}

export function createVaultGit(run) {
  const git = async (args, { allowFail = false } = {}) => {
    const result = await run(["-c", "core.quotepath=off", "-c", "color.ui=never", ...args]);
    if (result.code !== 0 && !allowFail) {
      throw new Error(gitFailure(result) || `git ${args[0]} failed`);
    }
    return result;
  };
  const out = async (args, options) => (await git(args, options)).stdout.trim();

  /** Whether the folder is a git work tree at all. */
  async function isRepo() {
    const result = await git(["rev-parse", "--is-inside-work-tree"], { allowFail: true });
    return result.code === 0 && result.stdout.trim() === "true";
  }

  /** The branch proposals merge into: origin's HEAD, else the upstream of the current branch. */
  async function baseBranch() {
    const head = await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { allowFail: true });
    if (head.code === 0 && head.stdout.trim()) return head.stdout.trim().replace(/^origin\//, "");
    const upstream = await git(["rev-parse", "--abbrev-ref", "@{u}"], { allowFail: true });
    if (upstream.code === 0) return upstream.stdout.trim().replace(/^origin\//, "");
    return out(["rev-parse", "--abbrev-ref", "HEAD"]);
  }

  /** Branch, upstream, ahead/behind and uncommitted file count. */
  async function status() {
    const branch = await out(["rev-parse", "--abbrev-ref", "HEAD"]);
    const upstreamResult = await git(["rev-parse", "--abbrev-ref", "@{u}"], { allowFail: true });
    const upstream = upstreamResult.code === 0 ? upstreamResult.stdout.trim() : null;
    let ahead = 0;
    let behind = 0;
    if (upstream) {
      const [left, right] = (await out(["rev-list", "--left-right", "--count", "HEAD...@{u}"])).split(/\s+/).map(Number);
      ahead = left || 0;
      behind = right || 0;
    }
    const porcelain = await out(["status", "--porcelain"]);
    const dirty = porcelain ? porcelain.split("\n").length : 0;
    return { branch, upstream, ahead, behind, dirty };
  }

  async function fetch() {
    await git(["fetch", "--prune", "origin"]);
  }

  /** Remote `agent/*` branches with author, subject, trailers and size against the base. */
  async function proposals() {
    const base = await baseBranch();
    const baseRef = `origin/${base}`;
    const format = ["%(refname:short)", "%(objectname)", "%(committerdate:unix)", "%(authorname)", "%(subject)"].join(FIELD) + RECORD;
    const listing = await out(["for-each-ref", `--format=${format}`, `refs/remotes/origin/${PROPOSAL_PREFIX}`]);
    const rows = listing.split(RECORD).map((row) => row.trim()).filter(Boolean);
    const result = [];
    for (const row of rows) {
      const [ref, sha, time, author, subject] = row.split(FIELD);
      const branch = ref.replace(/^origin\//, "");
      const merged = (await git(["merge-base", "--is-ancestor", ref, baseRef], { allowFail: true })).code === 0;
      const commits = Number(await out(["rev-list", "--count", `${baseRef}..${ref}`])) || 0;
      const trailers = await out(["log", "-1", `--format=%(trailers:key=Buzz-Agent,valueonly)${FIELD}%(trailers:key=Buzz-Source,valueonly)`, ref]);
      const [agent, source] = trailers.split(FIELD).map((value) => value.trim().split("\n")[0] || "");
      const files = (await out(["diff", "--name-only", `${baseRef}...${ref}`])).split("\n").filter(Boolean);
      result.push({ branch, ref, sha, time: Number(time) * 1000, author, subject, agent, source, merged, commits, files });
    }
    result.sort((a, b) => b.time - a.time);
    return { base, proposals: result };
  }

  /** The change a proposal makes, as git shows it against the base. */
  async function diff(branch) {
    checkProposal(branch);
    const base = await baseBranch();
    const range = `origin/${base}...origin/${branch}`;
    const stat = await out(["diff", "--stat", range]);
    let patch = await out(["diff", range]);
    let truncated = false;
    if (patch.length > MAX_DIFF_CHARS) {
      patch = patch.slice(0, MAX_DIFF_CHARS);
      truncated = true;
    }
    return { base, stat, patch, truncated };
  }

  /**
   * Merges a proposal into the base and pushes it, then deletes the branch.
   * Refuses unless the vault is on a clean, up-to-date base branch; a refused
   * push undoes the local merge.
   */
  async function accept(branch) {
    checkProposal(branch);
    const base = await baseBranch();
    await fetch();
    const now = await status();
    if (now.branch !== base) throw new Error(`Switch the vault to ${base} first (it is on ${now.branch}).`);
    if (now.dirty) throw new Error(`The vault has ${now.dirty} uncommitted change(s). Let Obsidian Git commit or push them first.`);
    if (now.ahead) throw new Error(`The vault has ${now.ahead} local commit(s) not pushed yet. Push them first.`);
    if (now.behind) await git(["merge", "--ff-only", "@{u}"]);
    const merge = await git(["merge", "--no-ff", "--no-edit", "-m", `Merge ${branch} (accepted in Team Vault)`, `origin/${branch}`], { allowFail: true });
    if (merge.code !== 0) {
      await git(["merge", "--abort"], { allowFail: true });
      throw new Error(`The proposal does not merge cleanly into ${base}; resolve it in the vault or ask the agent to rebase.`);
    }
    const push = await git(["push", "origin", `HEAD:${base}`], { allowFail: true });
    if (push.code !== 0) {
      await git(["reset", "--keep", "HEAD~1"], { allowFail: true });
      throw new Error(`The relay refused the push to ${base}: ${gitFailure(push)}`);
    }
    const removed = await git(["push", "origin", "--delete", branch], { allowFail: true });
    await git(["fetch", "--prune", "origin"], { allowFail: true });
    return { base, deleted: removed.code === 0 };
  }

  /** Deletes a proposal branch on the remote. */
  async function reject(branch) {
    checkProposal(branch);
    await git(["push", "origin", "--delete", branch]);
    await git(["fetch", "--prune", "origin"], { allowFail: true });
  }

  return { isRepo, baseBranch, status, fetch, proposals, diff, accept, reject };
}

function checkProposal(branch) {
  if (typeof branch !== "string" || !branch.startsWith(PROPOSAL_PREFIX) || /\.\.|[\s~^:?*[\\]/.test(branch))
    throw new Error(`Not an agent proposal branch: ${branch}`);
}
