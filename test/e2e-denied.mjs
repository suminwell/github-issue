import assert from "node:assert/strict";
import { test } from "node:test";
import { approve, openSite, poll, startDev } from "../scripts/dev-mock.mjs";

test("with a list of logins, others are refused", async () => {
  const dev = await startDev({ port: 18789, githubPort: 18790, quiet: true, allowed: "somebody-else" });
  try {
    const { browser, link } = await openSite(dev.origin);
    assert.equal((await approve(dev.origin, link)).status, 403);
    assert.equal((await poll(dev.origin, browser)).ok, false);
  } finally { await dev.close(); }
});
