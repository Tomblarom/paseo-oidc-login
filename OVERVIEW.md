# OIDC Login

People sign in to a Paseo host through an OpenID Connect provider such as Authentik or Keycloak,
with whatever it enforces: passkey, second factor, groups. No modified app is needed. Tested with
the web app; the desktop and phone apps have not been tested yet.

## How it works

A person signs in on a page the plugin serves and gets a one-time link or QR code. The app redeems
it with a key of its own. Permissions come from the person's groups. When the sign-in ends, the
host closes the connection and the app offers **Sign in**. Running agents continue.

## Setup

Paseo 0.23.0 or newer with access control on, a reverse proxy with HTTPS, apps that connect
directly to the host, and a confidential client at the provider that sends the groups claim. The
client secret is read from a private file on the host.

## Data and limits

The plugin talks to your provider only. It keeps sign-in times and device IDs on the host and logs
no tokens, links or secrets. People who may open a terminal or run agents can act as the owner of
the host. While the plugin is disabled or broken, enrolled devices stay signed in. Hosts reachable
only over the Paseo relay are not supported.
