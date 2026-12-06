#!/usr/bin/env bash
# Relay MCP uninstaller. Keeps your job history in ~/.relay unless you pass --purge.
set -euo pipefail
INSTALL_DIR="${RELAY_INSTALL_DIR:-$HOME/.relay-mcp}"

case "$(uname -s)" in
  Darwin) CFG="$HOME/Library/Application Support/Claude/claude_desktop_config.json" ;;
  *)      CFG="${XDG_CONFIG_HOME:-$HOME/.config}/Claude/claude_desktop_config.json" ;;
esac

if [ -f "$CFG" ] && command -v node >/dev/null 2>&1; then
  cp "$CFG" "$CFG.bak-$(date +%Y%m%d-%H%M%S)"
  node -e '
const fs = require("fs"); const f = process.argv[1];
const c = JSON.parse(fs.readFileSync(f, "utf8"));
if (c.mcpServers) delete c.mcpServers.relay;
fs.writeFileSync(f, JSON.stringify(c, null, 2) + "\n");' "$CFG"
  echo "Removed relay from Claude Desktop config."
fi
command -v claude >/dev/null 2>&1 && claude mcp remove relay -s user >/dev/null 2>&1 && echo "Removed relay from Claude Code." || true
rm -rf "$INSTALL_DIR" && echo "Deleted $INSTALL_DIR."
if [ "${1:-}" = "--purge" ]; then rm -rf "${RELAY_HOME:-$HOME/.relay}" && echo "Deleted job history."; fi
echo "Done. Restart Claude Desktop."
