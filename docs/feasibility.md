# Feasibility: phase 0

Baseline: Paseo 0.23.0 (the release build), web app in Chromium 156, Authentik 2026.11.1, one isolated daemon on loopback. Measured on 2026-12-29.

**Proven** means observed on the running system by a script under `dev/`. **Read** means only read in the source at tag `v0.23.0`.

The scripts and the prototype named here are those of this phase, as in commit `d9a299a`. The product and its own probes have replaced them.

```bash
clear
dev/demo            # the recommended flow in a real browser, then removes what it started
dev/demo --probes   # the same, followed by every experiment below
```

The first run takes several minutes, mostly for Authentik's database migrations. The scripts need Linux, Docker, Paseo 0.23.x, Node, Chromium, `jq`, `openssl`, `ss`, `script` and unprivileged user namespaces.

## Result

The sign-in can be built on Paseo's access interface as it is, **but not in the order the plan describes**. A plugin authenticator cannot see the device key, and whatever it refuses is refused before Paseo looks at that key. So an authenticator that challenges also locks out every device that was invited by hand, and every device the plugin itself enrolled.

The recommended flow needs no authenticator: the person starts on the sign-in page, pastes a one-time invitation into the app once, and `access.admit.before` enforces the expiry with a **Sign in** button.

![The recommended flow in the stock web app](feasibility/flow.jpg)

The log of that run is in [feasibility/steps.log](feasibility/steps.log), the plugin's view of it in [feasibility/plugin.log](feasibility/plugin.log). The invitation is painted over in the screenshot. All accounts are sample data.

## Answers

| Question | Answer | How it was proven | Consequence for the design |
| --- | --- | --- | --- |
| Can a plugin create an invitation, and with which permission? | Yes: `access.accounts.upsertExternal`, then `access.invitations.create` for that account. Nothing to declare: a plugin's own session is a service account with all owner permissions (read). | Proven, `dev/browser/e2e.mjs` | The plugin can also create owner invitations. It must only ever invite the account it just upserted. |
| What does the link look like? | Direct: `tcp://host:port?invite=paseo_inv_…`, plus `ssl=true` with TLS (read). The plugin composes it itself. Relay: `https://app.paseo.sh/#offer=…` (read). | Direct: proven. Relay: read only | The public `host:port` is a setting. No plugin API returns the relay pairing offer, so **relay-only hosts are not covered** by v0.1 (read). |
| Does it open the web, desktop and mobile app? | Web: paste into **Paste invite link**. A `tcp://` link is not clickable in a browser. Desktop: only `paseo:` is registered and pairing links are not routed from it, so paste. Mobile: paste, or scan it as a QR code; `paseo:` deep links import relay offers only. | Web proven. Desktop and mobile **read only** | The page offers the link to copy and as a QR code. A real phone test stays on the roadmap. |
| Does redeeming repair a saved, refused host? | Yes. Same server ID, still one saved host. | Proven, `dev/browser/ui-probes.mjs` (owner removed the device, then **Paste invite link**) | No second host appears. But a refusal that carries `open_url` offers only **Sign in**, **Retry** and **Remove host**. |
| What does `access.admit.before` know about the device? | `credentialId`, `authMethod`, `transport`, `resumed`, the account with its metadata. No client ID and no key. `credentialId` is set only for device keys, is the same on every reconnect and new for every redeemed invitation. Not called for the local socket or the plugin's own session. | Proven, plugin log | Expiry can be kept per device. The plugin has to tie a new `credentialId` to the sign-in that created its invitation. |
| Host password, access `open` or `protected`: who becomes what? | See [the matrix](#who-becomes-what). `open` without a password makes everybody the owner. | Proven, `dev/probes/matrix.mjs` | The plugin must refuse to issue links, and say why, unless access is `protected` or a password is set. |
| Is the plugin called for the web UI's static files? | No. `/`, scripts and icons load without any call, even with an authenticator that refuses everything. `/api/status` does call it. | Proven | Nothing to do. |
| How does a plugin serve its callback page? | With its own `node:http` listener on loopback in the plugin process. The plugin API has no HTTP route (read). | Proven | Public sign-in URL and listen port are settings; the operator's reverse proxy terminates TLS. |
| CLI on a protected host? | Local socket works without sign-in. Over TCP it is refused (`Authentication required`); with an invitation link it signs in and keeps its key. | Proven, `dev/probes/host.mjs` | The same link works for the CLI. An expired CLI gets the refusal text, not a button (read). |
| Agents' own MCP access? | Works: 200 with the agent's token, 401 without. | Proven with a minimal ACP agent | Nothing to do. |
| Schedules? | A run succeeds, and no admission hook is called for it. | Proven for a schedule the owner created, `dev/probes/host.mjs` | Schedules of a person whose sign-in expired keep running. |
| Push notifications? | Each recipient's saved sign-in is judged again, `access.admit.before` included, so an expired device gets none. | **Read only** (`push-authorizer.ts`); no push was sent | The hook must be cheap and free of side effects that pile up: it runs without a connection. |

### Who becomes what

Network connections, no plugin authenticator:

| Client brings | No password, `open` | No password, `protected` | Password, `open` or `protected` |
| --- | --- | --- | --- |
| nothing, or an unknown device key | **owner** | `auth_required` | `password_required` |
| a key enrolled by invitation | its account | its account | its account |
| the right password | **owner** | `auth_required` | **owner** |
| a wrong password | **owner** | `auth_required` | `incorrect_password` |
| `GET /api/status` without credentials | 200 | 401 | 401 |
| the local socket | owner | owner | owner |

With an authenticator that returns `abstain`, nothing changes. With one that returns `challenge` or `rejected`, **every** client is refused except the right password (when one is set) and the local socket, including keys enrolled by invitation.

## Why the planned flow and the fallback do not work

The order in `resolveHello` is: authenticators, invitation, device key, password. The first answer other than `abstain` is final, and the authenticator receives `clientId`, headers and address but not the device key.

- **Planned step 1 and step 5 exclude each other.** To show a button on first contact the authenticator has to refuse, and then the enrolled device is refused too.
- **Routing by `clientId`** (abstain for known ones) would be safe in itself, since abstaining grants nothing. But the plugin never sees the ID of a redeeming device, because authenticators are skipped for invitations. Devices invited by the owner would be locked out. Too fragile.
- **The fallback (a code shown by the app)** needs the same refusal to get anything onto the screen.

The only thing lost is the button on the very first contact. There the app says **Invite required** and offers **Paste invite link**. An upstream change would bring the button back: hand authenticators the proven device key, or let a hook add an action to a refusal the host has already decided on. Nothing of that is open upstream.

## Recommended flow

### First sign-in of a device

1. The person opens the sign-in page, `GET /` (address given by the owner).
2. `GET /login`: the plugin creates `state`, `nonce` and a PKCE verifier, binds them to the browser with an `HttpOnly`, `SameSite=Lax` cookie and redirects to the provider with `max_age`.
3. Provider: password, passkey, second factor, whatever it enforces.
4. `GET /callback`: check cookie and `state`; exchange the code with the verifier; check ID token signature, issuer, audience, expiry, nonce and **`auth_time`**; check the group.
5. `paseo.access.accounts.upsertExternal({ provider: "oidc:<issuer>", subject: <sub>, label, permissions, metadata })`.
6. The page asks for confirmation. `POST /confirm` with a single-use token.
7. `paseo.access.invitations.create({ targetKind: "existing_account", targetAccountId, expiresInMs: 300000 })`. The plugin remembers "this account signed in at T" and shows the link.
8. The person pastes it: **Paste invite link** on the welcome screen, or **Add host**. The app generates a key for this host and redeems.
9. `access.admit.before` sees a new `credentialId` of a managed account, ties it to T and returns `allow` with `expiresAt = T + lifetime`.

### Every later connection

The app signs with its key. The hook looks up the `credentialId`: still valid, `allow` with `expiresAt`. Paseo closes the connection at that time (close code 4401) and leaves agents running.

### After the expiry

1. The hook returns `deny` with `action: { type: "open_url", url: "<sign-in>/login?renew=<ticket>", label: "Sign in" }`. The ticket is random, short-lived and bound to this `credentialId`.
2. The app shows **Sign in** (opens the browser) and **Retry**.
3. Steps 2 to 4 above. The signed-in account must be the ticket's account.
4. The page names the device; `POST /confirm` records the new sign-in. No invitation, no new key.
5. **Retry** connects.

Only accounts the plugin created are ever judged (marked in their metadata). Owner, password, local socket and hand-made invitations are left alone.

`max_age`, not `prompt=login`: Authentik 2026.11.1 asked twice with `prompt=login` in a fresh browser and not at all with a session 13 seconds old. With `max_age=1` it asked once each time, and `auth_time` shows that it did. The lifetime of that value belongs in the settings.

### What it stops

Proven by `dev/probes/attacks.mjs` unless noted:

| Attack | Result |
| --- | --- |
| Connecting without credentials to a protected host | `auth_required` (Paseo) |
| Using an invitation twice | `invite_used` |
| Redeeming without a device key | `invalid_invite` |
| Replaying the callback address | 400 |
| Callback with a wrong `state` | 400 |
| Confirmation without the cookie or token | 400 |
| Login CSRF: somebody else's sign-in finished in the victim's browser | refused, no cookie for that `state` |
| Provider account outside the group | no account, no link |
| Renewal address of one person finished by another | not renewed |
| Expired device reconnecting | refused; the connection is closed at the expiry |
| Tokens or tickets in the plugin log | none |

Written into the prototype but **not tested**: wrong issuer, audience, nonce, algorithm or `auth_time`; a provider that is slow or lies. The prototype has no rate limit.

### What it does not stop

- **A collaborator is in effect the owner.** Anyone allowed to open a terminal or run an agent works as the daemon's user. A collaborator's terminal on the host answered `paseo access status` with **Owner**, although the same person was refused an owner invitation over the network (`dev/probes/escalate.mjs`). From there they can invite themselves again, read the plugin's client secret or change the plugin. Expiry and group removal do not bind such a person. This is Paseo's model, not something a plugin can change.
- **A stolen invitation link** works for whoever redeems it first, until it expires. The person then sees it was already used.
- **A stolen device or key** works until its sign-in expires.
- **A renewal address sent to the right person** renews the device it was made for. Somebody holding that person's expired device could ask for it. The confirmation page naming the device is the only barrier.
- **Plugin disabled, crashed or failing: the expiry is not enforced.** Enrolled devices are ordinary Paseo devices.
- **Removal from the group** takes effect at the next sign-in. The plugin should then remove that account's devices (not built).
- **Work already started** (agents, terminals, schedules) continues.
- Other plugins and anyone with access to the daemon's account are trusted.

## Saved hosts, buttons and refusals

`open_url` in the stock app:

| App | What happens | Basis |
| --- | --- | --- |
| Web | The button opens a new tab. | Proven |
| Desktop | The system browser, through the desktop opener (`shell.openExternal`). | Read |
| Mobile | `Linking.openURL`. | Read |

Only `http` and `https` addresses are accepted. The button is in the refusal sheet, which opens by itself on a workspace, an agent or the host's settings. On the **New workspace** screen there is only a red dot on the host. **Add host** shows the plugin's message without any button.

A saved host with a password, when an authenticator refuses:

- Saved password still right: the plugin is not asked, the person is connected.
- Saved password outdated: the plugin's refusal replaces **Incorrect password**. The sheet shows **Sign in**, **Retry**, **Remove host**, and **no password field**.

The recommended design registers no authenticator, so password users never see either.

![Repair, a refused password host and a refused Add host](feasibility/app-states.jpg)

## How the owner gets back in

`dev/probes/recover.mjs`, access `protected`, password set, one signed-in device with an expired sign-in. A five-minute agent kept running through the expiry and through disabling and enabling the plugin.

| State | Local socket | Password over the network | Expired device |
| --- | --- | --- | --- |
| Healthy | in | in | refused with **Sign in** |
| Provider down | in | in | refused; signing in answers 500 |
| Plugin disabled | in | in | **in** |
| Hook throws, plugin not required | in | in | **in** |
| Plugin process crashes (stays `failed` until reloaded) | in | in | **in** |
| Hook hangs, plugin not required | in | **refused: hello timeout after 15 s** | refused the same way |
| Hook throws, plugin **required** | in | **refused** | refused |
| Required plugin does not load at daemon start | **daemon does not start** | – | – |

After the last case, `paseo plugin unrequire <id> --offline` lets the daemon start again.

Consequences:

- **Never mark the plugin as required**, and say so in the README. Failing closed would cost the owner the password and possibly the daemon.
- The admission hook must answer from local state only. No call to the provider, no lock that can wait.
- The settings page and the README must say that switching the plugin off leaves enrolled devices signed in, and how to remove them (`paseo access revoke`).

## Upstream after v0.23.0

Checked on 2026-12-29: `main` at `affce397b` (56 commits after the tag) and all 1194 open pull requests by changed files.

- On `main`, nothing touches the access module, the plugin access API, invitation links or refusal handling.
- [#10319](https://github.com/getpaseo/paseo/pull/10319) (scoped daemon credentials) changes `auth.ts` and session admission. Watch it.
- [#14364](https://github.com/getpaseo/paseo/pull/14364) and [#14365](https://github.com/getpaseo/paseo/pull/14365) are still open. #14365 could later replace pasting the link.
- [#15474](https://github.com/getpaseo/paseo/pull/15474) and [#15516](https://github.com/getpaseo/paseo/pull/15516) change pairing error messages only.

The table of expected changes in [plan.md](plan.md) is updated.

## Not proven

- Desktop and mobile apps: nothing was run on them.
- Relay connections and relay invitation links.
- TLS and a reverse proxy: everything ran over plain HTTP on loopback. Outside loopback the sign-in page needs HTTPS and `Secure` cookies.
- Push notifications.
- A second provider (Keycloak).
- A running agent through sign-out or plugin reload with a collaborator's own agent; the test agent was started by the owner.

## For the design decision

1. **Accept the recommended flow**, without a button on first contact? Or ask upstream first.
2. **Expiry fails open** when the plugin is off or broken. Accept and document (recommended), or require the plugin and risk the owner's network access.
3. **The requirement "no path leads from collaborator to owner" cannot be met** as written. Proposal: "the plugin never grants owner permissions by itself unless a group is mapped to owner; whoever may open a terminal or run agents is trusted like the owner". A role with `workspace.read` only might be a real restriction; not tested.
4. **Relay-only hosts** are out of scope until a plugin can obtain the pairing offer.
