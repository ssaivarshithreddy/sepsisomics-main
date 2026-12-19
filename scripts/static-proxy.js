import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".json": "application/json",
};

export function startStaticProxyServer(staticDir, port, apiTargetUrl) {
  const target = new URL(apiTargetUrl);

  const server = http.createServer((req, res) => {
    const reqUrl = req.url || "/";
    if (reqUrl.startsWith("/api/") || reqUrl === "/health") {
      const proxyReq = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: reqUrl,
          method: req.method,
          headers: req.headers,
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 500, proxyRes.headers);
          proxyRes.pipe(res);
        },
      );
      proxyReq.on("error", (err) => {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: false, error: { code: "proxy_error", message: err.message } }));
      });
      req.pipe(proxyReq);
      return;
    }

    const urlPath = reqUrl.split("?")[0];
    let filePath = path.join(staticDir, urlPath === "/" ? "index.html" : urlPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(staticDir, "index.html");
    }
    const ext = path.extname(filePath).toLowerCase();
    if (ext === ".html") {
      let html = fs.readFileSync(filePath, "utf8");
      html = html.replace(
        "<head>",
        '<head><script>window.__SEPSIOMICS_API_URL__="/api/v1";</script>',
      );
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
