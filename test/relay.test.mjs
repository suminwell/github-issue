import assert from "node:assert/strict";
import test from "node:test";
import relay from "../pages/public/_worker.js";

const env = { SERVICE: { fetch: async (req) => Response.json({ url: req.url, method: req.method, ip: req.headers.get("cf-connecting-ip"), body: await req.text() }, { status: 201, headers: { "retry-after": "9" } }) } };

test("reports pass through unchanged", async () => {
  const res = await relay.fetch(new Request("https://x.pages.dev/r/u_0123456789", { method: "POST", body: "{}", headers: { "cf-connecting-ip": "1.2.3.4" } }), env);
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("retry-after"), "9");
  assert.deepEqual(await res.json(), { url: "https://x.pages.dev/r/u_0123456789", method: "POST", ip: "1.2.3.4", body: "{}" });
});

test("the website is not served", async () => {
  for (const path of ["/", "/callback", "/s/abc", "/rotate"]) assert.equal((await relay.fetch(new Request(`https://x.pages.dev${path}`), env)).status, 404);
});
