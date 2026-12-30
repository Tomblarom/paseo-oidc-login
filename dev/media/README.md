# Pictures and demo

Everything in `assets/` and `docs/media/` is made from the disposable setup of
[dev/README.md](../README.md): sample people, a sample workspace, Keycloak shown as "Example ID",
a virtual passkey and a scripted agent that uses no model. The captures show the stock Paseo web
app. Before a picture is taken, the one-time link, the QR code and the host name on the sign-in
pages are replaced by examples.

Besides what the dev setup needs, this needs Roboto, the ACP SDK that ships with Paseo and FFmpeg
with `libx264`. From the repository root:

```sh
clear
dev/demo --keep
sdk=$(dirname "$(readlink -f "$(command -v paseo)")")/../node_modules/@agentclientprotocol/sdk
dev/media/setup "$sdk"
(. dev/env.sh && export OIDC_DEV_PROVIDER=keycloak NODE_EXTRA_CA_CERTS="$CA_FILE" \
  && node dev/media/capture.mjs && node dev/media/render.mjs ffmpeg)
dev/demo down
```

| File | Does |
| --- | --- |
| `setup` | Keycloak with passkeys, a fresh daemon with the scripted agent and one workspace |
| `capture.mjs` | Runs the real flow; stills go to `shots/`, demo frames to the cache |
| `render.mjs` | Icon, framed pictures and the demo (`docs/media/demo.mp4` and `.gif`, under 6 MB) |
| `hero.html`, `phone.html`, `renewed.html` | The layout of the pictures, with `frame.css` |
| `icon.svg` | Source of the icon |

The demo is put together from pictures of the real flow, so waiting times are cut. The sign-in in
it lasts about a minute instead of the default 7 days, and says so where it ends.
