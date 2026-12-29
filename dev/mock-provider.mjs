// A small OpenID Connect provider that can be told to misbehave. For tests only: it signs in
// whoever `user` says without asking anything.
//
//   node dev/mock-provider.mjs <port> <client-id> <client-secret>
//   curl -d '{"mode":"wrong_nonce"}' http://127.0.0.1:<port>/control
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export const MODES = [
  "ok",
  "wrong_issuer", // the ID token names another issuer
  "wrong_audience",
  "wrong_nonce",
  "alg_none",
  "alg_hmac", // signed with the client secret
  "bad_signature", // signed with a key the provider does not publish, under the published key ID
  "expired",
  "no_auth_time",
  "old_auth_time",
  "slow", // the token endpoint answers after the client has given up
  "server_error", // the token endpoint answers 503
  "metadata_issuer", // discovery names another issuer
  "new_keys", // a new signing key from now on
  "userinfo_groups", // groups only in the userinfo response
  "userinfo_other_subject",
];

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

async function signingKey() {
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const kid = randomBytes(8).toString("hex");
  return { privateKey, kid, jwk: { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" } };
}

export async function startMockProvider({ port = 0, clientId, clientSecret, slowMs = 15_000 }) {
  let key = await signingKey();
  const codes = new Map();
  const tokens = new Map();
  const mock = {
    mode: "ok",
    user: { sub: "user-alice", name: "Alice Example", groups: ["paseo-users"] },
    /** Requests seen by the token endpoint. */
    exchanges: 0,
    issuer: "",
  };

  const json = (response, status, value) => {
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(value));
  };
  const read = async (request) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    return body;
  };

  /** HTTP Basic with form-encoded parts, as RFC 6749 asks. */
  function sameClient(header) {
    if (!header?.startsWith("Basic ")) return false;
    const [id, ...secret] = Buffer.from(header.slice(6), "base64").toString().split(":");
    const decode = (value) => decodeURIComponent(value.replace(/\+/g, " "));
    return decode(id) === clientId && decode(secret.join(":")) === clientSecret;
  }

  function setMode(mode) {
    if (!MODES.includes(mode)) throw new Error(`Unknown mode ${mode}`);
    mock.mode = mode;
    if (mode === "new_keys") return signingKey().then((next) => void (key = next));
    return Promise.resolve();
  }

  async function idToken(nonce) {
    const now = Math.floor(Date.now() / 1000);
    const groups = mock.mode.startsWith("userinfo") ? {} : { groups: mock.user.groups };
    const claims = {
      iss: mock.mode === "wrong_issuer" ? `${mock.issuer}other/` : mock.issuer,
      aud: mock.mode === "wrong_audience" ? "somebody-else" : clientId,
      sub: mock.user.sub,
      name: mock.user.name,
      nonce: mock.mode === "wrong_nonce" ? "not-the-nonce" : nonce,
      iat: mock.mode === "expired" ? now - 7200 : now,
      exp: mock.mode === "expired" ? now - 3600 : now + 300,
      ...(mock.mode === "no_auth_time" ? {} : { auth_time: mock.mode === "old_auth_time" ? now - 3600 : now }),
      ...groups,
    };
    if (mock.mode === "alg_none") return `${b64({ alg: "none" })}.${b64(claims)}.`;
    if (mock.mode === "alg_hmac") {
      return new SignJWT(claims)
        .setProtectedHeader({ alg: "HS256" })
        .sign(createHash("sha256").update(clientSecret).digest());
    }
    const signer = mock.mode === "bad_signature" ? (await signingKey()).privateKey : key.privateKey;
    return new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: key.kid }).sign(signer);
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, mock.issuer);
    if (url.pathname === "/control" && request.method === "POST") {
      const change = JSON.parse(await read(request));
      if (change.user) mock.user = change.user;
      await setMode(change.mode ?? "ok");
      return json(response, 200, { mode: mock.mode });
    }
    if (url.pathname === "/.well-known/openid-configuration") {
      return json(response, 200, {
        issuer: mock.mode === "metadata_issuer" ? `${mock.issuer}other/` : mock.issuer,
        authorization_endpoint: `${mock.issuer}authorize`,
        token_endpoint: `${mock.issuer}token`,
        userinfo_endpoint: `${mock.issuer}userinfo`,
        jwks_uri: `${mock.issuer}jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        authorization_response_iss_parameter_supported: true,
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      });
    }
    if (url.pathname === "/jwks") return json(response, 200, { keys: [key.jwk] });
    if (url.pathname === "/authorize") {
      const code = randomBytes(16).toString("hex");
      codes.set(code, {
        nonce: url.searchParams.get("nonce"),
        challenge: url.searchParams.get("code_challenge"),
        redirectUri: url.searchParams.get("redirect_uri"),
      });
      const back = new URL(url.searchParams.get("redirect_uri"));
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state"));
      back.searchParams.set("iss", mock.issuer);
      response.writeHead(302, { location: back.href });
      return response.end();
    }
    if (url.pathname === "/token" && request.method === "POST") {
      mock.exchanges++;
      const body = new URLSearchParams(await read(request));
      if (!sameClient(request.headers.authorization)) {
        return json(response, 401, { error: "invalid_client" });
      }
      if (mock.mode === "server_error") return json(response, 503, { error: "temporarily_unavailable" });
      if (mock.mode === "slow") await new Promise((resolve) => setTimeout(resolve, slowMs).unref());
      const grant = codes.get(body.get("code"));
      codes.delete(body.get("code"));
      const verifier = createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
      if (!grant || grant.challenge !== verifier || grant.redirectUri !== body.get("redirect_uri")) {
        return json(response, 400, { error: "invalid_grant" });
      }
      const accessToken = randomBytes(16).toString("hex");
      tokens.set(accessToken, mock.user);
      return json(response, 200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 300,
        id_token: await idToken(grant.nonce),
      });
    }
    if (url.pathname === "/userinfo") {
      const user = tokens.get((request.headers.authorization ?? "").replace(/^Bearer /i, ""));
      if (!user) return json(response, 401, { error: "invalid_token" });
      return json(response, 200, {
        sub: mock.mode === "userinfo_other_subject" ? "somebody-else" : user.sub,
        groups: user.groups,
      });
    }
    json(response, 404, { error: "not_found" });
  });

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  mock.issuer = `http://127.0.0.1:${server.address().port}/`;
  mock.setMode = setMode;
  mock.close = () =>
    new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  return mock;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [port, clientId, clientSecret] = process.argv.slice(2);
  const mock = await startMockProvider({ port: Number(port), clientId, clientSecret });
  console.log(`Mock provider on ${mock.issuer}`);
}
