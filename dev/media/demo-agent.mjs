// A scripted agent for the pictures and the demo. It uses no model: it reports a test run, one
// part every few seconds, so there is work that visibly goes on while a sign-in ends.
import { existsSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const { AgentSideConnection, ndJsonStream, PROTOCOL_VERSION } = await import(
  pathToFileURL(process.argv[2])
);
/** While this file is missing, the run waits after its first parts. */
const gate = process.argv[3];

const BEFORE = [
  "I'll run the storefront's test suite and report each part as it finishes.\n\n",
  "- ✅ **cart**: 38 tests passed\n",
  "- ✅ **checkout**: 52 tests passed\n",
];
const AFTER = [
  "- ✅ **invoices**: 27 tests passed\n",
  "- ✅ **search**: 41 tests passed\n\n",
  "All 158 tests passed.",
];

class Demo {
  constructor(connection) {
    this.connection = connection;
    this.stopped = false;
  }
  async initialize() {
    return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} };
  }
  async authenticate() {
    return {};
  }
  // Paseo sets the one model the agent is listed with.
  async unstable_setSessionModel() {
    return {};
  }
  async newSession() {
    return { sessionId: `demo-${process.pid}` };
  }
  async cancel() {
    this.stopped = true;
  }
  async prompt({ sessionId }) {
    this.stopped = false;
    const say = (text) =>
      this.connection.sessionUpdate({
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      });
    for (const part of BEFORE) {
      await say(part);
      await sleep(700);
    }
    while (gate && !existsSync(gate) && !this.stopped) await sleep(500);
    for (const part of AFTER) {
      if (this.stopped) return { stopReason: "cancelled" };
      await sleep(700);
      await say(part);
    }
    return { stopReason: "end_turn" };
  }
}

new AgentSideConnection(
  (connection) => new Demo(connection),
  ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)),
);
