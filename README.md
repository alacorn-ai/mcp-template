# alacorn-mcp-template

Starting point for an Alacorn MCP server package. Clone this, write
your tools, test with the bundled debug REPL, publish to GitHub
Packages, and have an Alacorn admin pin the version.

## Quick start

```bash
# 1. Create your own repo from this template
gh repo create my-mcp --template alacorn-ai/mcp-template --private --clone
cd my-mcp

# 2. Rename the package
#    package.json#name          → @alacorn-ai/my-mcp   (or your scope)
#    alacorn-mcp.json#package.name → same
#    alacorn-mcp.json#mcps[].id    → choose unique ids

# 3. Install deps + build
npm install
npm run build

# 4. Test end-to-end (you need an OpenAI API key)
cp .env.example .env
#  fill in OPENAI_API_KEY + any env your tools need
npm run test:agent
```

## What `npm run test:agent` does

Spawns one of the MCPs you declared in `alacorn-mcp.json` as a stdio
subprocess, then opens an interactive REPL where you can chat with an
agent that has access to your tools. Same loop Alacorn's sandbox runs
in production — your MCP gets exercised exactly the way an agent will
exercise it.

```
$ npm run test:agent
[test] spawning dist/server-hello.js (id=hello)
[test] connected · 2 tool(s) available · model=gpt-4o-mini
[test] stderr from your MCP will appear inline. type /help for commands.

> say hello to andrew in chinese

🤖
🔧 say_hello(name="andrew", lang="zh")
   ↳ 12ms {"greeting":"你好, andrew!","lang":"zh"}

🤖 Sure — the greeting is 你好, andrew!  (412ms)

> /q
```

### Commands

| Command | Effect |
|---|---|
| `<free text>` | Talk to the agent. It will call your tools as needed. |
| `/tools` | List every tool the MCP exposed, with schemas. |
| `/call <name> <json>` | Call a tool directly, bypass the agent. Useful for schema debugging. |
| `/trace` | Dump the full conversation + tool-call history as JSON. |
| `/reset` | Clear conversation, keep MCP connected. |
| `/help` | This list. |
| `/q` | Exit. |

### Tips

- **Iterating on a tool description?** Edit it, `npm run build` in
  another terminal, then `/reset` in the REPL — your re-built tool's
  new description goes to the agent on the next message.
- **Schema bugs?** Use `/call <tool> <json>` to send args directly. If
  that works but the agent never picks the tool, your `description`
  isn't selling it well enough.
- **Tool throwing?** Errors print red in the REPL. Your MCP's stderr
  (anything you `console.error`) is forwarded too — you see your own
  logs interleaved.

## Repo layout

```
.
├── alacorn-mcp.json        Manifest consumed by Alacorn — id / spawn / needs declarations.
│                            Bump `package.version` whenever you bump package.json#version.
├── package.json            npm package — name = @alacorn-ai/<your-mcp>
├── src/
│   ├── server-hello.ts        stdio MCP server entry — register handlers here
│   └── tools/
│       ├── say-hello.ts          one file per tool, pure functions
│       └── list-greetings.ts
├── scripts/
│   └── debug.ts            The end-to-end debug REPL (don't edit unless you know why)
├── .env.example            Env-var schema your tools + the debug CLI consume
├── .npmrc                  Tells npm @alacorn-ai/* lives on GitHub Packages
└── .github/workflows/
    └── publish.yml         Auto-publish on `v<version>` git tag push
```

## Writing a new tool

1. **Add the handler.** New file under `src/tools/`. Pure function,
   takes typed args, returns JSON-serializable result. Validate input
   with `zod` (see `say-hello.ts`).
2. **Register it in your server entry.** Add to `ListTools` response
   (name + description + JSON Schema for input) and to the
   `CallTool` dispatch switch.
3. **Iterate.** `npm run build && npm run test:agent` in two terminals,
   `/reset` in the REPL after each build.

The **description** is the model's only signal about when to use your
tool — write it like marketing copy. Mention the inputs, the outputs,
the situations it's the right answer for. Compare:

```
❌ "Get customer info."
✅ "Look up a customer by name or code. Returns full address, credit
   limit, and audit status. Use this whenever you need to verify a
   customer exists before drafting an order."
```

## Adding a config

If your tool needs an env var (API token, endpoint URL, …):

1. Add an entry to `alacorn-mcp.json#mcps[].needs[]` with `key`,
   `kind` (`url` / `secret` / `string` / `number` / `boolean` /
   `enum`), `label`, and `required`. The Alacorn dashboard renders a
   form field from this.
2. Read from `process.env[key]` in your tool code.
3. Add the same key to `.env.example` for local debug.

UPPER_SNAKE_CASE keys, please. Avoid prefixes Alacorn reserves (anything
starting `ALACORN_INTERNAL_`).

## Publishing

```bash
# Bump both versions to the same value
npm version 0.2.0   # updates package.json
node -e "let m=require('./alacorn-mcp.json'); m.package.version='0.2.0'; require('fs').writeFileSync('alacorn-mcp.json', JSON.stringify(m, null, 2)+'\n')"

git add -A && git commit -m "release: 0.2.0"
git tag v0.2.0
git push --follow-tags
```

GitHub Actions handles `npm publish` to GitHub Packages. Once
published, notify your Alacorn admin contact and they'll pin the new
version in Alacorn's internal `mcp-registry`.

## Naming + scopes

The starter ships as `@alacorn-ai/mcp-example`. Rename to your scope
when you fork:

- npm scope: stays `@alacorn-ai` if you publish to the alacorn-ai
  GitHub org (most partners), otherwise change to your own scope and
  flip `.npmrc` + `publishConfig` accordingly.
- Package name: pick something stable (`@alacorn-ai/wsd-erp`,
  `@alacorn-ai/acme-crm`) — Alacorn pins by full package name.
- MCP `id` fields: unique across all partners. `<vendor>-<scope>` is
  a safe pattern (`acme-inventory`, `wsd-procurement`).

## What partners don't have access to

This template gives you everything you need to ship a working MCP
package. You do **not** need to clone the Alacorn server / control
plane repos. The contract Alacorn relies on is entirely captured by:

1. The stdio MCP protocol (which is open + documented at
   modelcontextprotocol.io).
2. The `alacorn-mcp.json` schema (declared here in this template).

If the agent in `npm run test:agent` happily uses your tools, the agent
inside Alacorn will too.
