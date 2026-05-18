/**
 * MCP test harness — chat with a real OpenAI agent that has your MCP's
 * tools wired in. Tests the "how does an agent USE my tools" layer that
 * the protocol-level stdio dance can't tell you.
 *
 * Usage (inside Alacorn sandbox or anywhere with Node 20+):
 *
 *   OPENAI_API_KEY=sk-...  npm run test:agent
 *
 * Reads:
 *   - ./alacorn-mcp.json    — to find MCPs + required env (needs[])
 *   - ./dist/server-*.js    — must exist, run `npm run build` first
 *   - process.env           — for both the partner needs[] AND OPENAI_API_KEY
 *
 * REPL commands:
 *   <free text>             talk to the agent
 *   /tools                  list registered tools + schemas
 *   /call <name> <json>     call a tool directly, bypass the agent
 *   /trace                  dump conversation history
 *   /reset                  clear conversation, keep MCP connected
 *   /q | /quit              exit
 *
 * The MCP subprocess's stderr is forwarded inline so any `console.error`
 * in your server shows up here for free.
 */

import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import OpenAI from "openai";

// ── ANSI helpers (no chalk dep) ────────────────────────────────────────

const ANSI = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", gray: "\x1b[90m",
  red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m",
  blue: "\x1b[34m", magenta: "\x1b[35m", cyan: "\x1b[36m",
};

const c = {
  meta: (s: string) => `${ANSI.dim}${s}${ANSI.reset}`,
  err: (s: string) => `${ANSI.red}${s}${ANSI.reset}`,
  ok: (s: string) => `${ANSI.green}${s}${ANSI.reset}`,
  agent: (s: string) => `${ANSI.cyan}${s}${ANSI.reset}`,
  tool: (s: string) => `${ANSI.yellow}${s}${ANSI.reset}`,
  hint: (s: string) => `${ANSI.gray}${s}${ANSI.reset}`,
  cmd: (s: string) => `${ANSI.magenta}${s}${ANSI.reset}`,
  bold: (s: string) => `${ANSI.bold}${s}${ANSI.reset}`,
};

function logMeta(s: string) { console.log(c.meta(`[test] ${s}`)); }
function logErr(s: string) { console.error(c.err(`[test] ${s}`)); }

// ── Manifest types (mirror of alacorn-mcp.json shape) ─────────────────

interface ConfigRequirement {
  key: string;
  kind: "url" | "secret" | "string" | "number" | "boolean" | "enum";
  enumValues?: string[];
  required: boolean;
  default?: string | number | boolean;
  description?: string;
}

interface PartnerMcpEntry {
  id: string;
  label: string;
  description: string;
  spawn: { runtime?: "node"; entry: string };
  needs: ConfigRequirement[];
}

interface PartnerPackageManifest {
  schemaVersion: string;
  package: { name: string; version: string };
  mcps: PartnerMcpEntry[];
}

// ── Setup ──────────────────────────────────────────────────────────────

function loadManifest(): PartnerPackageManifest {
  const p = path.resolve(process.cwd(), "alacorn-mcp.json");
  if (!fs.existsSync(p)) {
    logErr(`no alacorn-mcp.json in ${process.cwd()}`);
    logErr("run this command from the root of your MCP package.");
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(p, "utf8")) as PartnerPackageManifest;
}

async function pickMcp(
  manifest: PartnerPackageManifest,
  rl: readline.Interface,
): Promise<PartnerMcpEntry> {
  if (manifest.mcps.length === 0) {
    logErr("alacorn-mcp.json declares zero MCPs.");
    process.exit(1);
  }
  if (manifest.mcps.length === 1) return manifest.mcps[0]!;

  console.log(c.bold("\nMultiple MCPs in this package — pick one:"));
  manifest.mcps.forEach((m, i) => {
    console.log(`  ${c.cmd(`[${i + 1}]`)} ${m.id.padEnd(24)} ${c.meta(m.label)}`);
  });
  while (true) {
    const ans = (await rl.question("\n> ")).trim();
    const n = parseInt(ans, 10);
    if (Number.isInteger(n) && n >= 1 && n <= manifest.mcps.length) {
      return manifest.mcps[n - 1]!;
    }
    console.log(c.err("invalid selection — enter a number"));
  }
}

function buildMcpEnv(mcp: PartnerMcpEntry): Record<string, string> {
  const env: Record<string, string> = {};
  if (process.env.PATH) env.PATH = process.env.PATH;
  for (const key of ["HOME", "USER", "LANG", "TZ"]) {
    if (process.env[key]) env[key] = process.env[key]!;
  }

  const missing: string[] = [];
  for (const need of mcp.needs) {
    const value = process.env[need.key];
    if (value !== undefined && value !== "") {
      env[need.key] = value;
      continue;
    }
    if (need.default !== undefined) {
      env[need.key] = String(need.default);
      continue;
    }
    if (need.required) missing.push(need.key);
  }

  if (missing.length > 0) {
    logErr(`missing required env: ${missing.join(", ")}`);
    logErr("export them or copy .env.example → .env and fill in values.");
    process.exit(1);
  }
  return env;
}

async function connectMcp(
  mcp: PartnerMcpEntry,
  env: Record<string, string>,
): Promise<{ client: Client; tools: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }> }> {
  const entryAbs = path.resolve(process.cwd(), mcp.spawn.entry);
  if (!fs.existsSync(entryAbs)) {
    logErr(`entry script not built: ${mcp.spawn.entry}`);
    logErr("run `npm run build` first.");
    process.exit(1);
  }

  const transport = new StdioClientTransport({
    command: "node",
    args: [entryAbs],
    cwd: process.cwd(),
    env,
    stderr: "inherit",
  });

  const client = new Client({ name: "alacorn-mcp-test", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);

  const { tools } = await client.listTools();
  return {
    client,
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: (t.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>,
    })),
  };
}

// ── REPL ───────────────────────────────────────────────────────────────

interface ReplState {
  client: Client;
  tools: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>;
  openai: OpenAI;
  model: string;
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
}

function showHelp() {
  console.log(
    `\n${c.bold("Commands:")}\n` +
      `  ${c.cmd("<free text>")}         talk to the agent\n` +
      `  ${c.cmd("/tools")}              list MCP tools + schemas\n` +
      `  ${c.cmd("/call <name> <json>")} call a tool directly (skip agent)\n` +
      `  ${c.cmd("/trace")}              dump full conversation history\n` +
      `  ${c.cmd("/reset")}              clear conversation, keep MCP connected\n` +
      `  ${c.cmd("/help")}               this list\n` +
      `  ${c.cmd("/q")} | ${c.cmd("/quit")}          exit\n`,
  );
}

function listTools(tools: ReplState["tools"]) {
  console.log("");
  for (const t of tools) {
    console.log(`  ${c.tool(t.name)}`);
    if (t.description) console.log(`    ${c.meta(t.description)}`);
    const schema = t.inputSchema as { properties?: Record<string, { type?: string; description?: string }>; required?: string[] };
    const props = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    for (const [name, spec] of Object.entries(props)) {
      const flag = required.has(name) ? c.err("*") : c.hint("·");
      const type = spec.type ?? "any";
      const desc = spec.description ? c.meta(` — ${spec.description}`) : "";
      console.log(`    ${flag} ${name}: ${c.hint(type)}${desc}`);
    }
  }
  console.log("");
}

async function directCall(input: string, client: Client) {
  const m = input.match(/^(\S+)\s+(.*)$/s);
  if (!m) {
    console.log(c.err("usage: /call <tool_name> <json-args>"));
    return;
  }
  const [, name, argsRaw] = m;
  let args: Record<string, unknown>;
  try { args = JSON.parse(argsRaw!); }
  catch (err) { console.log(c.err(`bad JSON: ${(err as Error).message}`)); return; }

  console.log(c.tool(`🔧 ${name}(${argsRaw})`));
  const t0 = Date.now();
  try {
    const result = await client.callTool({ name: name!, arguments: args });
    const ms = Date.now() - t0;
    console.log(`   ${c.meta(`↳ ${ms}ms`)} ${prettyToolResult(result)}\n`);
  } catch (err) {
    console.log(c.err(`   ↳ ERROR: ${(err as Error).message}\n`));
  }
}

function prettyToolResult(result: unknown): string {
  const r = result as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
  if (!r.content) return JSON.stringify(result);
  const text = r.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
  return r.isError ? c.err(text ?? "") : text ?? "";
}

async function runAgentTurn(state: ReplState, userText: string) {
  state.messages.push({ role: "user", content: userText });
  const MAX_ROUNDS = 12;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const t0 = Date.now();
    let resp: OpenAI.Chat.Completions.ChatCompletion;
    try {
      resp = await state.openai.chat.completions.create({
        model: state.model,
        messages: state.messages,
        tools: state.tools.map((t) => ({
          type: "function",
          function: { name: t.name, description: t.description, parameters: t.inputSchema },
        })),
      });
    } catch (err) {
      console.log(c.err(`openai error: ${(err as Error).message}`));
      return;
    }
    const ms = Date.now() - t0;
    const msg = resp.choices[0]?.message;
    if (!msg) { console.log(c.err("openai returned no message")); return; }
    state.messages.push(msg);

    if (!msg.tool_calls || msg.tool_calls.length === 0) {
      console.log(`\n${c.agent("🤖")} ${msg.content ?? ""}  ${c.meta(`(${ms}ms)`)}\n`);
      return;
    }

    if (msg.content) {
      console.log(`\n${c.agent("🤖")} ${c.meta(msg.content)}`);
    }

    for (const call of msg.tool_calls) {
      if (call.type !== "function") continue;
      const fnCall = call.function;
      console.log(`${c.tool("🔧")} ${c.bold(fnCall.name)}(${prettyArgs(fnCall.arguments)})`);
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(fnCall.arguments || "{}"); } catch { /* */ }

      const tcT0 = Date.now();
      try {
        const result = await state.client.callTool({ name: fnCall.name, arguments: args });
        const tcMs = Date.now() - tcT0;
        const text = prettyToolResult(result);
        console.log(`   ${c.meta(`↳ ${tcMs}ms`)} ${truncate(text, 600)}`);
        state.messages.push({ role: "tool", tool_call_id: call.id, content: text });
      } catch (err) {
        const tcMs = Date.now() - tcT0;
        const errText = (err as Error).message;
        console.log(`   ${c.meta(`↳ ${tcMs}ms`)} ${c.err(`ERROR: ${errText}`)}`);
        state.messages.push({ role: "tool", tool_call_id: call.id, content: `Error: ${errText}` });
      }
    }
  }
  console.log(c.err(`\n[test] hit max ${MAX_ROUNDS} tool-call rounds — bailing.`));
}

function prettyArgs(raw: string): string {
  try {
    const obj = JSON.parse(raw);
    return Object.entries(obj as Record<string, unknown>)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join(", ");
  } catch { return raw; }
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n) + c.meta(` …(+${s.length - n} chars, /trace to see all)`);
}

// ── Main ───────────────────────────────────────────────────────────────

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    logErr("OPENAI_API_KEY is not set.");
    logErr("Export it or put it in .env. The harness uses your own API budget.");
    process.exit(1);
  }

  const manifest = loadManifest();
  const rl = readline.createInterface({ input, output });
  let stdinClosed = false;
  rl.on("close", () => { stdinClosed = true; });
  const prompt = async (q: string): Promise<string | null> => {
    if (stdinClosed) return null;
    try { return await rl.question(q); } catch { return null; }
  };

  const mcp = await pickMcp(manifest, rl);
  const env = buildMcpEnv(mcp);

  logMeta(`spawning ${mcp.spawn.entry} (id=${mcp.id})`);
  const { client, tools } = await connectMcp(mcp, env);
  const model = process.env.ALACORN_TEST_MODEL ?? "gpt-4o-mini";
  logMeta(`connected · ${tools.length} tool(s) available · model=${model}`);
  logMeta(`stderr from your MCP will appear inline. type /help for commands.`);
  console.log("");

  const state: ReplState = {
    client, tools,
    openai: new OpenAI({ apiKey: process.env.OPENAI_API_KEY }),
    model,
    messages: [
      {
        role: "system",
        content:
          "You are a helpful assistant with access to the tools listed below. " +
          "Use them whenever they help answer the user's question. " +
          "Prefer calling a tool over guessing. " +
          "If a tool returns an error, explain what went wrong and try a different approach if possible.",
      },
    ],
  };

  while (true) {
    const line = await prompt("> ");
    if (line === null) break;
    const t = line.trim();
    if (!t) continue;
    if (t === "/q" || t === "/quit") break;
    if (t === "/help") { showHelp(); continue; }
    if (t === "/tools") { listTools(tools); continue; }
    if (t === "/trace") { console.log("\n" + JSON.stringify(state.messages, null, 2) + "\n"); continue; }
    if (t === "/reset") { state.messages = [state.messages[0]!]; logMeta("conversation cleared"); continue; }
    if (t.startsWith("/call ")) { await directCall(t.slice(6), client); continue; }
    if (t.startsWith("/")) { console.log(c.err(`unknown command: ${t.split(" ")[0]} — try /help`)); continue; }

    await runAgentTurn(state, t);
  }

  rl.close();
  await client.close();
  logMeta("bye");
  process.exit(0);
}

main().catch((err) => {
  logErr(`fatal: ${(err as Error).stack ?? String(err)}`);
  process.exit(1);
});
