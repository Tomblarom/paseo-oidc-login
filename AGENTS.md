# paseo-oidc-login

A public Paseo plugin for everyone who runs a Paseo host and an OpenID Connect provider (Authentik, Keycloak and others). Read [TODO.md](TODO.md) and [docs/plan.md](docs/plan.md) first.

- **Goal:** people sign in to a Paseo host through their identity provider, with whatever it enforces (passkey, second factor, groups), on web, desktop and mobile.
- **Native first:** use Paseo's access control as it is: external accounts, invitations, device keys, admission hooks. Do not invent a second session system, patch Paseo or require a patched app.
- **Follow upstream:** everything that depends on Paseo's access interface sits behind one small adapter, so announced upstream changes replace one file. Keep the list of expected changes in `docs/plan.md` current.
- **Nobody gets locked out:** the host password and the local owner socket keep working unless the owner deliberately turns password sign-in off. A broken plugin or an unreachable provider must never block the owner.
- **Never interrupt running agents:** an expired sign-in ends the person's connection, not the agents.
- **General use:** no assumptions about a host, network, provider or language. Everything site-specific is a setting with a safe default.
- **Honest limits:** say plainly what the plugin does not protect against.
- **Secrets:** client secrets, codes, tokens and invitation links never appear in logs, RPC results, error messages, screenshots, tests or the repository.
- **Production is off limits:** develop and test against an isolated Paseo daemon (own home and port) and a disposable identity provider with sample data. Do not install into, reload or restart the maintainer's daemon.
- **Privacy:** no private names, host names, IP addresses or account data in the repository, its history, issues or screenshots.
- Do not push, publish, open issues or pull requests without the maintainer's explicit approval.
- Public documentation, code and commits are in English and factual. Talk to the maintainer in German, informal ("du").
