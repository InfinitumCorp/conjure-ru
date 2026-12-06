// CLI + bash-harness tests: the scripts operators actually run. Covers round-trip through
// scripts/secrets.ts and scripts/seal-env.sh, tamper rejection, and fail-loud without a key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

const ROOT = join(dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..", "..");
const NODE = process.execPath;
// 64 deterministic test bytes as base64 (never a real key — generated keys come from `genkey`).
const TEST_KEY = Buffer.from(new Uint8Array(64).map((_, i) => i)).toString("base64");

function run(args: string[], env?: Record<string, string>) {
	return spawnSync(NODE, ["scripts/secrets.ts", ...args], {
		cwd: ROOT,
		encoding: "utf8",
		env: { ...process.env, INF512_MASTER_KEY: TEST_KEY, ...env },
	});
}

test("cli: seal then open restores plaintext; verify passes; no key fails loudly", () => {
	const d = mkdtempSync(join(tmpdir(), "inf512-cli-"));
	try {
		const secret = join(d, "env");
		writeFileSync(secret, "CONJURE_ACCESS_TOKEN=abc\n# owner cid_william\n");
		const out = join(d, "env.inf5");

		let r = run(["seal", secret, out, "conjure-ru", "ops-secrets", "env"]);
		assert.equal(r.status, 0, r.stderr);
		assert.equal(existsSync(out), true);
		// envelope on disk is not plaintext
		assert.equal(readFileSync(out).includes("CONJURE_ACCESS_TOKEN"), false);

		r = run(["verify", out, "conjure-ru", "ops-secrets", "env"]);
		assert.equal(r.status, 0, r.stderr);

		const restored = join(d, "env.restored");
		r = run(["open", out, restored, "conjure-ru", "ops-secrets", "env"]);
		assert.equal(r.status, 0, r.stderr);
		assert.equal(readFileSync(restored, "utf8"), "CONJURE_ACCESS_TOKEN=abc\n# owner cid_william\n");
	} finally {
		rmSync(d, { recursive: true, force: true });
	}
});

test("cli: tampered envelope file refuses to open with non-zero exit", () => {
	const d = mkdtempSync(join(tmpdir(), "inf512-tamper-"));
	try {
		const secret = join(d, "s"); writeFileSync(secret, "top secret");
		const out = join(d, "s.inf5");
		assert.equal(run(["seal", secret, out, "c", "p", "i"]).status, 0);
		const bytes = readFileSync(out);
		bytes[8 + 32 + 12] ^= 0x01; // first ciphertext byte
		writeFileSync(out, bytes);
		const r = run(["open", out, join(d, "restored"), "c", "p", "i"]);
		assert.notEqual(r.status, 0);
		assert.match(r.stderr, /authentication failed|Inf5Error|Error/s);
	} finally {
		rmSync(d, { recursive: true, force: true });
	}
});

test("cli: wrong info (product/purpose/id) refuses to open", () => {
	const d = mkdtempSync(join(tmpdir(), "inf512-info-"));
	try {
		const secret = join(d, "s"); writeFileSync(secret, "x");
		const out = join(d, "s.inf5");
		assert.equal(run(["seal", secret, out, "product-a", "p", "id-1"]).status, 0);
		assert.notEqual(run(["open", out, join(d, "o"), "product-b", "p", "id-1"]).status, 0);
		assert.notEqual(run(["open", out, join(d, "o"), "product-a", "other-purpose", "id-1"]).status, 0);
		assert.equal(run(["open", out, join(d, "o"), "product-a", "p", "id-1"]).status, 0); // right one still works
	} finally {
		rmSync(d, { recursive: true, force: true });
	}
});

test("no master key: every subcommand exits non-zero with a clear message (fail loud)", () => {
	for (const args of [
		["seal", "/dev/null", "/dev/null.out", "c", "p", "i"],
		["open", "/dev/null", "/dev/null.out", "c", "p", "i"],
	]) {
		const r = spawnSync(NODE, ["scripts/secrets.ts", ...args], {
			cwd: ROOT, encoding: "utf8",
			env: { ...process.env, INF512_MASTER_KEY: "" },
		});
		assert.notEqual(r.status, 0);
		assert.match(r.stderr, /INF512_MASTER_KEY is not set/);
	}
});

test("bash harness seal-env.sh: round-trip and fail-loud without INF512_MASTER_KEY", () => {
	if (process.platform === "win32" && !existsSync("C:/Program Files/Git/bin/bash.exe") && !process.env.SHELL) {
		return; // bash unavailable; CI runs this on Linux
	}
	const d = mkdtempSync(join(tmpdir(), "inf512-sh-"));
	try {
		const secret = join(d, "env"); writeFileSync(secret, "CID_OWNERS=cid_william\n");
		const box = join(d, "env.inf5");
		const keyB64 = Buffer.from(new Uint8Array(64).map((_, i) => i)).toString("base64");
		const shR = (env: Record<string, string>, ...a: string[]) =>
			spawnSync(process.env.SHELL ?? "bash", ["scripts/seal-env.sh", ...a], {
				cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env },
			});
		let r = shR({ INF512_MASTER_KEY: keyB64 }, "seal", secret, box);
		assert.equal(r.status, 0, r.stderr);
		assert.equal(readFileSync(box).includes("cid_william"), false);
		r = shR({ INF512_MASTER_KEY: keyB64 }, "open", box, join(d, "back"));
		assert.equal(r.status, 0, r.stderr);
		assert.equal(readFileSync(join(d, "back"), "utf8"), "CID_OWNERS=cid_william\n");
		r = shR({ INF512_MASTER_KEY: "" }, "seal", secret, box);
		assert.notEqual(r.status, 0);
		assert.match(r.stderr, /INF512_MASTER_KEY is not set/);
	} finally {
		rmSync(d, { recursive: true, force: true });
	}
});
