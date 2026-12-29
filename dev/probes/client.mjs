// A bare Paseo client: one hello, optionally signed with a device key, over WebSocket. It shows
// exactly what the daemon answers, without any app logic in between.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const cliRoot = resolve(dirname(realpathSync(execFileSync("which", ["paseo"], { encoding: "utf8" }).trim())), "..");
const { buildDeviceAuthTranscript } = await import(
  `${cliRoot}/node_modules/@getpaseo/protocol/dist/device-auth-transcript.js`
);

export const stateDir = process.env.STATE_DIR ?? `${process.env.HOME}/.cache/paseo-oidc-login/fixture`;
const here = dirname(fileURLToPath(import.meta.url));
export const paseo = (...args) =>
  execFileSync(`${here}/../paseo`, args, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
export const pluginLog = () =>
  readFileSync(`${stateDir}/paseo/home/oidc-fixture.log`, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

export function newDevice() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    clientId: `probe-${randomUUID()}`,
    publicKeyB64: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
    privateKey,
  };
}

/** `device` signs the challenge; `keyless` sends no device key at all. */
export function hello({ device = newDevice(), keyless = false, password, invite, keep = false, url = "ws://127.0.0.1:46741/ws", timeout = 8000 } = {}) {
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
          ...(keyless ? {} : { device: { alg: "ed25519", publicKeyB64: device.publicKeyB64, label: "Probe" } }),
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
        finish({ outcome: "rejected", reason: frame.reason, accepts: frame.accepts, message: frame.message, action: frame.action?.type, url: frame.action?.url });
      } else if (frame.message?.payload?.status === "server_info") {
        const info = frame.message.payload;
        finish({ outcome: "admitted", account: info.currentAccount?.id, permissions: info.currentAccount?.permissions?.length ?? info.permissions?.length });
      }
    };
    socket.onclose = (event) => finish({ outcome: "closed", code: event.code, reason: event.reason });
  });
}

/** A single-use invite for a new collaborator, created by the owner over the local socket. */
export function manualInvite(name) {
  const out = JSON.parse(paseo("access", "invite", "--account", name, "--json"));
  const token = JSON.stringify(out).match(/paseo_inv_[A-Za-z0-9_-]+/)?.[0];
  if (!token) throw new Error("no invite token in CLI output");
  return token;
}
