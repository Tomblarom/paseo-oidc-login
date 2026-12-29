// Minimal ACP agent for one question: does an agent reach Paseo's own MCP server on a protected
// host? It records only HTTP status codes, never the token it was given.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);

async function call(server, headers) {
  const response = await fetch(server.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "0" } },
    }),
  });
  await response.body?.cancel();
  return response.status;
}

let servers = [];
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") reply(id, { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } }, authMethods: [] });
  else if (method === "session/new") {
    servers = params.mcpServers ?? [];
    reply(id, { sessionId: "probe-session" });
  } else if (method === "session/prompt") {
    for (const server of servers.filter((entry) => entry.url)) {
      const headers = Object.fromEntries((server.headers ?? []).map((h) => [h.name, h.value]));
      appendFileSync(
        `${process.env.HOME}/acp-probe.jsonl`,
        `${JSON.stringify({ server: server.name, hasToken: Boolean(headers.Authorization), withToken: await call(server, headers), withoutToken: await call(server, {}) })}\n`,
      );
    }
    reply(id, { stopReason: "end_turn" });
  } else if (id !== undefined) reply(id, {});
}
