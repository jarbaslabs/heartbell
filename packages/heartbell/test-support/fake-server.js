import http from "node:http";

/** A local stand-in for Heartbell's ping endpoint that records requests. */
export async function fakeServer(handler = () => 200) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const r = { method: req.method, path: req.url, body, headers: req.headers };
      requests.push(r);
      const status = handler(r, requests.length);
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
    uuid,
    requests,
    close: () => new Promise((r) => server.close(r)),
  };
}
