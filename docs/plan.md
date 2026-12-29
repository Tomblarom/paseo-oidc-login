# Plan

Baseline: Paseo 0.23.0. Status of each claim: **read** = found in the 0.23.0 source or docs, **open** = has to be proven in phase 0.

## What Paseo offers (read)

- `server.registerAccessAuthenticator({ id, authenticate(connection, ctx) })` for WebSocket and HTTP. Results: `abstain`, `authenticated` (existing or external account, optional permissions, scope, `expiresAt`), `challenge` and `rejected` (optional `open_url` action, which the stock app shows as a button).
- `access.admit.before` runs on every connection, reconnect and HTTP request, after authentication. It can only narrow: deny with an `open_url` action, or set an earlier `expiresAt`. The connection is closed when that time passes.
- `access.admit.after` and `access.session.close.after` for the audit trail.
- `paseo.access`: upsert an external account by provider and subject, evict sessions.
- Invitations enroll a device key (Ed25519) for an account. The app keeps the key, the host stores only the public part.
- The owner's local socket bypasses all plugin checks.

## Design (decided on 2026-12-29)

The coordinator decided this on the maintainer's instruction to proceed without waiting for approvals, after checking [feasibility.md](feasibility.md) against the installed 0.23.0 code. The sequence is described there under "Recommended flow".

1. **No authenticator.** The person signs in on the plugin's page, gets a single-use invitation and pastes or scans it in the app. `access.admit.before` enforces the expiry and offers **Sign in** from then on. The button on the very first contact is given up.
2. **The expiry fails open** when the plugin is off or broken, so the owner is never locked out. The plugin does not mark itself as required. README and settings say so, explain how to remove enrolled devices, and describe the `required` flag with its risk for people who prefer the opposite.
3. **Whoever may open a terminal or run agents is trusted like the owner.** The plugin grants owner permissions only through a group explicitly mapped to them. Without such a mapping nobody becomes an owner through the plugin.
4. **Relay-only hosts are not supported** in v0.1.
5. The password keeps working and stays outside the expiry. The plugin does not switch it off in v0.1.

## Phase 0: prove before building (answered in [feasibility.md](feasibility.md))

- [x] Can a plugin create an invitation through `paseo.access`, and with which permission? What exactly does the invitation link look like, and does it open the web, desktop and mobile app?
- [x] Does redeeming it while a host is already saved, but refused, repair that host instead of adding a second one?
- [x] What does `access.admit.before` know about the device (`credentialId`)? Is it stable across reconnects?
- [x] What happens with a host password set, and with access control `open` or `protected`? Who becomes what?
- [x] Is the plugin called for the bundled web UI's static files? They must load before sign-in.
- [x] How does a plugin serve its callback page? No HTTP route in the plugin API was found, so expect an own listener on loopback behind the reader's reverse proxy.
- [x] What happens to CLI, agents' own MCP access, schedules and push notifications on a protected host?

## Expected upstream changes

Checked on 2026-12-29: `main` at `affce397b` and all open pull requests. Nothing on `main` after 0.23.0 touches the access module, the plugin access API, invitation links or refusal handling.

| Change | State | Prepare by |
| --- | --- | --- |
| Device sign-ins with an expiry. `device_credentials.expires_at` is enforced since 0.23.0 ([#15306](https://github.com/getpaseo/paseo/pull/15306)), nothing writes it yet | announced as "a later patch" | the adapter's `Gate.admit` answers with the end of the sign-in (`server/adapter.ts`). Today it becomes `expiresAt` of `access.admit.before`, later the native field |
| New hosts start invite-only on the relay (`access-v2` step 3 of 8, [#14224](https://github.com/getpaseo/paseo/pull/14224)) | deferred | never rely on `open` as the starting mode |
| Session scopes per project or workspace ([#14231](https://github.com/getpaseo/paseo/pull/14231)) | in 0.23.0 | the group mapping accepts an optional scope from the start, not shown in settings in v0.1 |
| Client plugins ask for confirmed device pairing ([#14365](https://github.com/getpaseo/paseo/pull/14365)) and invitations for saved connections ([#14364](https://github.com/getpaseo/paseo/pull/14364)) | open | keep the hand-over of the invitation behind the adapter |
| Scoped daemon credentials, changes `auth.ts` and session admission ([#10319](https://github.com/getpaseo/paseo/pull/10319)) | open | re-run `dev/demo --probes` against the release that contains it |
| Authenticators see the proven device key, or a hook can add an action to a refusal | not proposed yet | would allow a **Sign in** button on first contact |
| Hooks or events name the invitation a device redeemed | not proposed yet | replaces the matching in `server/signins.ts` (`redeemer`) and allows several open links per person |
| A hook or event tells a plugin that its own hooks are being asked | not proposed yet | replaces the probe invitation in `server/adapter.ts` (`whenLive`), which closes what was let in while the plugin was not running |
| Plugins can see whether a host password is set | not proposed yet | links could also be issued on an `open` host that has one |

Check these and the open pull requests again before every release.

## Security requirements

- Authorization code flow with PKCE, exact redirect URI, `state` and `nonce` bound to the browser that started, single use, short expiry. ID token checked for signature, issuer, audience, expiry and nonce. `alg: none` and symmetric algorithms refused.
- Accounts are matched by issuer and subject, never by e-mail address or name.
- No group configured means nobody gets in through the plugin. Removing a person from the group takes effect at the next sign-in at the latest, and the document says so.
- A sign-in started by somebody else must not enroll their device. The page names the device and asks for confirmation.
- The plugin issues no links while the host lets everybody in as the owner (access `open` without a password), and says why.
- Permissions only ever come from the group mapping. The plugin never raises an account beyond it. A terminal or an agent on the host is outside this boundary, and the README says so.
- Rate limits on the listener, no open redirect, no secrets in URLs that end up in proxy logs where avoidable. Say where it is not avoidable.

## Acceptance

1. Isolated 0.23.x daemon and a disposable provider: sign in on the web UI, reconnect, reload, expiry, second sign-in, group removed, provider unreachable, plugin disabled, wrong issuer, audience, nonce and state, replayed callback, stolen link.
2. A real app outside the browser completes the flow, or the limit is documented with the reason.
3. The owner gets in through the password and the local socket in every one of these states.
4. Running agents continue through expiry, sign-out and plugin reload.
5. A fresh operator sets it up using only the README, for Authentik and one more provider.
6. Independent security review by a fresh reviewer, findings fixed or accepted by the maintainer.
