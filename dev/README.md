# Phase 0 experiments

Disposable test environment and experiments behind [docs/feasibility.md](../docs/feasibility.md). Nothing here is product code, and the throwaway plugin must never be installed on a host that matters.

```bash
clear
dev/demo            # end-to-end run in a real browser, then removes what it started
dev/demo --probes   # the same, followed by every experiment
dev/demo --keep     # leave daemon and provider running
dev/demo down       # remove what --keep left running
```

Screenshots and logs go to `~/.cache/paseo-oidc-login/evidence`.

**Needs:** Linux, Docker with Compose, Paseo 0.23.x, Node, Chromium at `/usr/bin/chromium` (or `CHROMIUM`), `jq`, `openssl`, `ss`, `script`, unprivileged user namespaces. `playwright-core` is installed into the cache folder on first use.

**Isolation:** own `PASEO_HOME` and `HOME` under the cache folder, daemon on `127.0.0.1:46741`, sign-in page on `46743`, Authentik on `49281`, all on loopback. `dev/paseo` is the only way these scripts call the CLI for that daemon. The stock web app probes `localhost:6767` when its host refuses it, so the test browser blocks that port; keep that if you write new browser scripts, and do not open the test web app in your everyday browser on a machine that runs a real daemon.

| File | What it is |
| --- | --- |
| `demo` | the one command |
| `init` | disposable daemon home, plugin install, access `protected` |
| `paseo` | CLI pinned to that daemon, started under the host name `paseo-demo` |
| `provider/` | Authentik and Postgres with sample users alice, bob (not in the group) and carol; generated passwords |
| `plugin/` | throwaway plugin: sign-in page, admission hook, switches to break it on purpose |
| `browser/` | `e2e.mjs` (the recommended flow), `ui-probes.mjs` (repair, password host, Add host) |
| `probes/` | `matrix`, `host` (CLI, agent MCP, schedules), `recover`, `attacks`, `escalate` |
