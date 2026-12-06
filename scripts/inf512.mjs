#!/usr/bin/env node
// inf512-v1 CLI for conjure-ru's secrets file. Thin driver over the vendored, unmodified reference
// library in third_party/inf512-v1 (envelope contract lives there; see third_party/UPSTREAM.md).
//
// Operations (used by scripts/inf512.sh; see that file for the env vars these read):
//   probe-file <f>        exit 0 if f starts with a valid INF5 header
//   seal-file <in>        rewrite <in> in place as an INF5 GCM envelope
//   open-file <in> <out>  decrypt INF5 envelope <in> to <out>
//   open-to-stdout <f>    decrypt to stdout; a plaintext (non-INF5) file passes through unchanged
//
// The master key arrives as INF512_MASTER_KEY_HEX (hex). Missing key fails loudly. The info string
// binds product and purpose: inf512-v1|conjure-ru|secrets|env.
import * as F from "../third_party/inf512-v1/dist/src/format.js";
import { openGcm, sealGcm } from "../third_party/inf512-v1/dist/src/node.js";
import { readFileSync, writeFileSync } from "node:fs";

const INFO = process.env.INF512_INFO ?? "inf512-v1|conjure-ru|secrets|env";

function masterHex() {
  const hex = process.env.INF512_MASTER_KEY_HEX;
  if (!hex || !/^[0-9a-fA-F]{128}$/.test(hex)) {
    console.error("inf512: INF512_MASTER_KEY_HEX missing or not 64 bytes of hex");
    process.exit(1);
  }
  return Uint8Array.from(hex.match(/../g).map((c) => parseInt(c, 16)));
}

const fail = (e) => { console.error(`inf512: ${e.message}`); process.exit(1); };

function sealed(buf) {
  try {
    // Fresh random salt+nonce per envelope: every write gets its own HKDF subkey and nonce.
    return sealGcm(masterHex(), INFO, buf);
  } catch (e) { fail(e); }
}

function opened(env) {
  try {
    return openGcm(masterHex(), INFO, env);
  } catch (e) {
    fail(new Error(`${INFO}: ${e.message}`));
  }
}

// Op from INF512_OP (how scripts/inf512.sh calls us) or argv ("node inf512.mjs seal-file f").
// INF512_OP wins: when the shell helper drives us, argv[2] is already a file path.
const op = process.env.INF512_OP ?? process.argv[2];
const rest = process.env.INF512_OP ? process.argv.slice(2) : process.argv.slice(3);

try {
  switch (op) {
    case "probe-file": {
      const b = readFileSync(rest[0]);
      try { F.parseHeader(b); process.exit(0); } catch { process.exit(2); }
      break;
    }
    case "seal-file": {
      const raw = readFileSync(rest[0]);
      let alreadyInf5 = false;
      try { F.parseHeader(raw); alreadyInf5 = true; } catch { /* legacy plaintext */ }
      // migrateToGcm semantics: valid INF5 passes through, plaintext gets sealed now.
      const out = alreadyInf5 ? raw : sealed(raw);
      writeFileSync(rest[0], out);
      break;
    }
    case "open-file": {
      writeFileSync(rest[1], opened(readFileSync(rest[0])));
      break;
    }
    case "open-to-stdout": {
      const raw = readFileSync(rest[0]);
      let isInf5 = false;
      try { F.parseHeader(raw); isInf5 = true; } catch { /* plaintext passthrough */ }
      process.stdout.write(isInf5 ? Buffer.from(opened(raw)) : Buffer.from(raw));
      break;
    }
    default:
      console.error("usage: inf512.mjs probe-file|seal-file|open-file|open-to-stdout ...");
      process.exit(64);
  }
} catch (e) {
  fail(e);
}
