# Dev environment

One command runs the whole flow against throwaway parts, all listening on loopback:

```sh
clear
dev/demo            # browser run against Authentik and Keycloak, then everything is removed
dev/demo --probes   # the same, then every probe and the settings screen
dev/demo --keep     # leave it running; remove with `dev/demo down`
```

It needs Linux with the Paseo 0.23 CLI, Node 22.19+, Docker with Compose, Chromium, `jq`, `curl`,
`openssl`, `git` and `unshare`. The first run downloads the container images and `playwright-core`.
The daemon has its own home under `~/.cache/paseo-oidc-login`; the daemon of the current user is
never touched, and the test browser blocks port 6767.

| Part | What it is |
| --- | --- |
| `provider/` | Authentik, Keycloak and an nginx TLS proxy, with sample users `alice`, `bob` (in no group) and `carol` |
| `proxy/nginx.conf` | `/login` and its subpaths go to the plugin, `/signin` redirects to `/login/`, and other paths go to the daemon |
| `init` | Disposable daemon; installs the plugin from a Git snapshot of the working tree |
| `browser/e2e.mjs` | Sign in, redeem, reload, expiry, sign in again, sign out |
| `browser/settings.mjs` | Settings screen as owner and not, both languages, phone width |
| `probes/attacks.mjs` | Replayed, stolen and forged requests; secrets in logs |
| `probes/devices.mjs` | Several devices at once, rate limit, forged forwarding headers |
| `probes/lifecycle.mjs` | Plugin disabled, reloaded or broken, restarts, provider down, group removed, damaged state |
| `probes/changes.mjs` | What must not survive a reload, an update, a sign-out or a change of the settings |
| `probes/apps.mjs` | The Paseo CLI redeeming the link |
| `mock-provider.mjs` | A provider that misbehaves on request; used by `npm test` |

Screenshots and the output of every run are kept in `~/.cache/paseo-oidc-login/evidence`.
