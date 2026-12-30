# OIDC Login

![Your Paseo. Your sign-in.](https://raw.githubusercontent.com/Tomblarom/paseo-oidc-login/v0.1.3/assets/hero.png)

Let people sign in to your Paseo host with your OpenID Connect provider, such as Authentik or
Keycloak, and whatever it enforces: passkey, second factor, groups. Access follows their group and
ends by itself. The stock Paseo app is used.

## How it works

1. **Sign in** at your provider from the page the plugin serves (typically `/login`).
2. **Scan or paste the link.** The app redeems the one-time link with a key of its own, with the
   permissions of the person's group.
3. **Signed out by itself.** When the sign-in ends (7 days by default), the host closes the
   connection and the app offers **Sign in**. Running agents continue.

## What you need

Paseo 0.23.0 or newer with access control on, a reverse proxy with HTTPS, apps that connect
directly to the host, and a confidential client at the provider that sends the groups claim. The
client secret is read from a private file on the host.

Tested with the web app; the desktop and phone apps have not been tested yet.

## Data and limits

The plugin talks to your provider only. It keeps sign-in times and device IDs on the host and logs
no tokens, links or secrets. People who may open a terminal or run agents can act as the owner of
the host. While the plugin is disabled or broken, enrolled devices stay signed in. Hosts reachable
only over the Paseo relay are not supported.

[Setup and all limits](https://github.com/Tomblarom/paseo-oidc-login#readme)
