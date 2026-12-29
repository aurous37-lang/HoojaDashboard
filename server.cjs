#!/usr/bin/env node
/**
 * Hooja Community Portfolio & P&L Dashboard — Lightweight Local Server
 * Zero external npm dependencies (uses Node.js built-in http/fs/path).
 *
 * Features:
 *  - Serves static dashboard files on 127.0.0.1:<PORT> (default 18790)
 *  - Exposes POST /api/local-rpc -> CORS-free proxy to LOCAL_RPC_TARGET (e.g., local Robinhood Chain Nitro node)
 *  - Exposes GET /api/health -> lets the frontend auto-detect if a local node proxy is active
 *  - Exposes GET /api/opensea-stats -> optional CORS-safe relay when user supplies their own OpenSea API key via header
 */

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");

// Load optional .env in repo root if present (without overriding existing process.env)
const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (!(k in process.env)) process.env[k] = v;
    }
  }
}

const PORT = Number(process.env.PORT || 18790);
const HOST = process.env.HOST || "127.0.0.1";
const LOCAL_RPC_TARGET = process.env.LOCAL_RPC_TARGET || "http://127.0.0.1:8547";
const PUBLIC_HISTORY_RPC = process.env.PUBLIC_HISTORY_RPC || "https://rpc.mainnet.chain.robinhood.com";
const LAUNCH_WALLET = (process.env.LAUNCH_WALLET || "").trim() || null;
const PARTNER_WALLET = (process.env.PARTNER_WALLET || "").trim() || null;
const PARTNER_LABEL = (process.env.PARTNER_LABEL || "").trim() || "Partner Maker";
const ROOT = __dirname;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-API-KEY");
}

function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error("Payload too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function probeLocalRpc(timeoutMs = 2000) {
  return new Promise((resolve) => {
    try {
      const target = new URL(LOCAL_RPC_TARGET);
      const mod = target.protocol === "https:" ? https : http;
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] });
      const req = mod.request(
        {
          hostname: target.hostname,
          port: target.port || (target.protocol === "https:" ? 443 : 80),
          path: target.pathname + target.search,
          method: "POST",
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
          timeout: timeoutMs,
        },
        (res) => {
          let data = "";
          res.on("data", (d) => (data += d));
          res.on("end", () => {
            try {
              const j = JSON.parse(data);
              resolve({ reachable: Boolean(j.result), chainId: j.result ? parseInt(j.result, 16) : null });
            } catch {
              resolve({ reachable: false, chainId: null });
            }
          });
        }
      );
      req.on("error", () => resolve({ reachable: false, chainId: null }));
      req.on("timeout", () => {
        req.destroy();
        resolve({ reachable: false, chainId: null });
      });
      req.write(body);
      req.end();
    } catch {
      resolve({ reachable: false, chainId: null });
    }
  });
}

function proxyRpcUrl(targetUrl, reqBody, res) {
  let target;
  try {
    target = new URL(targetUrl);
  } catch {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Invalid RPC target URL" }));
    return;
  }
  const mod = target.protocol === "https:" ? https : http;
  const up = mod.request(
    {
      hostname: target.hostname,
      port: target.port || (target.protocol === "https:" ? 443 : 80),
      path: target.pathname + target.search,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": reqBody.length,
        "User-Agent": "HoojaCommunityDashboard/1.0",
      },
      timeout: 30000,
    },
    (upRes) => {
      res.writeHead(upRes.statusCode || 200, { "Content-Type": "application/json" });
      upRes.pipe(res);
    }
  );
  up.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: -32000, message: `RPC unreachable: ${err.message}` } }));
    }
  });
  up.on("timeout", () => {
    up.destroy();
    if (!res.headersSent) {
      res.writeHead(504, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: -32002, message: "RPC request timed out" } }));
    }
  });
  up.write(reqBody);
  up.end();
}

function proxyOpenSeaStats(apiKey, res) {
  if (!apiKey || apiKey.length < 8) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Missing X-API-KEY header" }));
    return;
  }
  const up = https.request(
    {
      hostname: "api.opensea.io",
      path: "/api/v2/collections/hooja/stats",
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-API-KEY": apiKey,
        "User-Agent": "HoojaCommunityDashboard/1.0",
      },
      timeout: 10000,
    },
    (upRes) => {
      res.writeHead(upRes.statusCode || 200, { "Content-Type": "application/json" });
      upRes.pipe(res);
    }
  );
  up.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
  });
  up.end();
}

const server = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = decodeURIComponent(reqUrl.pathname);

  if ((pathname === "/api/health" || pathname === "/api/config") && req.method === "GET") {
    const probe = await probeLocalRpc();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        localRpc: probe.reachable,
        chainId: probe.chainId,
        launchWallet: LAUNCH_WALLET,
        partnerWallet: PARTNER_WALLET,
        partnerLabel: PARTNER_LABEL,
      })
    );
    return;
  }

  if (pathname === "/api/local-rpc" && req.method === "POST") {
    try {
      const body = await readBody(req);
      proxyRpcUrl(LOCAL_RPC_TARGET, body, res);
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (pathname === "/api/public-rpc" && req.method === "POST") {
    try {
      const body = await readBody(req);
      proxyRpcUrl(PUBLIC_HISTORY_RPC, body, res);
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (pathname === "/api/opensea-stats" && req.method === "GET") {
    const key = req.headers["x-api-key"] || "";
    proxyOpenSeaStats(String(key), res);
    return;
  }

  // Static files (prevent path traversal & block hidden dotfiles / .cmd / .cjs)
  let rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const resolved = path.resolve(ROOT, rel);
  if (!resolved.startsWith(ROOT)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  const base = path.basename(resolved);
  if (base.startsWith(".") || /\.(cjs|cmd|bat|ps1|env)$/i.test(base)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.stat(resolved, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const mime = MIME[ext] || "application/octet-stream";
    const cache = /\.(webp|png|jpg|jpeg|svg|woff2)$/i.test(ext) ? "public, max-age=86400" : "no-cache";
    res.writeHead(200, { "Content-Type": mime, "Cache-Control": cache });
    fs.createReadStream(resolved).pipe(res);
  });
});

server.listen(PORT, HOST, async () => {
  const probe = await probeLocalRpc();
  console.log(`\n  HOOJA COMMUNITY DASHBOARD`);
  console.log(`  URL:       http://${HOST}:${PORT}`);
  console.log(`  Local RPC: ${probe.reachable ? `CONNECTED (chainId ${probe.chainId})` : "not detected (using public RPCs in browser)"}`);
  console.log(`  Press Ctrl+C to stop.\n`);
});
