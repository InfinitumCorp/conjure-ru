# Security: inf512-v1 encryption in conjure-ru

**There is no "AES-512".** inf512-v1 here means *512-bit key material*: a 64-byte master key,
AES-256-GCM, HKDF-SHA-512 / HMAC-SHA-512 / SHA-512 (and AES-256-XTS+HMAC where files are sealed on
Node). Reference library: [`third_party/inf512-v1/`](third_party/UPSTREAM.md), vendored unmodified
from InfinitumCorp/infinitum-crypto @ `6d7b775` with the frozen envelope and shared vectors.

## What is covered

| Data | Where | Protection |
|---|---|---|
| Secrets-file archives (copies of the server's `/etc/conjure/env`, ops backups of keys/config) | `scripts/secrets.ts`, `scripts/seal-env.sh` | AES-256-GCM envelope (`INF5\|1\|1\|…`), fresh 32-byte salt + 12-byte nonce per envelope, key = HKDF-SHA-512(master, salt, info), AAD = header + info. Product/purpose/filename bound into the info string, so an envelope is only openable under the exact triple it was made with. |

The live server keeps `/etc/conjure/env` itself in plaintext by design (root-only 0600): systemd's
`EnvironmentFile=` must read it at boot without any key ceremony. Sealed copies are for archives,
off-host backups and transfer; restore with `seal-env.sh open`.

## Master key

- 64 random bytes, one per operator/host. Generate: `node scripts/secrets.ts genkey`.
- Passed as `INF512_MASTER_KEY` (hex or base64); store it in the operator's secret manager or the
  host keystore — **never in git**. No key is committed anywhere in this repo.
- Rotation: seal anew with the new master and keep old masters only as long as old envelopes exist.
  Envelopes are self-describing via their salt; there is no key-version byte to migrate.
- **Fail-loud**: every command refuses to run without `INF512_MASTER_KEY`. There is no plaintext
  fallback for this tool — a backup that silently saved plaintext would be worse than no backup.
  (The no-key fallback rule applies to the product service, which keeps its existing behaviour:
  Conjure itself runs exactly as before.)

## Migration

`migrate` / `migrateToGcm` seals legacy plaintext in place; files that already carry a valid INF5
header pass through untouched. Only point it at data you know is legacy.

## Tests

`cd front && npm test` — known-answer vectors from `third_party/inf512-v1/vectors/inf512-v1.json`
(GCM, XTS raw + envelope, HKDF-SHA-512, HMAC-SHA-512, SHA-512, Argon2id), round-trip through the
real call path (`scripts/secrets.ts` CLI and `seal-env.sh`), tamper flips (GCM tag and XTS HMAC),
wrong key / wrong product-purpose-id refusal, migration pass-through, WebCrypto-vs-Node GCM parity,
key-parsing negatives, and fail-loud-without-key checks. 18 tests, all passing locally (Windows,
Node v26.13.0).

## Deliberately not covered

- Transport security: TLS is nginx/Let's Encrypt on the server plus Cloudflare in front of the
  global hostname (which terminates TLS; see README). Unchanged by this work.
- The forwarding Worker (`front/src/index.ts`) stores nothing and stays encryption-free on purpose;
  browsers/Workers get no XTS here (upstream web.ts offers GCM only).
- Searchable/indexed fields: filenames remain visible inside the info string binding; contents are not searchable once sealed.
- Conjure's own application database lives in InfinitumCorp/Conjure (pinned upstream), not here.
- Third-party internals: Node/OpenSSL primitives are used as shipped; not FIPS validated.
- Rollback/reordering across whole envelopes is out of scope for per-envelope MACs (see upstream
  SECURITY-ENCRYPTION.md for the same caveat).
