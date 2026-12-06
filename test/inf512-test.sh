#!/bin/bash
# Tests for conjure-ru's inf512-v1 at-rest encryption (scripts/inf512.sh + scripts/inf512.mjs +
# scripts/inf512-unlock.mjs over third_party/inf512-v1). Plain bash, no framework; run directly:
#
#   bash test/inf512-test.sh
#
# Covers: known-answer vectors from the shared vectors file (the envelope contract), round-trip
# through the real call path, tamper (one flipped byte must fail), wrong key, wrong info string,
# migration of pre-existing plaintext, and the plaintext-passthrough boot path.
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/.." && pwd)
VECTORS="$REPO/third_party/inf512-v1/vectors/inf512-v1.json"
KEY=$(openssl rand -hex 64)
export KEY
KEY2=$(openssl rand -hex 64)
INFO="inf512-v1|conjure-ru|secrets|env"
INFO2="inf512-v1|conjure-ru|secrets|other"

pass=0; fail=0
ok() { pass=$((pass + 1)); echo "  ok $1"; }
no() { fail=$((fail + 1)); echo "  FAIL $1"; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else no "$1 (got: $2 | want: $3)"; fi }

# Runs an inf512.mjs op with the given key/info in a subshell; echoes stdout.
cli() { # <key-hex> <info> <op> [args...]
  node --env "INF512_MASTER_KEY_HEX=$1" --env "INF512_INFO=$2" "$REPO/scripts/inf512.mjs" "${@:3}"
}

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

echo "# 1. known-answer vectors from vectors/inf512-v1.json"
# KAT via a small inline driver so this file needs nothing outside the repo.
KAT_OUT=$(cd "$REPO" && node -e '
const v = require(process.argv.find((a, i) => i > 0 && a.endsWith(".json")));
Promise.all([
  import(require("node:url").pathToFileURL(require("node:path").join(process.cwd(), "third_party/inf512-v1/dist/src/node.js")).href),
]).then(([n]) => {
  const h = (s) => Uint8Array.from((s || "").match(/../g)?.map((c) => parseInt(c, 16)) ?? []);
  const hx = (u) => Buffer.from(u).toString("hex");
  let bad = 0;
  for (const t of v.gcm) {
    hx(n.sealGcm(h(t.master), t.info, h(t.plaintext), { salt: h(t.salt), nonce: h(t.nonce) })) === t.envelope || bad++;
    hx(n.openGcm(h(t.master), t.info, h(t.envelope))) === t.plaintext || bad++;
  }
  for (const t of v.xtsEnvelope) {
    hx(n.sealXts(h(t.master), t.info, h(t.plaintext), h(t.tweak), { salt: h(t.salt) })) === t.envelope || bad++;
    hx(n.openXts(h(t.master), t.info, h(t.envelope))) === t.plaintext || bad++;
  }
  for (const t of v.xtsRaw) {
    hx(n.xtsRaw(h(t.key), h(t.tweak), h(t.plaintext), true)) === t.ciphertext || bad++;
    hx(n.xtsRaw(h(t.key), h(t.tweak), h(t.ciphertext), false)) === t.plaintext || bad++;
  }
  console.log(bad === 0 ? "KAT-PASS" : `KAT-FAIL(${bad})`);
});' "$VECTORS")
check "KAT (gcm, xtsEnvelope, xtsRaw)" "$KAT_OUT" "KAT-PASS"

echo "# 2. round-trip through the real call path (inf512.sh helpers)"
printf '# env under test\nCONJURE_ACCESS_TOKEN=tok_abc123\nCID_OWNERS=cid_tester\n' >"$T/plain"
MARK="$T/mark"
( cd "$REPO" && INF512_ENV_FILE="$T/persisted" INF512_KEY_FILE="$T/master-key" MASTER_KEY_HEX=$KEY SUDO="" \
    bash -c '. scripts/inf512.sh
             inf512_install_env "'"$T/plain"'"' )
test -f "$T/persisted" && ok "install produced the sealed file" || no "install produced the sealed file"
head -c4 "$T/persisted" | grep -q INF5 && ok "persisted file starts with INF5 magic" || no "magic bytes missing"
STAGED=$(cd "$REPO" && INF512_ENV_FILE="$T/persisted" INF512_KEY_FILE="$T/master-key" MASTER_KEY_HEX=$KEY SUDO="" bash -c '
  . scripts/inf512.sh
  inf512_stage_env /dev/stdout '"$MARK"'')
check "staging returns the original plaintext exactly" "$STAGED" "$(cat "$T/plain")"

echo "# 3. tamper: flip one ciphertext byte -> open must fail"
cp "$T/persisted" "$T/tampered"
SZ=$(wc -c <"$T/tampered")
POS=$((RANDOM % (SZ - 24) + 48)) # inside salt/nonce/ct/tag region, past the header
printf "\\x$(printf %02x $(( $(od -An -tu1 -j$POS -N1 "$T/tampered") ^ 1 )))" \
  | dd of="$T/tampered" bs=1 seek=$POS conv=notrunc 2>/dev/null
if cli "$KEY" "$INFO" open-to-stdout "$T/tampered" >/dev/null 2>"$T/tamper.err"; then
  no "tampered envelope opened (should fail)"
else
  grep -q "authentication failed\|decrypting\|failed" "$T/tamper.err" && ok "tampered envelope rejected with auth error" || no "wrong error text: $(cat "$T/tamper.err")"
fi

echo "# 4. wrong key and wrong info string"
if cli "$KEY2" "$INFO" open-to-stdout "$T/persisted" >/dev/null 2>"$T/wk.err"; then
  no "wrong key opened the envelope (should fail)"
else
  ok "wrong key rejected"
fi
if cli "$KEY" "$INFO2" open-to-stdout "$T/persisted" >/dev/null 2>"$T/wi.err"; then
  no "wrong info string opened the envelope (should fail)"
else
  ok "wrong info string rejected"
fi

echo "# 5. migration of pre-existing plaintext through the staged flow"
OLD="$T/legacy"
printf 'CONJURE_ACCESS_TOKEN=legacy_plain\nCONJURE_LLM_KEY=yandex_old_key\n' >"$OLD"
(cd "$REPO" && INF512_ENV_FILE="$T/legacy-persisted" INF512_KEY_FILE="$T/master-key" MASTER_KEY_HEX=$KEY SUDO="" bash -c '
  . scripts/inf512.sh
  inf512_install_env "'"$T/legacy"'"' ) || no "install_env on legacy failed"
head -c4 "$T/legacy-persisted" | grep -q INF5 && ok "legacy plaintext file is now sealed" || no "legacy not sealed"
MIGRATED=$(cd "$REPO" && INF512_ENV_FILE="$T/legacy-persisted" INF512_KEY_FILE="$T/master-key" MASTER_KEY_HEX=$KEY SUDO="" bash -c '
  . scripts/inf512.sh
  inf512_stage_env /dev/stdout '"$MARK"'')
check "migrated file decrypts to its exact legacy content" "$MIGRATED" "$(cat "$OLD")"

echo "# 6. idempotent re-run: staging an already-sealed file keeps working (round 2)"
(cd "$REPO" && INF512_ENV_FILE="$T/persisted" INF512_KEY_FILE="$T/master-key" MASTER_KEY_HEX=$KEY SUDO="" bash -c '
  . scripts/inf512.sh
  inf512_stage_env /dev/stdout '"$MARK"'' >"$T/stage2")
check "second stage of same file identical" "$(cat "$T/stage2")" "$(cat "$T/plain")"
SALT1=$(od -An -tx1 -j8 -N8 "$T/persisted" | tr -d ' \n')
(cd "$REPO" && INF512_ENV_FILE="$T/persisted" INF512_KEY_FILE="$T/master-key" MASTER_KEY_HEX=$KEY SUDO="" bash -c '
  . scripts/inf512.sh
  echo CONJURE_EXTRA=1 >> /dev/null # no-op edit proving reinstall reseals cleanly
  printf "%s\nCONJURE_EXTRA=1\n" "$(cat '"$T/plain"')" >'"$T/plain2"'
  inf512_install_env '"$T/plain2"'')
SALT2=$(od -An -tx1 -j8 -N8 "$T/persisted" | tr -d ' \n')
[ -n "$SALT1" ] && [ "$SALT1" != "$SALT2" ] && ok "fresh salt per write (envelopes differ run to run)" || no "salt reused or empty"

echo "# 7. missing master key fails loudly (no silent rewrite)"
if cli "" "$INFO" seal-file "$T/plain" >/dev/null 2>&1; then
  no "sealing without a master key succeeded (should fail)"
else
  ok "sealing without a master key refused"
fi

echo "# 8. boot path: plaintext passthrough and seal detection in inf512-unlock.mjs"
(cd "$REPO/scripts" && INF512_MASTER_KEY_HEX=$KEY SUDO="" INF512_ENV_IN="$T/plain" INF512_ENV_OUT="$T/unlocked" \
  node --env "INF512_MASTER_KEY_HEX=$KEY" --env "INF512_ENV_IN=$T/plain" --env "INF512_ENV_OUT=$T/unlocked" inf512-unlock.mjs)
check "unlock passes a legacy plaintext file through byte-identical" "$(cat "$T/unlocked")" "$(cat "$T/plain")"
(cd "$REPO/scripts" && INF512_MASTER_KEY_HEX=$KEY SUDO="" INF512_ENV_IN="$T/persisted" INF512_ENV_OUT="$T/unlocked2" \
  node --env "INF512_MASTER_KEY_HEX=$KEY" --env "INF512_ENV_IN=$T/persisted" --env "INF512_ENV_OUT=$T/unlocked2" inf512-unlock.mjs)
check "unlock decrypts the sealed file to its plaintext" "$(cat "$T/unlocked2")" "$(printf '%s\nCONJURE_EXTRA=1\n' "$(cat "$T/plain")")"
if (cd "$REPO/scripts" && INF512_MASTER_KEY_HEX=$KEY2 INF512_ENV_IN="$T/persisted" INF512_ENV_OUT="$T/unlocked3" \
      node --env "INF512_MASTER_KEY_HEX=$KEY2" --env "INF512_ENV_IN=$T/persisted" --env "INF512_ENV_OUT=$T/unlocked3" inf512-unlock.mjs) >/dev/null 2>&1; then
  no "unlock with wrong key succeeded (should stop the unit)"
else
  ok "unlock with wrong key fails loudly"
fi

echo
echo "passed: $pass  failed: $fail"
[ "$fail" = 0 ]
