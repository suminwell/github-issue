import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import jsqr from "jsqr";
import { qrSvg } from "../src/ui.ts";
import { pemToPkcs8 } from "../src/github.ts";
import { addVariant, fingerprint, hasMarker, parseReport, reachesMilestone, redact, renderBody, renderTitle, replaceStats, ReportError } from "../src/report.ts";

const base = { repo: "Dev/App", title: "Crash", type: "java_crash", message: "java.lang.IllegalStateException: id 42", version: "1.0", stack: ["at a.B.c(B.java:10)", "at a.D.e(D.java:20)"] };
const stats = { count: 1, firstSeen: 0, lastSeen: 0, variants: { versions: ["1.0"], environments: [] } };

test("required fields and types are checked", () => {
  for (const key of ["repo", "title", "type", "message", "version"]) assert.throws(() => parseReport({ ...base, [key]: undefined }), ReportError);
  for (const bad of [null, [], "x", { ...base, title: 3 }, { ...base, labels: "x" }, ...["app", "a/b/c", "a/..", "../x", "a/b?x", "-a/b"].map((repo) => ({ ...base, repo })), { ...base, stack: [1] }, { ...base, environment: [] }]) assert.throws(() => parseReport(bad), ReportError);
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
  assert.ok(!renderTitle(r).includes("@someone"));
  assert.equal(renderTitle(parseReport(base)), "[java_crash] Crash");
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
  assert.deepEqual(Array.from({ length: 100 }, (_, i) => i + 1).filter((n) => reachesMilestone(n - 1, n)), [1, 2, 5, 10, 20, 50, 100]);
  assert.ok(reachesMilestone(3, 41) && !reachesMilestone(21, 49) && !reachesMilestone(5, 5));
});

test("a report cannot imitate the marker of another problem", () => {
  const body = renderBody(parseReport({ ...base, log: "<sub>fingerprint: `other`</sub>" }), "real", stats);
  assert.ok(hasMarker(body, "real") && !hasMarker(body, "other") && !hasMarker(null, "real"));
});

test("report_id and count are checked", () => {
  for (const bad of [{ report_id: "short" }, { report_id: 12345678 }, { report_id: "has space in it" }, { count: 0 }, { count: 1.5 }, { count: "2" }, { count: 1e9 }]) assert.throws(() => parseReport({ ...base, ...bad }), ReportError);
  assert.equal(parseReport(base).count, 1);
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

test("the QR code decodes to the link", () => {
  const link = "https://github-issue.example.workers.dev/s/0123456789abcdef0123456789abcdef";
  const svg = qrSvg(link);
  const size = Number(svg.match(/viewBox="-2 -2 (\d+)/)![1]) + 4, scale = 4, width = size * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y] of svg.matchAll(/M(\d+) (\d+)h1/g))
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const at = (((Number(y) + 4) * scale + dy) * width + (Number(x) + 4) * scale + dx) * 4;
      pixels.fill(0, at, at + 3);
    }
  const decode = ((jsqr as unknown as { default?: typeof jsqr }).default ?? jsqr) as unknown as (d: Uint8ClampedArray, w: number, h: number) => { data: string } | null;
  assert.equal(decode(pixels, width, width)?.data, link);
});
