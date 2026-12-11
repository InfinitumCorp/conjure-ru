// inf512-v1 tests for conjure-ru: known-answer vectors against the frozen envelope,
// round-trips through scripts/secrets.ts (the repo's real call path), tamper / wrong-key /
// wrong-info negatives, legacy plaintext migration, Node<->WebCrypto parity, and the
// fail-loud behaviour when INF512_MASTER_KEY is absent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as N from "../../third_party/inf512-v1/src/node.ts";
import * as W from "../../third_party/inf512-v1/src/web.ts";
import * as F from "../../third_party/inf512-v1/src/format.ts";
import {
	masterFromEnv, masterToB64, sealFile, openFile, migrateFile,
} from "../../scripts/secrets.ts";

const V = JSON.parse(readFileSync(new URL("../../third_party/inf512-v1/vectors/inf512-v1.json", import.meta.url), "utf8"));
const h = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const x = (b: Uint8Array) => Buffer.from(b).toString("hex");

test("known answers from the shared vectors file (frozen envelope)", () => {
	for (const v of V.sha512) assert.equal(x(N.sha512(h(v.input))), v.digest);
	for (const v of V.hmacSha512) assert.equal(x(N.hmacSha512(h(v.key), h(v.data))), v.mac);
	for (const v of V.hkdfSha512) assert.equal(x(N.hkdfSha512(h(v.master), h(v.salt), v.info, v.length)), v.okm);
	for (const v of V.gcm) {
		assert.equal(
			x(N.sealGcm(h(v.master), v.info, h(v.plaintext), { salt: h(v.salt), nonce: h(v.nonce) })),
			v.envelope,
		);
	}
});

test("XTS vectors (node path): raw blocks, full envelopes, equal halves rejected", () => {
	for (const v of V.xtsRaw) assert.equal(x(N.xtsRaw(h(v.key), h(v.tweak), h(v.plaintext), true)), v.ciphertext);
	for (const v of V.xtsEnvelope) {
		assert.equal(x(N.sealXts(h(v.master), v.info, h(v.plaintext), h(v.tweak), { salt: h(v.salt) })), v.envelope);
	}
	const eq = h(V.negative.xtsEqualHalvesKey);
	assert.throws(() => N.assertXtsHalvesDiffer(eq), F.Inf5Error);
});

test("argon2id vector", async () => {
	for (const v of V.argon2idMaster) {
		assert.equal(
			x(await N.argon2idMaster(h(v.password), h(v.salt), v.info,
				{ memory: v.memoryKiB, passes: v.passes, parallelism: v.parallelism })),
			v.master,
		);
	}
});

test("web vs node GCM parity on the same fixed salt/nonce", async () => {
	for (const v of V.gcm) {
		const w = await W.sealGcm(h(v.master), v.info, h(v.plaintext), { salt: h(v.salt), nonce: h(v.nonce) });
		assert.equal(x(w), v.envelope);
	}
	const m = N.randomMaster();
	const i = F.infoString("conjure-ru", "parity", "p1");
	const pt = new TextEncoder().encode("parity payload");
	const s = N.randomMaster().subarray(0, F.SALT_LEN);
	const n = N.randomMaster().subarray(0, F.GCM_NONCE_LEN);
	assert.equal(x(await W.sealGcm(m, i, pt, { salt: s, nonce: n })), x(N.sealGcm(m, i, pt, { salt: s, nonce: n })));
});

test("round-trip through the repo's call path (secrets.ts)", () => {
	const master = N.randomMaster();
	const pt = new TextEncoder().encode("CONJURE_ACCESS_TOKEN=abc123\nCID_OWNERS=cid_william\n");
	const envBytes = sealFile(master, "conjure-ru", "ops-secrets", "env", pt);
	F.parseHeader(envBytes); // envelope shape
	assert.deepEqual(openFile(master, "conjure-ru", "ops-secrets", "env", envBytes), pt);
});

test("tamper: one flipped ciphertext byte must fail to open", () => {
	const master = N.randomMaster();
	const info = F.infoString("conjure-ru", "ops-secrets", "t");
	const envBytes = N.sealGcm(master, info, new TextEncoder().encode("secret contents"), {});
	const flipAt = F.HEADER_LEN + F.SALT_LEN + F.GCM_NONCE_LEN; // first ciphertext byte
	envBytes[flipAt] ^= 0x01;
	assert.throws(() => N.openGcm(master, info, envBytes), F.Inf5Error);
});

test("tamper: XTS envelope byte flip fails the HMAC layer before decryption", () => {
	const master = N.randomMaster();
	const info = F.infoString("conjure-ru", "files", "blob");
	const tweak = N.tweakFromSector(7n);
	const envBytes = N.sealXts(master, info, new Uint8Array(32).fill(0xab), tweak);
	const flipAt = F.HEADER_LEN + F.SALT_LEN + 16 + 5;
	envBytes[flipAt] ^= 0x80;
	assert.throws(() => N.openXts(master, info, envBytes), F.Inf5Error);
});

test("wrong master key and wrong info string both refuse to open", () => {
	const a = N.randomMaster(), b = N.randomMaster();
	const info = F.infoString("conjure-ru", "ops-secrets", "wk");
	const envBytes = N.sealGcm(a, info, new TextEncoder().encode("x"));
	assert.throws(() => N.openGcm(b, info, envBytes), F.Inf5Error);
	assert.throws(() => N.openGcm(a, F.infoString("conjure-ru", "ops-secrets", "other"), envBytes), F.Inf5Error);
	// the same envelope still opens with its own key+info
	N.openGcm(a, info, envBytes);
});

test("migration: legacy plaintext seals, already-sealed data passes through untouched", () => {
	const master = N.randomMaster();
	const info = F.infoString("conjure-ru", "ops-secrets", "mig");
	const legacy = new TextEncoder().encode("CONJURE_LLM_KEY=old-key-value");
	const sealed = migrateFile(master, "conjure-ru", "ops-secrets", "mig", legacy);
	assert.notDeepEqual(sealed, legacy); // it got sealed
	assert.deepEqual(openFile(master, "conjure-ru", "ops-secrets", "mig", sealed), legacy);
	const again = migrateFile(master, "conjure-ru", "ops-secrets", "mig", sealed);
	assert.equal(again, sealed); // INF5-aware pass-through, no resealing
});

test("master key parsing: hex and base64 accepted, wrong sizes refused", () => {
	const good = N.randomMaster();
	process.env.INF512_MASTER_KEY = masterToB64(good);
	assert.deepEqual(masterFromEnv(), good);
	process.env.INF512_MASTER_KEY = x(good);
	assert.deepEqual(masterFromEnv(), good);
	delete process.env.INF512_MASTER_KEY;
	assert.throws(() => masterFromEnv(undefined), /INF512_MASTER_KEY is not set/);
	assert.throws(() => masterFromEnv("dG9vc2hvcnQ="), /must decode to 64 bytes/);
	assert.throws(() => masterFromEnv("zz-not-valid-b64!"), /malformed|decode/);
});
