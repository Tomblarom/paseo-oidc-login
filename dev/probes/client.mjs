// A bare Paseo client for the probes: one hello, signed with a device key, over WebSocket. It shows
// exactly what the daemon answers, without any app logic in between.
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { buildDeviceAuthTranscript } from "@getpaseo/client";
import { env, paseo } from "../client.mjs";

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export const daemonUrl = () => `wss://localhost:${env("PROXY_PORT")}/ws`;

export function newDevice() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    clientId: `probe-${randomUUID()}`,
    publicKeyB64: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
    privateKey,
  };
}

/** `keyless` sends no device key at all; `keep` leaves an admitted connection open. */
export function hello({ device = newDevice(), keyless = false, password, invite, keep = false, url = daemonUrl(), timeout = 45000 } = {}) {
  return new Promise((done) => {
    const socket = new WebSocket(url);
    const finish = (result) => {
      clearTimeout(timer);
      if (!keep || result.outcome !== "admitted") socket.close();
      done({ ...result, socket });
    };
    const timer = setTimeout(() => finish({ outcome: "timeout" }), timeout);
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          type: "hello",
          clientId: device.clientId,
          clientType: "cli",
          protocolVersion: 1,
          capabilities: { hello_rejection: true, evolvable_hello_rejection: true, device_auth: true, keeps_host_password: true },
          ...(password === undefined ? {} : { auth: { kind: "password", password } }),
          ...(keyless ? {} : { device: { alg: "ed25519", publicKeyB64: device.publicKeyB64, label: device.label ?? "Probe" } }),
          ...(invite ? { invite } : {}),
        }),
      );
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      const frame = JSON.parse(event.data);
      if (frame.type === "hello.challenge") {
        const transcript = buildDeviceAuthTranscript({
          serverId: frame.serverId,
          daemonPublicKeyB64: frame.daemonPublicKeyB64,
          nonce: frame.nonce,
        });
        socket.send(
          JSON.stringify({
            type: "hello.proof",
            alg: "ed25519",
            signatureB64: sign(null, Buffer.from(transcript), device.privateKey).toString("base64"),
          }),
        );
      } else if (frame.type === "hello.rejected") {
        finish({ outcome: "rejected", reason: frame.reason, message: frame.message, url: frame.action?.url });
      } else if (frame.message?.payload?.status === "server_info") {
        const info = frame.message.payload;
        finish({ outcome: "admitted", account: info.currentAccount?.id });
      }
    };
    socket.onclose = (event) => finish({ outcome: "closed", code: event.code, reason: event.reason });
  });
}

/** Whether the host closes a connection that was kept open. */
export const closedWithin = (socket, ms) =>
  socket.readyState >= 2
    ? Promise.resolve(true)
    : new Promise((done) => {
        const timer = setTimeout(() => done(false), ms);
        socket.addEventListener("close", () => {
          clearTimeout(timer);
          done(true);
        });
      });

/** One word for what happened. */
export const short = (result) =>
  result.outcome === "admitted"
    ? result.account === "owner" ? "owner in" : "in"
    : result.outcome === "rejected"
      ? `refused: ${result.reason}`
      : result.outcome;

export const inviteOf = (link) => new URL(link).searchParams.get("invite");

/** An invitation the owner makes by hand over the local socket. */
export function manualInvite(...args) {
  const out = paseo("access", "invite", ...args, "--json");
  const token = out.match(/paseo_inv_[A-Za-z0-9_-]+/)?.[0];
  if (!token) throw new Error("no invite token in CLI output");
  return token;
}

/** Collects what was seen next to what has to be seen; `report` fails the run on any difference. */
export function expectations() {
  const results = [];
  return {
    expect(what, seen, wanted) {
      const ok = wanted instanceof RegExp ? wanted.test(String(seen)) : seen === wanted;
      results.push(ok);
      console.log(`${ok ? "ok  " : "FAIL"} ${what}: ${seen}${ok ? "" : ` (wanted ${wanted})`}`);
    },
    note(what, seen) {
      console.log(`note ${what}: ${seen}`);
    },
    report() {
      const failed = results.filter((ok) => !ok).length;
      console.log(`${results.length - failed} of ${results.length} expectations met.`);
      process.exit(failed ? 1 : 0);
    },
  };
}
