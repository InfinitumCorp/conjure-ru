# Security: encryption at rest in conjure-ru (inf512-v1)

**There is no "AES-512".** What this repo ships is **inf512-v1**: 512-bit key material — a 64-byte
master key, HKDF-SHA-512 subkey derivation, AES-256-GCM, HMAC-SHA-512. The envelope and library are
vendored unmodified from `InfinitumCorp/infinitum-crypto` (see `third_party/UPSTREAM.md`; envelope
bytes are frozen, vectors there are the contract).

## What is covered

| Artifact | Where | How |
|---|---|---|
| `/etc/conjure/env` (access token, CID_OWNERS, model key) | server, root-only 0600 | INF5 GCM envelope, sealed by `scripts/setup.sh` via `scripts/inf512.sh` + `scripts/inf512.mjs` |

Envelope: `"INF5" | v=1 | alg=1 (AES-256-GCM) | kdf=1 | flags=0 | salt(32) | nonce(12) | ct | tag(16)`,
info string `inf512-v1|conjure-ru|secrets|env` bound into both the HKDF derivation and the GCM AAD.
Every write uses a fresh random salt+nonce, so each seal has its own subkey.

## Master key handling

- Source order: `INF512_MASTER_KEY` env (64 bytes hex or base64) → `/etc/conjure/master-key`
  (root-only 0600). If neither exists when a secret must be written, setup.sh **fails loudly** —
  this repo owns the file, so it does not silently fall back to plaintext.
- On first run without an env key, one is generated (`openssl rand -hex 64`) to
  `/etc/conjure/master-key` and reused from then on. Passing `INF512_MASTER_KEY` on a later run
  installs that same value into the file so boot-time unlock and future runs agree.
- **Rotation:** decrypt the current env (see below), re-run `setup.sh` with the new
  `INF512_MASTER_KEY`, then delete `/etc/conjure/master-key`. Old envelopes stop opening once the
  file is overwritten; re-sealing happens on that run's install step.
- Never commit a master key. Keep production values out of chat and tickets.

## Boot path

`conjure.service` runs an `ExecStartPre` (`scripts/inf512-unlock.mjs`, installed as
`/opt/conjure/inf512-unlock.mjs`) that reads the master key from `/etc/conjure/master-key`, decrypts
the env into `/run/conjure/env` (tmpfs RuntimeDirectory; gone on reboot, mode 0700), and systemd
takes it from there with `EnvironmentFile=/run/conjure/env`. A wrong key or corrupt envelope stops
the unit instead of starting Conjure with half a secret. A plaintext legacy file passes through
unchanged, which is what keeps pre-inf512 servers bootable across the upgrade.

## Migration

`setup.sh` stages the persisted file as plaintext on every run (decrypting if it starts with a valid
INF5 header, passing it through if it does not), applies edits to that copy, and installs it resealed.
So: legacy plaintext files migrate on the first post-upgrade run of setup.sh, and every later run
re-seals with fresh salt/nonce. Nothing plaintext remains at rest after a successful run.

## Operating notes

Read the secrets file by hand (e.g. to check CID_OWNERS):

```bash
sudo bash -c 'cd /opt/conjure/current && INF512_MASTER_KEY_HEX=$(cat /etc/conjure/master-key) \
  INF512_ENV_IN=/etc/conjure/env INF512_ENV_OUT=/dev/stdout node /opt/conjure/inf512-unlock.mjs'
```

## Verification

`bash test/inf512-test.sh` — 15 checks: known-answer vectors against `vectors/inf512-v1.json`
(GCM, XTS-envelope, raw XTS), round-trip through the real staging/install call path, tamper
(one flipped byte → auth failure), wrong key, wrong info string, plaintext migration, fresh salt per
write, missing-master-key refusal, and boot-path passthrough/decrypt/wrong-key.

## Deliberately NOT covered (honest scope)

- **The Conjure application's own data.** App code lives upstream (InfinitumCorp/Conjure, pinned by
  SHA); records, sessions and tokens inside Conjure are encrypted upstream or not at all — not here.
- **Transport.** TLS termination (nginx/Let's Encrypt) and the Cloudflare front Worker are outside
  this scheme; see README for where TLS is terminated twice on the global hostname path.
- **Searchable/plaintext-derived fields.** Anything Conjure indexes or logs stays plaintext upstream.
- **Files other than the secrets file.** nginx configs, Let's Encrypt private keys
  (`/etc/letsencrypt/live/*/privkey.pem`) and DB dumps are still managed by their own tools, unsealed
  here. Let's Encrypt keys are root-only on disk but not inf512-wrapped.
- **In-memory exposure.** Once unlocked into `/run/conjure/env`, the runtime sees plaintext env vars;
  a compromised running process sees secrets, as with any env-based configuration.
- **Rollback/reorder attacks on the single file.** GCM authenticates each envelope but nothing pins
  "this is the newest envelope"; an attacker with disk write access could restore an older sealed
  version. Mitigation is OS-level (root-only path), not cryptographic.
- XTS is exercised only via the shared KAT vectors here; conjure-ru itself uses GCM envelopes only.
- Not FIPS validated.
