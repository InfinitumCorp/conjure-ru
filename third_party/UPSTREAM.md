# Vendored: infinitum-crypto (inf512-v1 reference)

- Upstream: `InfinitumCorp/infinitum-crypto`, branch `feat/inf512-v1`
- Vendored commit: `6d7b7751354059ee594cf3635e9cdf07780da371`
- Date vendored: 2026-12-06
- Copied into `third_party/inf512-v1/`: `src/`, `vectors/inf512-v1.json`, `README.md`, `SECURITY-ENCRYPTION.md`,
  plus `dist/src/` compiled from those exact sources with upstream's tsconfig (NodeNext, tsc 5.9.3).
  (upstream's `android/`, `ios/`, test and package files are not used here; conjure-ru's server-side
  consumer is bash + Node scripts, which run through this same frozen envelope for provisioning only)
- The code is byte-identical to upstream. **Do not edit files here** — fix in infinitum-crypto,
  bump the commit above, re-copy. The vectors are the contract; envelope bytes are frozen.
