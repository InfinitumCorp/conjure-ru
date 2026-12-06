#!/usr/bin/env node
// Boot-time unlock for conjure.service's ExecStartPre: decrypt /etc/conjure/env (inf512-v1 GCM
// envelope) into the unit's tmpfs RuntimeDirectory so systemd can EnvironmentFile= it. Runs as
// root before dropping to User=conjure. A plaintext (pre-inf512) file passes through unchanged,
// which keeps servers that predate sealing bootable; a broken envelope or wrong key stops the
// unit loudly instead of starting with half a secret.
//
// Inputs via env: INF512_ENV_IN (default /etc/conjure/env), INF512_ENV_OUT (default /run/conjure/env),
// INF512_MASTER_KEY_HEX — 64 bytes of hex, normally injected from /etc/conjure/master-key by ExecStartPre.
import { openGcm } from "../third_party/inf512-v1/dist/src/node.js";
import { parseHeader, Inf5Error } from "../third_party/inf512-v1/dist/src/format.js";
import { readFileSync, writeFileSync, chmodSync } from "node:fs";

const INFO = "inf512-v1|conjure-ru|secrets|env";
const die = (m) => { console.error(`inf512-unlock: ${m}`); process.exit(1); };

const hex = process.env.INF512_MASTER_KEY_HEX;
if (!hex || !/^[0-9a-fA-F]{128}$/.test(hex)) die("INF512_MASTER_KEY_HEX missing or not 64 bytes of hex");
const master = Uint8Array.from(hex.match(/../g).map((c) => parseInt(c, 16)));

const envIn = process.env.INF512_ENV_IN ?? "/etc/conjure/env";
const envOut = process.env.INF512_ENV_OUT ?? "/run/conjure/env";

const raw = readFileSync(envIn);
let pt;
if (raw.length >= 8 && raw.subarray(0, 4).toString("latin1") === "INF5") {
  try {
    parseHeader(raw);
    pt = Buffer.from(openGcm(master, INFO, new Uint8Array(raw.buffer, raw.byteOffset, raw.length)));
  } catch (e) {
    die(e instanceof Inf5Error ? `${envIn}: ${e.message}` : `decrypting ${envIn} failed`);
  }
} else {
  pt = raw; // legacy plaintext secrets file; nothing to unlock
}
writeFileSync(envOut, pt);
chmodSync(envOut, 0o600);
