import http from "node:http";

/**
 * A local stand-in for Heartbell (ping endpoint and API) that records requests.
 * `handler(req, n)` returns a status code, or `{ status, json, headers }` for API replies.
 */
export async function fakeServer(handler = () => 200) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const r = { method: req.method, path: req.url, body, headers: req.headers };
      requests.push(r);
      const out = handler(r, requests.length);
      if (typeof out === "object" && out) {
        res.statusCode = out.status ?? 200;
        for (const [k, v] of Object.entries(out.headers ?? {})) res.setHeader(k, v);
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify(out.json ?? {}));
        return;
      }
      const status = out;
      res.statusCode = status;
      if (status === 429) res.setHeader("retry-after", "0");
      res.end(status === 200 ? "OK" : "no");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const uuid = "0f9a1b2c-3d4e-4f50-8a6b-7c8d9e0f1a2b";
  return {
    url: `http://127.0.0.1:${port}/p/${uuid}`,
    base: `http://127.0.0.1:${port}`,
    uuid,
    requests,
    close: () => new Promise((r) => server.close(r)),
  };
}
