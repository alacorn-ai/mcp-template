/**
 * Example MCP server — stdio JSON-RPC bridge to Alacorn's sandbox.
 *
 * Replace the body of this file with your own tools. The minimum
 * contract:
 *   - One Server instance, registered tools via setRequestHandler.
 *   - listen on StdioServerTransport.
 *   - stdout = MCP protocol frames only.
 *   - stderr = your logs (Alacorn sandbox parent will capture).
 */

import "dotenv/config";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { sayHello } from "./tools/say-hello.js";
import { listGreetings } from "./tools/list-greetings.js";

const server = new Server(
  { name: "hello", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

// Advertise the tools this MCP exposes. The inputSchema is JSON Schema;
// Alacorn's agent passes it straight to OpenAI's tool-use API, so be
// strict (`required`, `additionalProperties: false`) for the model to
// emit reliable arguments.
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "say_hello",
      description: "Greet someone by name. Returns a friendly greeting string.",
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Who to greet. Can be a person's name or any noun.",
          },
          lang: {
            type: "string",
            enum: ["en", "zh", "es", "fr"],
            description:
              "Language for the greeting. Omit to use EXAMPLE_GREETING_LANG default.",
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
    },
    {
      name: "list_greetings",
      description: "List all supported greeting languages with example phrases.",
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      },
    },
  ],
}));

// Dispatch on tool name. Keep handlers thin — delegate to a function
// per tool under src/tools/. Throwing here propagates back to the
// caller as an MCP error response (and stderr-logged).
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  switch (name) {
    case "say_hello":
      return { content: [{ type: "text", text: JSON.stringify(sayHello(args ?? {})) }] };
    case "list_greetings":
      return { content: [{ type: "text", text: JSON.stringify(listGreetings()) }] };
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);

// IMPORTANT: nothing should write to stdout from here on — only the
// MCP transport. All your logs / debugging go to stderr.
console.error("[hello] server ready, listening on stdio");
