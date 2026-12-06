#!/usr/bin/env bash
# Relay MCP installer — macOS & Linux
# Installs the server, wires it into Claude Desktop (and Claude Code if present),
# then checks which executor agents (Codex / Cursor / Antigravity) are ready.
set -euo pipefail

INSTALL_DIR="${RELAY_INSTALL_DIR:-$HOME/.relay-mcp}"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]:-.}")" 2>/dev/null && pwd || pwd)"

ok()   { printf "  \033[32m✓\033[0m %s\n" "$1"; }
warn() { printf "  \033[33m!\033[0m %s\n" "$1"; }
fail() { printf "  \033[31m✗\033[0m %s\n" "$1"; exit 1; }

echo
echo "Relay MCP — Claude directs, Codex / Cursor / Antigravity execute"
echo

# 1. Node.js
NODE="$(command -v node || true)"
[ -z "$NODE" ] && fail "Node.js 18+ is required. Install it from https://nodejs.org (or: brew install node), then re-run."
NODE_MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 18 ] || fail "Node.js 18+ required (found $("$NODE" -v))."
ok "Node $("$NODE" -v) at $NODE"

# 2. Copy server (or download it when run via curl | bash)
RAW="${RELAY_RAW:-https://raw.githubusercontent.com/Dvy-01/relay-mcp/main}"
mkdir -p "$INSTALL_DIR"
if [ -f "$SRC/server.mjs" ]; then
  cp "$SRC/server.mjs" "$INSTALL_DIR/server.mjs"
else
  curl -fsSL "$RAW/server.mjs" -o "$INSTALL_DIR/server.mjs" || fail "Could not download server.mjs from $RAW"
fi
"$NODE" --check "$INSTALL_DIR/server.mjs" || fail "server.mjs is corrupted — re-run the installer."
ok "Server installed to $INSTALL_DIR/server.mjs"

# 3. Claude Desktop config
case "$(uname -s)" in
  Darwin) CFG="$HOME/Library/Application Support/Claude/claude_desktop_config.json" ;;
  Linux)  CFG="${XDG_CONFIG_HOME:-$HOME/.config}/Claude/claude_desktop_config.json" ;;
  *)      fail "Unsupported OS. Relay runs on macOS and Linux (Windows: use WSL + Claude Code)." ;;
esac
mkdir -p "$(dirname "$CFG")"
if [ -f "$CFG" ]; then
  BACKUP="$CFG.bak-$(date +%Y%m%d-%H%M%S)"
  cp "$CFG" "$BACKUP"
  ok "Backed up Claude Desktop config → $(basename "$BACKUP")"
fi
"$NODE" -e '
const fs = require("fs");
const [cfg, node, server] = process.argv.slice(1);
let c = {};
if (fs.existsSync(cfg)) {
  const raw = fs.readFileSync(cfg, "utf8").trim();
  if (raw) { try { c = JSON.parse(raw); } catch (e) { console.error("Your claude_desktop_config.json is not valid JSON — fix or delete it, then re-run."); process.exit(2); } }
}
c.mcpServers = c.mcpServers || {};
c.mcpServers.relay = { command: node, args: [server] };
fs.writeFileSync(cfg, JSON.stringify(c, null, 2) + "\n");
' "$CFG" "$NODE" "$INSTALL_DIR/server.mjs" || fail "Could not update Claude Desktop config."
ok "Added \"relay\" to Claude Desktop"

# 4. Claude Code (optional)
if command -v claude >/dev/null 2>&1; then
  claude mcp remove relay -s user >/dev/null 2>&1 || true
  if claude mcp add -s user relay -- "$NODE" "$INSTALL_DIR/server.mjs" >/dev/null 2>&1; then
    ok "Added \"relay\" to Claude Code (user scope)"
  else
    warn "Claude Code found but auto-add failed. Run: claude mcp add -s user relay -- \"$NODE\" \"$INSTALL_DIR/server.mjs\""
  fi
fi

# 5. Executor agents (checked through a login shell, same as Relay uses)
echo
echo "Executor agents (you need at least one):"
SH="$(command -v zsh || command -v bash)"
have() { "$SH" -lc "command -v $1" >/dev/null 2>&1; }
READY=0
if have codex; then ok "Codex CLI found";            READY=1; else warn "Codex CLI missing      → npm i -g @openai/codex   then: codex login"; fi
if have cursor-agent || have agent; then ok "Cursor CLI found"; READY=1; else warn "Cursor CLI missing     → curl https://cursor.com/install -fsS | bash   then: cursor-agent login"; fi
if have agy; then ok "Antigravity CLI found";      READY=1; else warn "Antigravity (optional) → curl -fsSL https://antigravity.google/cli/install.sh | bash   then run: agy   (sign in once)"; fi
have git && ok "git found" || warn "git missing — Relay still works, but can't show you what changed."

echo
echo "Next:"
[ "$READY" -eq 0 ] && echo "  • Install and log in to at least one agent above."
echo "  • Log in to each agent once in Terminal (codex login / cursor-agent login / agy)."
echo "  • Fully quit Claude Desktop (Cmd+Q) and reopen it."
echo "  • In Claude, say: run relay_doctor"
echo "  • Recommended: add the relay-director skill so Claude delegates by default (see README)."
echo
