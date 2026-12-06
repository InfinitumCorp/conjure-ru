#!/usr/bin/env bash
# Seal / open secrets files (e.g. copies of /etc/conjure/env) with inf512-v1.
#
#   INF512_MASTER_KEY=<64-byte hex or base64> bash scripts/seal-env.sh seal  /etc/conjure/env env.inf5
#   INF512_MASTER_KEY=... bash scripts/seal-env.sh open env.inf5 /tmp/env-restored
#
# The key is one per operator/host; generate with:
#   node scripts/secrets.ts genkey
# Keep it out of git, chat and screenshots. Fails loudly when the key is missing.
set -euo pipefail

cd "$(dirname "$0")/.."
KEY=${INF512_MASTER_KEY:-}
[ -n "$KEY" ] || { echo "INF512_MASTER_KEY is not set; refusing to handle secret material. Generate one: node scripts/secrets.ts genkey" >&2; exit 1; }
export INF512_MASTER_KEY="$KEY"

cmd=${1:?usage: seal-env.sh seal|open <in> <out>}; shift
[ $# -eq 2 ] || { echo "usage: seal-env.sh $cmd <in> <out>" >&2; exit 2; }
case "$cmd" in
  seal) node scripts/secrets.ts seal "$1" "$2" conjure-ru ops-secrets "$(basename "$1")" ;;
  open) node scripts/secrets.ts open "$1" "$2" conjure-ru ops-secrets "$(basename "${1%.inf5}")" ;;
  *) echo "unknown command: $cmd (use seal or open)" >&2; exit 2 ;;
esac
chmod 0600 "$2"
echo "ok: $cmd -> $2"
