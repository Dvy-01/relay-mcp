#!/usr/bin/env node
// Relay MCP — Claude directs, Codex / Cursor execute.
// Zero dependencies. stdio JSON-RPC (newline-delimited), MCP tools only.
// Jobs run detached in a login shell and persist in ~/.relay/jobs/<id>/.

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const ROOT = process.env.RELAY_HOME || path.join(os.homedir(), ".relay");
const JOBS = path.join(ROOT, "jobs");
fs.mkdirSync(JOBS, { recursive: true });

const SHELL = fs.existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash";
const MAX_RESULT_CHARS = Number(process.env.RELAY_MAX_CHARS || 4000);

const PREAMBLE = `You are the EXECUTOR. A director (another AI) wrote the spec below. Rules:
- Do the whole job autonomously. Do not ask questions; make reasonable calls and note them.
- If AGENTS.md or CLAUDE.md exists in the working directory, read it first and follow it.
- Stay inside the working directory. Do not touch unrelated files.
- Run the strongest available check (build, tests, lint, or running the script) before finishing.
- Your FINAL message must be a short report, max 15 lines, exactly in this shape:
STATUS: done | partial | blocked
SUMMARY: <1-3 lines>
FILES: <changed/created files>
VERIFIED: <what you ran and the result>
ISSUES: <open problems or decisions you made, or none>
--- SPEC ---
`;

// ---------- helpers ----------
const now = () => new Date().toISOString();
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const jobDir = (id) => path.join(JOBS, id);
const readMaybe = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
const tail = (s, n) => (s || "").trimEnd().split("\n").slice(-n).join("\n");
const clip = (s, n = MAX_RESULT_CHARS) =>
  !s ? "" : s.length <= n ? s : s.slice(0, n) + `\n…[clipped ${s.length - n} chars — full text in job folder]`;
const expand = (p) => (p && p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);

function loadMeta(id) {
  const m = readMaybe(path.join(jobDir(id), "meta.json"));
  if (!m) throw new Error(`no job ${id}`);
  return JSON.parse(m);
}
const saveMeta = (m) => fs.writeFileSync(path.join(jobDir(m.id), "meta.json"), JSON.stringify(m, null, 2));

function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

function state(m) {
  const code = readMaybe(path.join(jobDir(m.id), "exit_code"));
  if (code !== null) return { state: Number(code.trim()) === 0 ? "done" : "failed", exit_code: Number(code.trim()) };
  if (m.cancelled) return { state: "cancelled" };
  return alive(m.pid) ? { state: "running" } : { state: "lost" };
}

function git(cwd, args) {
  try { return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 }).trim(); }
  catch { return null; }
}

function agentCommand(agent, mode, model, dir, cwd, network) {
  const P = `"$(cat ${sq(path.join(dir, "prompt.md"))})"`;
  if (agent === "codex") {
    const sandbox = mode === "read" ? "read-only" : "workspace-write";
    return `codex exec --skip-git-repo-check --sandbox ${sandbox} -C ${sq(cwd)}` +
      (model ? ` -m ${sq(model)}` : "") +
      (network && mode !== "read" ? " -c sandbox_workspace_write.network_access=true" : "") +
      ` -o ${sq(path.join(dir, "final.md"))} ${P}`;
  }
  if (agent === "cursor") {
    const bin = `$(command -v cursor-agent || command -v agent)`;
    return `${bin} -p --output-format text` + (mode === "read" ? "" : " --force") +
      (model ? ` --model ${sq(model)}` : "") + ` ${P} | tee ${sq(path.join(dir, "final.md"))}`;
  }
  if (agent === "antigravity") {
    // agy -p swallows the next arg as the prompt, so the prompt goes right after -p.
    // agy may drop stdout when it is not a TTY, so run it under a pseudo-terminal and strip ANSI codes.
    const inner = `agy --dangerously-skip-permissions` + (mode === "read" ? " --mode plan" : " --mode accept-edits") +
      (model ? ` --model ${sq(model)}` : "") + ` -p ${P}`;
    const pty = process.platform === "darwin"
      ? `script -q /dev/null ${SHELL} -lc ${sq(inner)}`
      : `script -q -e -c ${sq(inner)} /dev/null`;
    const strip = String.raw`perl -pe 's/\e\[[0-9;?]*[ -\/]*[@-~]//g; s/\e\][^\a]*\a//g; s/\r//g'`;
    return `${pty} < /dev/null | ${strip} | tee ${sq(path.join(dir, "final.md"))}`;
  }
  throw new Error(`unknown agent ${agent}`);
}

// ---------- tool implementations ----------
function delegate({ agent = "codex", cwd, task, context = "", mode = "write", model, network = false }) {
  if (!task) throw new Error("task is required");
  cwd = path.resolve(expand(cwd || os.homedir()));
  if (!fs.existsSync(cwd)) fs.mkdirSync(cwd, { recursive: true });

  const id = `${agent}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = jobDir(id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "prompt.md"), PREAMBLE + task + (context ? `\n\n--- CONTEXT ---\n${context}` : ""));

  const isRepo = git(cwd, ["rev-parse", "--is-inside-work-tree"]) === "true";
  const baseline = isRepo ? (git(cwd, ["status", "--porcelain"]) || "") : null;

  const cmd = agentCommand(agent, mode, model, dir, cwd, network);
  const script = `set -o pipefail\ncd ${sq(cwd)} || exit 97\n${cmd}\necho $? > ${sq(path.join(dir, "exit_code"))}`;
  fs.writeFileSync(path.join(dir, "run.sh"), script);

  const out = fs.openSync(path.join(dir, "stdout.log"), "a");
  const err = fs.openSync(path.join(dir, "stderr.log"), "a");
  const child = spawn(SHELL, ["-lc", script], { cwd, detached: true, stdio: ["ignore", out, err] });
  child.unref();

  const meta = { id, agent, mode, network, model: model || null, cwd, isRepo, baseline, pid: child.pid,
    started: now(), title: task.split("\n")[0].slice(0, 100) };
  saveMeta(meta);
  return `Started ${id} (${agent}, ${mode}) in ${cwd}. Use relay_wait to block until done.`;
}

function statusLine(m) {
  const s = state(m);
  const secs = Math.round((Date.now() - Date.parse(m.started)) / 1000);
  return `${m.id} | ${s.state}${s.exit_code !== undefined ? ` (exit ${s.exit_code})` : ""} | ${secs}s | ${m.title}`;
}

function status({ job_id, lines = 6 }) {
  const m = loadMeta(job_id);
  const dir = jobDir(job_id);
  const progress = tail(readMaybe(path.join(dir, "stderr.log")), lines) || tail(readMaybe(path.join(dir, "stdout.log")), lines);
  return `${statusLine(m)}\n--- recent ---\n${clip(progress, 1200) || "(no output yet)"}`;
}

function result({ job_id, full = false }) {
  const m = loadMeta(job_id);
  const dir = jobDir(job_id);
  const s = state(m);
  if (s.state === "running") return `${statusLine(m)}\nStill running — call relay_wait.`;

  let report = readMaybe(path.join(dir, "final.md")) || tail(readMaybe(path.join(dir, "stdout.log")), 40);
  let out = `${statusLine(m)}\n\n=== REPORT ===\n${full ? report : clip(report)}`;

  if (m.isRepo) {
    const stat = git(m.cwd, ["diff", "--stat", "HEAD"]) || "";
    const now = (git(m.cwd, ["status", "--porcelain"]) || "").split("\n").filter(Boolean);
    const before = new Set((m.baseline || "").split("\n").filter(Boolean));
    const changed = now.filter((l) => !before.has(l));
    out += `\n\n=== GIT (vs HEAD) ===\n${clip(tail(stat, 25), 2000) || "(no tracked diff)"}` +
      `\nNew/changed since job start: ${changed.length ? changed.slice(0, 40).join(", ") : "none"}`;
  }
  if (s.state !== "done") out += `\n\n=== STDERR tail ===\n${clip(tail(readMaybe(path.join(dir, "stderr.log")), 15), 1500)}`;
  out += `\n\nLogs: ${dir}`;
  return out;
}

async function wait({ job_id, timeout_s = 110 }) {
  const m = loadMeta(job_id);
  const end = Date.now() + Math.min(Math.max(timeout_s, 5), 300) * 1000;
  while (Date.now() < end) {
    if (state(m).state !== "running") return result({ job_id });
    await new Promise((r) => setTimeout(r, 3000));
  }
  return `${statusLine(m)}\nStill running after ${timeout_s}s — call relay_wait again.`;
}

function list({ limit = 15 }) {
  const ids = fs.readdirSync(JOBS).filter((d) => fs.existsSync(path.join(JOBS, d, "meta.json")));
  const metas = ids.map(loadMeta).sort((a, b) => b.started.localeCompare(a.started)).slice(0, limit);
  return metas.length ? metas.map(statusLine).join("\n") : "No jobs yet.";
}

function cancel({ job_id }) {
  const m = loadMeta(job_id);
  try { process.kill(-m.pid, "SIGTERM"); } catch { try { process.kill(m.pid, "SIGTERM"); } catch {} }
  m.cancelled = true; saveMeta(m);
  return `Cancelled ${job_id}.`;
}

function doctor() {
  const probe = (c) => {
    try { return execFileSync(SHELL, ["-lc", c], { encoding: "utf8", timeout: 15000 }).trim() || "ok"; }
    catch (e) { return `MISSING (${(e.stderr || e.message || "").toString().split("\n")[0]})`; }
  };
  return [
    `codex:  ${probe("command -v codex && codex --version")}`,
    `cursor: ${probe("(command -v cursor-agent || command -v agent) && $(command -v cursor-agent || command -v agent) --version")}`,
    `agy:    ${probe("command -v agy && agy --version")}`,
    `git:    ${probe("git --version")}`,
    `jobs:   ${JOBS}`,
  ].join("\n");
}

// ---------- MCP plumbing ----------
const TOOLS = [
  { name: "relay_delegate", fn: delegate,
    description: "Hand heavy work to Codex or Cursor running headless on this Mac; returns a job id immediately. " +
      "Use for any multi-file coding, refactors, debugging loops, scaffolding, Remotion/video code, scripts, renders. " +
      "Write `task` as a tight spec: goal, exact files/paths, constraints, acceptance checks. The executor sees nothing of this chat, so put every needed fact in task/context. " +
      "agent: 'codex' (default, sandboxed, strongest for big builds), 'cursor', or 'antigravity' (Google agy CLI, Gemini models; experimental). mode: 'write' (edits files) or 'read' (analysis only). Jobs can run in parallel.",
    inputSchema: { type: "object", required: ["task", "cwd"], properties: {
      agent: { type: "string", enum: ["codex", "cursor", "antigravity"] },
      cwd: { type: "string", description: "Absolute project dir (~ ok). Created if missing." },
      task: { type: "string", description: "The spec." },
      context: { type: "string", description: "Optional extra facts: snippets, decisions, error output." },
      mode: { type: "string", enum: ["write", "read"] },
      model: { type: "string", description: "Optional model override for the agent CLI." },
      network: { type: "boolean", description: "Codex only: allow internet inside the sandbox (API calls like ElevenLabs, pnpm install). Default false. Cursor always has network." } } } },
  { name: "relay_wait", fn: wait,
    description: "Block until a job finishes (or timeout_s, default 110), then return its compact report + git diff stat. Prefer this over polling.",
    inputSchema: { type: "object", required: ["job_id"], properties: { job_id: { type: "string" }, timeout_s: { type: "number" } } } },
  { name: "relay_status", fn: status,
    description: "Quick look at a job: state, runtime, last few output lines.",
    inputSchema: { type: "object", required: ["job_id"], properties: { job_id: { type: "string" }, lines: { type: "number" } } } },
  { name: "relay_result", fn: result,
    description: "Final report of a finished job (clipped unless full=true) plus git changes.",
    inputSchema: { type: "object", required: ["job_id"], properties: { job_id: { type: "string" }, full: { type: "boolean" } } } },
  { name: "relay_list", fn: list,
    description: "List recent jobs with state.",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } } },
  { name: "relay_cancel", fn: cancel,
    description: "Kill a running job.",
    inputSchema: { type: "object", required: ["job_id"], properties: { job_id: { type: "string" } } } },
  { name: "relay_doctor", fn: doctor,
    description: "Check that codex / cursor-agent / agy / git are installed and reachable.",
    inputSchema: { type: "object", properties: {} } },
];

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  try {
    if (method === "initialize")
      return send({ jsonrpc: "2.0", id, result: {
        protocolVersion: params?.protocolVersion || "2025-06-18",
        capabilities: { tools: {} }, serverInfo: { name: "relay", version: "1.1.0" } } });
    if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list")
      return send({ jsonrpc: "2.0", id, result: { tools: TOOLS.map(({ fn, ...t }) => t) } });
    if (method === "tools/call") {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) throw new Error(`unknown tool ${params.name}`);
      try {
        const text = await tool.fn(params.arguments || {});
        return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
      } catch (e) {
        return send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: String(e.message || e) }] } });
      }
    }
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
  } catch (e) {
    send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(e.message || e) } });
  }
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  try { handle(JSON.parse(line)); } catch {}
});
