import assert from "node:assert/strict";
import { test } from "node:test";
import { login, startDev } from "../scripts/dev-mock.mjs";

test("a login outside the list is refused", async () => {
  const dev = await startDev({ port: 18789, githubPort: 18790, quiet: true, allowed: "somebody-else" });
  try {
    const res = await login(dev.origin);
    assert.equal(res.status, 403);
    assert.equal(res.headers.getSetCookie().length, 0);
  } finally { await dev.close(); }
});
