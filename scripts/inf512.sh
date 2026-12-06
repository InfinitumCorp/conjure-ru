#!/bin/bash
# inf512-v1 at-rest encryption for the secrets conjure-ru writes on the server.
#
# "inf512-v1" is 512-bit key material, not "AES-512" (there is no AES-512): a 64-byte master key,
# HKDF-SHA-512 subkey derivation and AES-256-GCM, in the frozen envelope
#
#   "INF5" | version=1 | alg=1(GCM) | kdf=1 | flags=0 | salt(32) | nonce(12) | ciphertext | tag(16)
#
# produced by the vendored reference library in third_party/inf512-v1/ (see UPSTREAM.md; envelope
# bytes are frozen and vectors there are the contract). This file only drives that library.
#
# What gets encrypted: /etc/conjure/env, which holds CONJURE_ACCESS_TOKEN, CID_OWNERS and — when a
# model key was pasted — CONJURE_LLM_KEY. At rest it is an INF5 envelope; the conjure.service unit
# decrypts it into /run/conjure (tmpfs, gone on reboot) before the app reads it.
#
# Master key: INF512_MASTER_KEY env (64 bytes hex or base64) or, failing that, the file
# /etc/conjure/master-key (root-only 0600, created on first use and reused after). With neither,
# secret-writing fails loudly (exit 1): this repo owns the file, so no silent-plaintext fallback.
#
# Staging flow used by setup.sh (see its "stage" block):
#   inf512_stage_env <work>   current /etc/conjure/env as PLAINTEXT into <work> ("" if absent)
#                             so set_env/unset_env and the Russia guards keep editing text
#   inf512_install_env <work> seal <work> and atomically install it as /etc/conjure/env (root 0600)
#
# Sourced by setup.sh; not meant to be run directly.

INF512_REPO=${INF512_REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
INF512_NODE=${INF512_NODE:-node}
INF512_ENV_FILE=${INF512_ENV_FILE:-/etc/conjure/env}
INF512_KEY_FILE=${INF512_KEY_FILE:-/etc/conjure/master-key}
# $SUDO when we're not root already (production); plain commands under `bash test/inf512-test.sh`.
# Unset-only default (no colon): an explicitly empty SUDO means "no sudo", e.g. in tests.
SUDO=${SUDO-$([[ $EUID -eq 0 ]] && echo "" || echo "sudo")}
# Root ownership on install; non-Linux dev hosts have no root user, so drop it there too.
INF512_INSTALL_OWNER=""; [ "$SUDO" = "sudo" ] && INF512_INSTALL_OWNER="-o root -g root"
# Bound into HKDF and the GCM AAD; changing it makes every existing envelope unreadable.
INF512_INFO=${INF512_INFO:-inf512-v1|conjure-ru|secrets|env}

# One operation of scripts/inf512.mjs over <file> (a local, caller-readable copy):
#   inf512_cli probe-file <f>        exit 0 if <f> has a valid INF5 header
#   inf512_cli seal-file <in>        rewrite <in> in place as INF5 GCM
#   inf512_cli open-to-stdout <f>    decrypt to stdout; plaintext input passes through unchanged
# Needs MASTER_KEY_HEX (64 bytes hex); exit != 0 on auth failure/bad header — never silent.
inf512_cli() {
  local op=$1
  shift
  # INF512_OP selects the operation; argv carries only the file arguments (that is the contract
  # inf512.mjs documents: when INF512_OP is set, argv[2] is already a file path).
  INF512_OP=$op INF512_MASTER_KEY_HEX=$MASTER_KEY_HEX INF512_INFO=$INF512_INFO \
    "$INF512_NODE" "$INF512_REPO/scripts/inf512.mjs" "$@"
}

# Sets MASTER_KEY_HEX. Order: INF512_MASTER_KEY env, then $INF512_KEY_FILE, else generate it there.
inf512_resolve_master() {
  if [ -n "${MASTER_KEY_HEX:-}" ]; then return 0; fi
  if [ -n "${INF512_MASTER_KEY:-}" ]; then
    MASTER_KEY_HEX=$("$INF512_NODE" -e '
      const k = process.argv[1];
      if (/^[0-9a-fA-F]{128}$/.test(k)) { console.log(k.toLowerCase()); }
      else {
        const b = Buffer.from(k, "base64");
        if (b.length === 64 && /^[A-Za-z0-9+/=_-]+$/.test(k)) console.log(b.toString("hex"));
        else { console.error("INF512_MASTER_KEY must be 64 bytes as 128 hex chars or base64"); process.exit(1); }
      }' "$INF512_MASTER_KEY") || return 1
  elif $SUDO test -f "$INF512_KEY_FILE"; then
    MASTER_KEY_HEX=$($SUDO cat "$INF512_KEY_FILE")
  else
    log "inf512: no INF512_MASTER_KEY and no $INF512_KEY_FILE yet; generating one (root-only)"
    MASTER_KEY_HEX=$(openssl rand -hex 64)
    printf '%s\n' "$MASTER_KEY_HEX" | $SUDO tee "$INF512_KEY_FILE" >/dev/null
    $SUDO chmod 0600 "$INF512_KEY_FILE"
  fi
  [ -n "${MASTER_KEY_HEX:-}" ] || { echo "[conjure] inf512: empty master key" >&2; return 1; }
}

# Plaintext view of the persisted secrets file into $2 ($1 = empty marker for "absent").
inf512_stage_env() { # <out-path|-> <exists-marker-out>
  local out=$1 marker=$2
  : >"$marker"
  if ! $SUDO test -f "$INF512_ENV_FILE"; then return 0; fi
  echo exists >"$marker"
  inf512_resolve_master || return 1
  local t
  t=$(mktemp)
  $SUDO cat "$INF512_ENV_FILE" >"$t"
  # Passes plaintext through unchanged (legacy pre-inf512 servers); fails loudly on a broken
  # envelope or wrong key instead of booting with half a secret.
  inf512_cli open-to-stdout "$t" >"$out" || { rm -f "$t"; return 1; }
  rm -f "$t"
}

# Seals $1 (plaintext) and installs it as $INF512_ENV_FILE, root-only. Also persists the resolved
# master to $INF512_KEY_FILE when only INF512_MASTER_KEY was set, so the boot-time unlock step and
# future runs find the same key.
inf512_install_env() { # <plain-work>
  inf512_resolve_master || return 1
  if ! $SUDO test -f "$INF512_KEY_FILE"; then
    printf '%s\n' "$MASTER_KEY_HEX" | $SUDO tee "$INF512_KEY_FILE" >/dev/null
    $SUDO chmod 0600 "$INF512_KEY_FILE"
  fi
  local t
  t=$(mktemp)
  cp "$1" "$t"
  chmod 0600 "$t"
  if ! inf512_cli seal-file "$t"; then rm -f "$t"; return 1; fi
  # shellcheck disable=SC2086 # INF512_INSTALL_OWNER is intentionally two words or empty
  $SUDO install $INF512_INSTALL_OWNER -m 0600 "$t" "$INF512_ENV_FILE"
  rm -f "$t"
}

# Decrypts $INF512_ENV_FILE to stdout (plaintext passes through). Used by the systemd ExecStartPre
# path via inf512.mjs; kept here for ad-hoc operator use:
#   $SUDO INF512_MASTER_KEY_HEX=... scripts/inf512-cli read-env   (see SECURITY-ENCRYPTION.md)
inf512_read_env() {
  inf512_resolve_master || return 1
  local t
  t=$(mktemp)
  $SUDO cat "$INF512_ENV_FILE" >"$t"
  inf512_cli open-to-stdout "$t"
  local rc=$?
  rm -f "$t"
  return $rc
}

