# Shared by the dev scripts. Source it; do not run it.
umask 077
DEV_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
REPO_DIR=$(cd -- "$DEV_DIR/.." && pwd -P)
CACHE_DIR=${OIDC_DEV_CACHE:-$HOME/.cache/paseo-oidc-login}
STATE_DIR=$(realpath -m -- "${OIDC_DEV_STATE:-$CACHE_DIR/fixture}")
case "$STATE_DIR/" in "$REPO_DIR/"*|"$HOME/.paseo/"*|/) echo "Refusing state directory $STATE_DIR" >&2; exit 2;; esac

# Everything listens on loopback only.
DAEMON_PORT=46741  # the disposable Paseo daemon
SIGNIN_PORT=46743  # the plugin's own listener
PROXY_PORT=46744   # TLS: /signin/ is the plugin, everything else the daemon
AK_TLS_PORT=46745  # TLS in front of Authentik
KC_TLS_PORT=46746  # TLS in front of Keycloak
AK_HTTP_PORT=49281
KC_HTTP_PORT=49380
PG_PORT=46832

PUBLIC_URL="https://localhost:$PROXY_PORT/signin"
AK_ISSUER="https://localhost:$AK_TLS_PORT/application/o/paseo/"
KC_ISSUER="https://localhost:$KC_TLS_PORT/realms/paseo"
# Which provider the plugin is set up with: authentik or keycloak.
OIDC_DEV_PROVIDER=${OIDC_DEV_PROVIDER:-authentik}
CA_FILE="$STATE_DIR/tls/ca.pem"
export DEV_DIR REPO_DIR CACHE_DIR STATE_DIR DAEMON_PORT SIGNIN_PORT PROXY_PORT AK_TLS_PORT \
  KC_TLS_PORT AK_HTTP_PORT KC_HTTP_PORT PG_PORT PUBLIC_URL AK_ISSUER KC_ISSUER OIDC_DEV_PROVIDER CA_FILE
