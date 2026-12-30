# OIDC Login for Paseo

![Your Paseo. Your sign-in. Sign in on the host's page, scan or paste the one-time link, and be signed out by itself when the sign-in ends.](assets/hero.png)

Let people sign in to your Paseo host with the account they already have: your OpenID Connect
provider (Authentik, Keycloak and others) and whatever it enforces, such as a passkey, a second
factor or group membership. Access follows their group and ends by itself. The stock Paseo app is
used; nothing is patched.

![Demo: sign in with a passkey, create a one-time link, paste it in Paseo and watch an agent work. The sign-in ends, the app offers Sign in, and after the passkey the same device is back while the agent has finished.](docs/media/demo.gif)

<sub>Recorded from the web app with sample data, a virtual passkey and a scripted demo agent.
Waiting times are cut, and the end of the sign-in is a time-lapse: it lasts about a minute here,
7 days by default. [Watch as MP4](docs/media/demo.mp4)</sub>

## How it works

1. **Sign in.** A person opens your sign-in page and signs in at your provider.
2. **Scan or paste the link.** The page shows a one-time link and a QR code. The app makes a key of
   its own and is enrolled under their account, with the permissions of their group. It reconnects
   with that key without asking.
3. **Signed out by itself.** When the sign-in ends (7 days by default), the host closes the
   connection and the app offers **Sign in**. Signing in again renews the same device.

Running agents are never stopped. The owner keeps getting in through the local socket and the host
password, whatever happens to the plugin or the provider.

## What you need

- Paseo 0.23.0 or newer on the host, with npm and Node.js 22.19 or newer.
- A reverse proxy with a certificate that reaches the host. Apps connect directly to the host;
  **hosts reachable only over the Paseo relay are not supported.**
- A provider where you can register a confidential client and send a user's groups as a claim.

Tested with the Paseo web app. The desktop and phone apps have not been tested yet.

## Installation

Enable plugins under **Settings → Plugins** if you have not, then on the Paseo host:

```sh
clear
paseo plugin install git:Tomblarom/paseo-oidc-login --ref v0.1.3
paseo plugin ls
```

Installing changes nothing about who gets in: the plugin gives out no links until it is set up.

## First-time setup

The commands run on the Paseo host. The examples use `paseo.example.com`, with Paseo at `/` and the
sign-in pages at `/login`.

### 1. Make sure you keep access, then protect the host

A host is open at first: whoever reaches it is the owner. The plugin issues no links until access
control is on. Turning it on refuses every device that has neither an invitation nor the password,
including your own browser and phone. Set a password or invite your devices first:

```sh
clear
paseo daemon set-password
paseo access enable
```

Command-line use on the host itself keeps working without either.

### 2. Let the host answer to its public name

Without this the daemon answers requests for your domain with `403`:

```sh
clear
paseo daemon config set daemon.hostnames '["paseo.example.com"]'
paseo reload
```

### 3. Put your reverse proxy in front

The plugin listens on `127.0.0.1:6780`. The proxy has to pass `/login` and everything under
`/login/` to it **with the path unchanged**. Send everything else to Paseo, including WebSockets.
Use this configuration with nginx.

```nginx
map $http_upgrade $connection_upgrade { default upgrade; "" close; }

server {
  listen 443 ssl;
  server_name paseo.example.com;
  # ssl_certificate and ssl_certificate_key

  proxy_http_version 1.1;
  proxy_set_header Host $http_host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto https;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection $connection_upgrade;
  proxy_buffer_size 32k;
  proxy_buffers 8 32k;
  proxy_busy_buffers_size 64k;

  location ~ ^/login(?:/|$) {
    proxy_pass http://127.0.0.1:6780;
    # Addresses here carry one-time values.
    access_log off;
  }
  location / {
    proxy_pass http://127.0.0.1:6767;
    proxy_read_timeout 1h;
    proxy_send_timeout 1h;
  }
}
```

**Always add your proxy to Trusted proxy addresses** in step 6, `127.0.0.1` for the example above.
Without it everybody behind the proxy counts as one caller for the request limit, and one stranger
can keep them all from signing in. The settings warn when a proxy that is not listed forwards
requests.

A separate host name for the sign-in pages works too. If the proxy runs on **another machine**, set
the plugin's listen address to the host's address on a network only the proxy can use (that leg is
plain HTTP), and let Paseo listen there as well.

### 4. Register the client at your provider

Follow [Authentik](docs/setup-authentik.md) or [Keycloak](docs/setup-keycloak.md). Other providers
need: a confidential client using the authorization code flow, the redirect URI
`https://paseo.example.com/login/callback`, ID tokens signed with an asymmetric key, a claim
listing the user's groups, and `auth_time` in the ID token. Use a **stable, generated subject**
(`sub`), never a user name or e-mail address, which can be changed or given to somebody else. The
plugin refuses a subject that Paseo would alter: white space around it, a broken character, or more
than 256 characters. With **Microsoft Entra**, use your own tenant's issuer
(`https://login.microsoftonline.com/<tenant ID>/v2.0`): `common`, `organizations` and `consumers`
are refused, because other tenants could send group names like yours. Entra is not tested.

### 5. Store the client secret in a file

The secret is read from a file that only the daemon's user can read. It is not a setting. Run this,
paste the secret, press Enter:

```sh
clear
mkdir -p ~/.config/paseo-oidc-login
(umask 077 && read -rs secret && printf '%s\n' "$secret" > ~/.config/paseo-oidc-login/client-secret)
```

### 6. Fill in the settings

In Paseo, as the owner: **Plugins → OIDC Login** (allow the plugin in the app when asked).

| Setting | Example | Default |
| --- | --- | --- |
| Public sign-in address | `https://paseo.example.com/login` | none |
| Address the apps connect to | `paseo.example.com:443` | none |
| Apps connect with TLS | on | on |
| Listen address, port | `127.0.0.1`, `6780` | the same |
| Trusted proxy addresses | `127.0.0.1` | none; set it |
| Issuer URL, Client ID | from your provider | none |
| Client secret file | `/home/you/.config/paseo-oidc-login/client-secret` | none |
| Scopes | `openid profile email` | the same |
| Groups claim | `groups` | `groups` |
| Sign in again after (days) | `7` | 7 |
| The provider must ask again each time | on | on |
| Language of the sign-in pages and messages | Automatic, English or Deutsch | Automatic |
| Groups | `paseo-users` → Work (collaborator) | none, so nobody gets in |

Only members of a listed group get in. **Everything (owner)** lets members administer the host.

With **Automatic**, the sign-in pages follow the browser (English or German) and the message the app
shows after a sign-in has ended is English. A language you choose applies to both.

**Changes to the groups, the claim name or the issuer apply at once**, also to people who are signed
in: their rights are recomputed and their apps reconnect. Somebody left without a listed group, or
who signed in at another issuer or under another claim name, is refused and has to sign in again.
No device is deleted because of a settings change, so correcting a mistake restores access. Adding
a mapping for a group that nobody was recorded in reaches people at their next sign-in. If Paseo
fails to take the new rights of an account, its devices are refused until a later start, settings
change or sign-in succeeds. If you move
to another provider for good, sign out the old devices: people get new accounts there.

Press **Save**, then **Test** under *Connection test*. All five lines should say OK. Send people the
**Sign-in address** shown at the top.

Until the setup is complete and access control is on, that page only says that signing in is not
available yet. The settings screen lists what is missing.

### Moving from /signin to /login

The update keeps your **Public sign-in address**. You can keep using `/signin` with its existing
proxy and provider settings. Follow these steps to move.

1. Add `https://paseo.example.com/login/callback` as a second exact callback URI at your provider.
2. Add the `/login` proxy location from step 3 alongside the existing `/signin` location.
3. Save `https://paseo.example.com/login` as the **Public sign-in address**, then run **Test** in the
   plugin settings. Share the new address. Anyone partway through signing in should start again.
4. Replace the old proxy location with the redirect below. It keeps the subpath and query on the
   same host so that unexpired renewal links still work. Keep access logging off for both paths.
   Once people have moved, remove the old callback URI from the provider.

```nginx
location ~ ^/signin(?:/|$) {
  access_log off;
  absolute_redirect off;
  rewrite ^/signin(?:/(.*))?$ /login/$1 redirect;
}
```

## Daily use

**A new device or app.** Open the sign-in page, sign in, press **Create link**, then:

1. Press **Copy link and open Paseo**. It copies the link and opens the web app in a new tab. For the
   desktop or phone app press **Copy link** and switch to the app.
2. In Paseo choose **Paste invite link** on the welcome screen and paste. A browser that already has a
   host saved shows no welcome screen: there, open the hosts menu at the bottom of the sidebar,
   choose **Add host**, then **Paste invite link**.

The message of a host that refuses you offers **Paste invite link** too, and the phone app can scan
the QR code instead (not tested yet). A link works once and for five minutes, and a newer one
replaces it.

The button that opens Paseo appears when the address the link leads to serves Paseo's web app and
the host itself can reach it there. Without JavaScript the page shows the link to select and a plain
link to the web app.

![The sign-in page with a one-time link, and the owner's list of signed-in devices, at phone width.](assets/phone.png)

**When the sign-in ends.** Press **Sign in** in the app, sign in, check that the page names your
device, press **Renew sign-in**, then **Retry** in the app. **Renew only if you just pressed Sign in
on that device yourself:** whoever holds an expired device of yours can send you its renewal address,
and confirming it renews their device. With a workspace open the app shows the
button by itself. Otherwise the host is marked **Refused**, and the button is under
**Settings → your host → Daemon**.

![The app after the sign-in has ended, offering Sign in, next to the same chat after signing in again: the agent finished its run in between.](assets/expiry.png)

**The command line.** `paseo ls --host '<link>'` enrolls it. It shows no **Sign in** button: after
the sign-in ends, get a new link. That adds a new entry to the device list; the old one stays,
expired, until you remove it.

**The plugin prompt.** The app asks each person once whether the plugin may run code in the app.
Only the owner's settings screen needs it; **Don't allow** does not affect signing in.

## Removing people

- **Taken out of the group at the provider:** their devices are removed at their next sign-in
  attempt. Until then they keep access, at most until their sign-in ends.
- **Right now:** press **Sign out** next to their devices in the settings, and remove them from the
  group so they cannot enroll again. Signing out also cancels their unused link, their open
  confirmation page and any sign-in they started before. Removing a device with `paseo access revoke
  cred_…` does not.
- `paseo access revoke acc_…` removes the whole account and **blocks that person for good**; the
  plugin does not bring a removed account back.

A provider that refuses somebody at its own login page never sends them back, so the plugin learns
nothing from that. Their sign-ins end on schedule.

## What this does not protect against

Read this before you rely on it.

- **Anyone who may open a terminal or run agents can act as the owner of the host.** They work as
  the daemon's user and can reach the local socket, this plugin's files and the client secret.
  Expiry and groups do not bind such a person. Give these permissions only to people you would
  trust with the host.
- **While the plugin is disabled, broken or removed, enrolled devices stay signed in without
  expiry.** Paseo lets a device in when the plugin that would refuse it is not running. Once the
  plugin runs again, it closes all such connections and they are judged. While it is off for good,
  sign devices out first, or afterwards with `paseo access ls` and `paseo access revoke cred_…`.
  If you prefer the opposite, `paseo plugin require oidc-login` makes Paseo refuse whenever the
  plugin fails to answer. Know the price first: **if the process of a required plugin crashes, Paseo
  shuts the whole daemon down, with every agent and terminal.** If it then does not start again, run
  `paseo plugin unrequire oidc-login --offline` and start the daemon. A required plugin that fails to
  load also locks out managed devices and can stop operations for everybody. Test this before you
  depend on it.
- **The host password and invitations made by hand are not covered.** They have no expiry and no
  groups. The plugin does not switch the password off. It does refuse hand-made invitations for the
  accounts it manages.
- **The request limit is shared.** A caller gets 40 requests a minute and all callers together 600,
  so someone with a handful of addresses can keep others from signing in for as long as they keep it
  up. Devices already signed in are not affected.
- **A link is a key.** Whoever gets it before you use it is in your account. It is shown once, works
  once and expires after five minutes. A copied link sits on the clipboard, where other programs, a
  clipboard history or a clipboard synced between devices can read it.
- **Renewal addresses appear in your proxy's log** if it logs the sign-in path. A renewal address
  only starts a sign-in, which must then be completed by the account the device belongs to.
- **Signing in elsewhere is not noticed.** Disabling somebody at the provider does not end their
  connection; see *Removing people*.
- On Windows the plugin cannot check who may read the secret file.

## When something is wrong

The settings screen says why sign-in is not possible; visitors of the sign-in page are only told
that it is not available. `paseo plugin logs oidc-login` shows refused sign-ins with an error code
and the claim concerned, never tokens.

| Symptom | Check |
| --- | --- |
| "The host does not keep callers out" | `paseo access enable` |
| Test: app address failed | Step 2, and WebSockets through the proxy |
| Test: sign-in address failed | The proxy passes the configured sign-in path unchanged; the certificate is one the host trusts |
| "Sign-in failed" after the provider | Clocks, signing key, `auth_time`; the log names the claim |
| "No access" for a member | The groups claim name, and that the ID token or userinfo carries it |
| A private certificate authority | Start the daemon with `NODE_EXTRA_CA_CERTS=/path/ca.pem` |

## Updating and removing

```sh
clear
paseo plugin update oidc-login --ref v0.1.3
```

**Updating, reloading or restarting the plugin reconnects everybody with an enrolled device.**
While it is being replaced, Paseo lets every device in, so the plugin closes their connections as
soon as it is back. Apps reconnect by themselves; agents keep running.

When Paseo closes an account's connections this way, it also forgets the account's push
registrations. After a start of the plugin, or a change that reconnects somebody, their phone may
get no notifications until the app has connected again. This is read from the 0.23.0 code, not
tested.

Settings, sign-ins and the list of devices survive updates and restarts. The plugin keeps them in
`<PASEO_HOME>/plugin-data/oidc-login`; if that is lost or damaged, people sign in again.

Before `paseo plugin remove oidc-login`, sign out every device in the settings. Otherwise they stay
enrolled with no expiry.

## More

[Design](docs/design.md) · [Authentik](docs/setup-authentik.md) · [Keycloak](docs/setup-keycloak.md) ·
[Test setup](dev/README.md) · [Changelog](CHANGELOG.md)

For development: `npm ci`, `npm run typecheck`, `npm test`. MIT licensed.
