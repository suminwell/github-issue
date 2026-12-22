// Receives reports on *.pages.dev, because *.workers.dev is blocked in mainland China, and hands them to the
// github-issue Worker inside Cloudflare. The website itself stays on the Worker's own address.
export default {
  fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith("/r/") || pathname === "/healthz") return env.SERVICE.fetch(req);
    return Response.json({ error: "only reports are accepted here" }, { status: 404 });
  },
};
