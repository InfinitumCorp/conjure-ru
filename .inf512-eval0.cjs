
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
});
