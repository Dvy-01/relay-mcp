# Relay: make Claude the director, let Codex & Cursor do the heavy lifting

Hitting your Claude usage limits? Relay is a small MCP server that turns Claude into a **director**.
Claude plans the work and writes a tight spec. Relay hands the job to **Codex**, **Cursor** or **Google Antigravity**,
which run in the background on your machine. Claude only reads back a ≤15-line report and a summary of what
changed in git, then accepts the work or sends it back.

The coding, debugging loops and builds burn the other tools' quotas. Claude spends about 1–2k tokens per job
instead of 50k+.

```
You ──► Claude (director) ──spec──► Relay ──► Codex / Cursor / Antigravity (executors)
                 ▲                                         │
                 └────────── short report + git diff ◄─────┘
```

- **Zero dependencies:** one Node file, nothing to `npm install`
- **Runs jobs in parallel**, in the background; jobs keep running if Claude restarts
- **Every job is logged** in `~/.relay/jobs/<id>/` (spec, logs, final report)
- **Works with Claude Desktop and Claude Code**

---

## Requirements

- **macOS or Linux.** On Windows, use WSL with Claude Code.
- **Node.js 18+.** Check with `node -v`; install from [nodejs.org](https://nodejs.org) or with `brew install node`.
- **At least one executor agent**, logged in:

| Agent | Install | Log in once |
|---|---|---|
| Codex (OpenAI) | `npm i -g @openai/codex` | `codex login` |
| Cursor | `curl https://cursor.com/install -fsS \| bash` | `cursor-agent login` |
| Antigravity (Google), *experimental* | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | run `agy` and sign in |

Codex uses your ChatGPT plan, Cursor your Cursor plan, Antigravity your Google account. Having two or three
gives you more combined headroom.

---

## Install (2 minutes)

1. Open Terminal and run:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/Dvy-01/relay-mcp/main/install.sh | bash
   ```
   Prefer to read the code first? `git clone https://github.com/Dvy-01/relay-mcp && cd relay-mcp && bash install.sh`

   The installer copies the server to `~/.relay-mcp/` and adds `relay` to Claude Desktop's config (it backs
   up the config first). It also adds Relay to Claude Code if you have it, and tells you which agents are ready.
2. **Fully quit Claude Desktop (Cmd+Q)** and reopen it.
3. In Claude, type: **`run relay_doctor`**. You should see every agent you installed listed with a path and version.

### Recommended: add the director skill

The skill teaches Claude *when* to delegate, how to write specs, how to review the work, and when to stop and
ask you. Without it, Claude only delegates when you ask.

- **Claude app:** download [`relay-director.zip`](https://github.com/Dvy-01/relay-mcp/raw/main/skill/relay-director.zip) and upload it in Claude's Skills settings (Settings → Capabilities → Skills).
- **Claude Code:** `mkdir -p ~/.claude/skills/relay-director && curl -fsSL https://raw.githubusercontent.com/Dvy-01/relay-mcp/main/skill/relay-director/SKILL.md -o ~/.claude/skills/relay-director/SKILL.md`

---

## Use it

Just work normally. With the skill on, Claude delegates heavy tasks by itself. You can also be explicit:

> Build a Next.js landing page in ~/Projects/site with a hero, pricing and FAQ. Delegate it to Codex.

> Have Cursor fix the failing tests in ~/Projects/api, then have Codex review the change.

> Use Codex with network on to add Stripe checkout to ~/Projects/shop.

**Tip:** put an `AGENTS.md` in each project describing the stack, commands and rules. Every agent reads it first,
so every spec can be shorter. You can ask Claude: *"have Codex write an AGENTS.md for this repo."*

### Tools Claude gets

| Tool | What it does |
|---|---|
| `relay_delegate` | Start a job: `agent` (codex / cursor / antigravity), `cwd`, `task`, optional `context`, `mode` (write/read), `model`, `network` (Codex only) |
| `relay_wait` | Wait for a job to finish, then return the report + git changes |
| `relay_status` | Peek at a running job |
| `relay_result` | Full report (`full: true` for unclipped) |
| `relay_list` | Recent jobs |
| `relay_cancel` | Kill a job |
| `relay_doctor` | Check which agents are installed |

---

## Safety: read this

| Agent | Can edit | Sandbox |
|---|---|---|
| Codex | only inside the project folder | yes (no internet unless `network: true`) |
| Cursor | anything your user account can | **no**; edits apply automatically |
| Antigravity | anything your user account can | **no**; edits apply automatically |

- Only point Cursor and Antigravity at project folders, never your home folder.
- `mode: "read"` = analysis only, no edits (all agents).
- Use git in your projects so every change can be reviewed and undone.

---

## Troubleshooting

- **Relay tools don't show up in Claude:** quit Claude fully (Cmd+Q), not just the window. Check that `relay`
  appears in `~/Library/Application Support/Claude/claude_desktop_config.json`.
- **`relay_doctor` says an agent is MISSING but it works in Terminal:** Relay looks for agents through a login
  shell. Add the agent's folder to your PATH in `~/.zprofile` (not only `~/.zshrc`), e.g.
  `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zprofile`
- **A job fails with "authentication required":** log in to that agent once in Terminal.
- **You switched Node versions (nvm) and Relay stopped working:** run `bash install.sh` again.
- **Something looks off in a job:** everything is in `~/.relay/jobs/<job-id>/` (`prompt.md`, `run.sh`,
  `stdout.log`, `stderr.log`, `final.md`).

**Settings (optional, as environment variables in the config entry):** `RELAY_HOME` changes where jobs are
stored; `RELAY_MAX_CHARS` changes how much of each report Claude reads (default 4000).

## Uninstall

```bash
curl -fsSL https://raw.githubusercontent.com/Dvy-01/relay-mcp/main/uninstall.sh | bash             # keeps job history
curl -fsSL https://raw.githubusercontent.com/Dvy-01/relay-mcp/main/uninstall.sh | bash -s -- --purge # also deletes ~/.relay
```

MIT License.
