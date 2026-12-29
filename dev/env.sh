# Shared by the dev scripts. Source it; do not run it.
umask 077
DEV_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
REPO_DIR=$(cd -- "$DEV_DIR/.." && pwd -P)
CACHE_DIR=${OIDC_DEV_CACHE:-$HOME/.cache/paseo-oidc-login}
STATE_DIR=${OIDC_DEV_STATE:-$CACHE_DIR/fixture}
STATE_DIR=$(realpath -m -- "$STATE_DIR")
case "$STATE_DIR/" in "$REPO_DIR/"*|"$HOME/.paseo/"*|/) echo "Refusing state directory $STATE_DIR" >&2; exit 2;; esac

DAEMON_PORT=46741
SIGNIN_PORT=46743
PG_PORT=46832
AK_HTTP_PORT=49281
ISSUER="http://127.0.0.1:$AK_HTTP_PORT/application/o/paseo/"
export DEV_DIR REPO_DIR CACHE_DIR STATE_DIR DAEMON_PORT SIGNIN_PORT PG_PORT AK_HTTP_PORT ISSUER
