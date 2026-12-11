# Vendored upstream code

## `inf512-v1/` — InfinitumCorp/infinitum-crypto @ 6d7b7751354059ee594cf3635e9cdf07780da371
(branch `feat/inf512-v1`, vendored 2026-12-06)

- Copied byte-identical: `src/`, `vectors/inf512-v1.json`, `SECURITY-ENCRYPTION.md`.
  `README.md` (upstream) and `README-upstream.md` (a copy of the same file) both ship so either
  name resolves; upstream `android/`, `ios/` and packaging files are not used here.
- `dist/src/` is compiled from those exact sources with upstream's tsconfig (NodeNext, tsc 5.9.3).
- `.js` files alongside the `.ts` sources (`format.js` etc.) are one-line re-export shims added in
  this repo, NOT upstream code: they let Node's TypeScript type stripping resolve the vendored
  `"./format.js"`-style relative specifiers at runtime without building or editing anything.
- The envelope format and vectors are frozen. Do not edit files here — fix in infinitum-crypto,
  bump the commit above, re-copy.
