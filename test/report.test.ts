import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { pemToPkcs8 } from "../src/github.ts";
import { addVariant, fingerprint, isMilestone, parseReport, redact, renderBody, renderTitle, replaceStats, ReportError } from "../src/report.ts";

const base = { title: "Crash", type: "java_crash", message: "java.lang.IllegalStateException: id 42", version: "1.0", stack: ["at a.B.c(B.java:10)", "at a.D.e(D.java:20)"] };
const stats = { count: 1, firstSeen: 0, lastSeen: 0, variants: { versions: ["1.0"], environments: [] } };

test("required fields and types are checked", () => {
  for (const key of ["title", "type", "message", "version"]) assert.throws(() => parseReport({ ...base, [key]: undefined }), ReportError);
  for (const bad of [null, [], "x", { ...base, title: 3 }, { ...base, stack: [1] }, { ...base, environment: [] }]) assert.throws(() => parseReport(bad), ReportError);
});

test("secrets and personal data are redacted", () => {
  const out = redact("mail a.b@example.com tel 13812345678 imei 490154203237518 Authorization: Bearer abcdefghijkl password=hunter22 ghp_abcdefghijklmnopqrstuv");
  for (const leak of ["example.com", "13812345678", "490154203237518", "abcdefghijkl", "hunter22", "ghp_"]) assert.ok(!out.includes(leak), leak);
  assert.equal(redact("at a.B.c(B.java:1234) 0x7ffe1234 build 20261222"), "at a.B.c(B.java:1234) 0x7ffe1234 build 20261222");
  const r = parseReport({ ...base, context: { token: "abc", screen: "home" }, stack: "login a@b.com" });
  assert.deepEqual(r.context, { token: "[redacted]", screen: "home" });
  assert.equal(r.stack, "login [email]");
});

test("the same bug keeps its fingerprint, another bug does not", async () => {
  const fp = (o: object) => fingerprint(parseReport({ ...base, ...o }));
  const a = await fp({});
  assert.equal(a, await fp({ version: "2.0", message: "java.lang.IllegalStateException: id 77", stack: ["at a.B.c(B.java:99)", "at a.D.e(D.java:21)"], environment: { model: "other" } }));
  assert.notEqual(a, await fp({ stack: ["at a.X.y(X.java:10)"] }));
  assert.notEqual(a, await fp({ type: "anr" }));
  assert.equal(await fp({ fingerprint: "k" }), await fp({ fingerprint: "k", type: "anr", stack: "" }));
  assert.notEqual(await fp({ stack: "", message: "cannot open file" }), await fp({ stack: "", message: "network lost" }));
});

test("report content cannot break out of its block or ping people", () => {
  const r = parseReport({ ...base, title: "hi @someone", message: "x\n```\n# injected @team\n````\n" });
  const body = renderBody(r, "fp", stats);
  assert.ok(body.includes("`````text\n"));
  assert.ok(!renderTitle("{title}", r).includes("@someone"));
  assert.equal(renderTitle("[{type}] {title}", parseReport(base)), "[java_crash] Crash");
});

test("statistics are replaced and the rest of the issue is kept", () => {
  const body = renderBody(parseReport(base), "fp", stats) + "\n\nnote added by hand";
  const next = replaceStats(body, { ...stats, count: 50 });
  assert.ok(next.includes("**50**") && !next.includes("**1**") && next.endsWith("note added by hand"));
  assert.equal(next.split("github-issue:stats:start").length, 2);
});

test("new versions and environments are tracked", () => {
  const r = parseReport({ ...base, environment: { model: "A" } });
  const first = addVariant({ versions: [], environments: [] }, r);
  assert.ok(first.newVersion && first.changed);
  assert.ok(!addVariant(first.variants, r).changed);
  const other = addVariant(first.variants, parseReport({ ...base, environment: { model: "B" } }));
  assert.ok(other.changed && !other.newVersion);
});

test("milestones", () => {
  assert.deepEqual(Array.from({ length: 100 }, (_, i) => i + 1).filter(isMilestone), [1, 2, 5, 10, 20, 50, 100]);
});

test("PKCS#1 keys from GitHub are wrapped correctly", () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const expected = privateKey.export({ type: "pkcs8", format: "der" });
  for (const type of ["pkcs1", "pkcs8"] as const) {
    const pem = privateKey.export({ type, format: "pem" }) as string;
    assert.deepEqual(Buffer.from(pemToPkcs8(pem)), expected);
    assert.deepEqual(Buffer.from(pemToPkcs8(pem.replaceAll("\n", "\\n"))), expected);
  }
});
