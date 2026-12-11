// inf512-v1 at-rest encryption for conjure-ru's operational secrets.
//
// What this repo itself persists outside git: /etc/conjure/env (the server's root-only
// settings file), backups and any other secrets files that land on disk. This module seals
// such artifacts with inf512-v1 (512-bit key material: AES-256-GCM under HKDF-SHA-512, per
// third_party/inf512-v1). The Russian server keeps its live env in plaintext — systemd reads
// it with root rights; a ciphertext it cannot read would break boot. Sealed copies are for
// archives, transfer between machines, and operator-held backups of secrets files.
//
// Fail-loud: every command requires INF512_MASTER_KEY (64 bytes hex or base64) and exits
// non-zero without one. There is deliberately no plaintext fallback here — an unencrypted
// "sealed" backup is worse than no backup. Plaintext fallback exists only for hosts that
// already refuse to run without their secrets.
//
// CLI:
//   node scripts/secrets.ts seal <file> <out> <product> <purpose> <id>   # create .inf5 envelope
//   node scripts/secrets.ts open <out/file.inf5> <file> <product> <purpose> <id>
//   node scripts/secrets.ts migrate <file> <product> <purpose> <id>      # legacy plaintext -> sealed, only if not already INF5
//   node scripts/secrets.ts verify <file.inf5> <product> <purpose> <id>  # round-trip check, prints nothing on success

import * as F from "../third_party/inf512-v1/src/format.ts";
import { sealGcm, openGcm, migrateToGcm, randomMaster } from "../third_party/inf512-v1/src/node.ts";
import { readFileSync, writeFileSync, statSync } from "node:fs";

export function masterFromEnv(env: string | undefined = process.env.INF512_MASTER_KEY): Uint8Array {
	if (env === undefined || env.length === 0) {
		throw new Error(
			"INF512_MASTER_KEY is not set; refusing to touch secret material without it. " +
			"Generate one with: node -e 'import(\"./scripts/secrets.ts\").then(m => console.log(m.masterToB64(m.randomMaster())))'",
		);
	}
	let raw: Uint8Array;
	try {
		raw = /^[0-9a-fA-F]{128}$/.test(env)
			? new Uint8Array(Buffer.from(env, "hex"))
			: new Uint8Array(Buffer.from(env.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
	} catch {
		throw new Error("INF512_MASTER_KEY is malformed: expected 64 bytes as hex or base64");
	}
	if (raw.length !== F.MASTER_LEN) {
		throw new Error(`INF512_MASTER_KEY must decode to ${F.MASTER_LEN} bytes, got ${raw.length}`);
	}
	return raw;
}

export const masterToB64 = (m: Uint8Array): string => Buffer.from(m).toString("base64");

/** Seals file bytes into an INF5 GCM envelope bound to product|purpose|id. */
export function sealFile(master: Uint8Array, product: string, purpose: string, id: string, pt: Uint8Array): Uint8Array {
	return sealGcm(master, F.infoString(product, purpose, id), pt);
}

/** Opens an INF5 envelope; throws Inf5Error on tamper or wrong key/info. */
export function openFile(master: Uint8Array, product: string, purpose: string, id: string, env_: Uint8Array): Uint8Array {
	return openGcm(master, F.infoString(product, purpose, id), env_);
}

/**
 * Migration helper: passes data through unchanged if it already carries a valid INF5 header,
 * seals it otherwise. Only call on data you know is legacy plaintext (see upstream README).
 */
export function migrateFile(master: Uint8Array, product: string, purpose: string, id: string, data: Uint8Array): Uint8Array {
	return migrateToGcm(master, F.infoString(product, purpose, id), data);
}

const help = (): never => {
	process.stderr.write([
		"usage: node scripts/secrets.ts <command> ...",
		"",
		"commands:",
		"  seal    <plaintext-file> <envelope-out> <product> <purpose> <id>",
		"  open    <envelope> <plaintext-out> <product> <purpose> <id>",
		"  migrate <file> <product> <purpose> <id>      # in place; skips files already INF5",
		"  verify  <envelope> <product> <purpose> <id>  # round-trip check against itself",
		"  genkey                                        # prints a fresh base64 master key",
		"",
		"Requires INF512_MASTER_KEY (except genkey); fails loudly without it.",
	].join("\n") + "\n");
	process.exit(2);
};

function main(argv: string[]): void {
	const [cmd, ...rest] = argv;
	switch (cmd) {
		case "genkey": {
			console.log(masterToB64(randomMaster()));
			return;
		}
		case "seal": {
			if (rest.length !== 5) help();
			const [inp, outp, product, purpose, id] = rest;
			const envBytes = sealFile(masterFromEnv(), product, purpose, id, new Uint8Array(readFileSync(inp)));
			writeFileSync(outp, envBytes);
			return;
		}
		case "open": {
			if (rest.length !== 5) help();
			const [envp, outp, product, purpose, id] = rest;
			const pt = openFile(masterFromEnv(), product, purpose, id, new Uint8Array(readFileSync(envp)));
			writeFileSync(outp, pt, { mode: 0o600 });
			return;
		}
		case "migrate": {
			if (rest.length !== 4) help();
			const [file, product, purpose, id] = rest;
			const data = readFileSync(file);
			const mode = statSync(file).mode & 0o777;
			const wasInf5 = (() => { try { F.parseHeader(new Uint8Array(data)); return true; } catch { return false; } })();
			const sealed = migrateFile(masterFromEnv(), product, purpose, id, new Uint8Array(data));
			if (!wasInf5) writeFileSync(file, sealed, { mode });
			return;
		}
		case "verify": {
			if (rest.length !== 4) help();
			const [envp, product, purpose, id] = rest;
			const envBytes = new Uint8Array(readFileSync(envp));
			F.parseHeader(envBytes); // must be a well-formed envelope
			const pt = openFile(masterFromEnv(), product, purpose, id, envBytes); // throws on tamper/wrong key
			if (!(pt instanceof Uint8Array)) throw new Error("round-trip produced non-bytes");
			return;
		}
		default:
			help();
	}
}

// Executed directly (`node scripts/secrets.ts ...`), not when imported by tests:
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() ?? "")) {
	main(process.argv.slice(2));
}
