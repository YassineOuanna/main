import http from "node:http";
import os from "node:os";
import dns from "node:dns/promises";
import fs from "node:fs";

// ─── Config ────────────────────────────────────────────────────────
const PORT = process.env.PORT || 8080;
const HOST = process.env.HOST || "0.0.0.0";
const LOG_FILE = "request-log.jsonl";

// ─── Logger ────────────────────────────────────────────────────────
function logToFile(data) {
  const line = JSON.stringify(data) + "\n";
  fs.appendFileSync(LOG_FILE, line);
  process.stdout.write(line); // also visible in Railway's deploy logs
}

// ─── Parse User-Agent ──────────────────────────────────────────────
function parseUserAgent(ua) {
  if (!ua) return {};
  return {
    raw: ua,
    browser: ua.match(/(Chrome|Firefox|Safari|Edge|Opera)\/[\d.]+/g) || [],
    osInfo: ua.match(/\(([^)]+)\)/)?.[1] || "",
  };
}

// ─── Geolocation from IP ──────────────────────────────────────────
async function geoFromIP(ip) {
  if (ip === "::1" || ip.startsWith("127.") || ip.startsWith("192.168.") || ip.startsWith("10.")) {
    return { note: "Private/local IP — geolocation skipped" };
  }
  try {
    const res = await fetch(
      `http://ip-api.com/json/${ip}?fields=status,country,regionName,city,lat,lon,timezone,isp,org,as,query`
    );
    return await res.json();
  } catch (err) {
    return { error: err.message };
  }
}

// ─── Reverse DNS ──────────────────────────────────────────────────
async function reverseDNS(ip) {
  if (ip === "::1" || ip.startsWith("127.")) {
    return { note: "Localhost — PTR skipped" };
  }
  try {
    const records = await dns.reverse(ip);
    return { ptr: records };
  } catch {
    return { ptr: "No PTR record found" };
  }
}

// ─── Extract Client IP (behind proxy/CDN aware) ──────────────────
function getClientIP(req) {
  const headers = req.headers;
  return (
    headers["cf-connecting-ip"] ||       // Cloudflare
    headers["x-real-ip"] ||              // Nginx proxy
    headers["x-forwarded-for"]?.split(",")[0]?.trim() || // Standard proxy
    req.socket.remoteAddress             // Direct connection
  );
}

// ─── Analyze Headers ──────────────────────────────────────────────
function analyzeHeaders(headers) {
  return {
    userAgent: parseUserAgent(headers["user-agent"]),
    acceptLanguage: headers["accept-language"] || null,
    acceptEncoding: headers["accept-encoding"] || null,
    connection: headers["connection"] || null,
    cacheControl: headers["cache-control"] || null,
    secFetchSite: headers["sec-fetch-site"] || null,
    secFetchMode: headers["sec-fetch-mode"] || null,
    secFetchDest: headers["sec-fetch-dest"] || null,
    via: headers["via"] || null,
    forwardedFor: headers["x-forwarded-for"] || null,
    realIP: headers["x-real-ip"] || null,
    cfConnectingIP: headers["cf-connecting-ip"] || null,
    origin: headers["origin"] || null,
    referer: headers["referer"] || null,
    cookies: headers["cookie"] || null,
  };
}

// ─── Local Network Info ──────────────────────────────────────────
function localNetworkInfo() {
  const interfaces = os.networkInterfaces();
  const result = {};
  for (const [name, addrs] of Object.entries(interfaces)) {
    result[name] = addrs.map((a) => ({
      address: a.address,
      family: a.family,
      mac: a.mac,
    }));
  }
  return result;
}

// ─── Socket Details ──────────────────────────────────────────────
function socketDetails(socket) {
  return {
    remoteAddress: socket.remoteAddress,
    remoteFamily: socket.remoteFamily,
    remotePort: socket.remotePort,
    localAddress: socket.localAddress,
    localPort: socket.localPort,
    encrypted: socket.encrypted || false,
  };
}

// ─── Timing ──────────────────────────────────────────────────────
function timingInfo(startTime) {
  const now = process.hrtime.bigint();
  return { processingMs: Number(now - startTime) / 1e6 };
}

// ─── Request Counter (per IP) ────────────────────────────────────
const requestCounts = new Map();

function trackRequest(ip) {
  const count = (requestCounts.get(ip) || 0) + 1;
  requestCounts.set(ip, count);
  return count;
}

// ─── Main Server ──────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const startTime = process.hrtime.bigint();
  const clientIP = getClientIP(req);
  const requestNum = trackRequest(clientIP);

  // Build full payload
  const payload = {
    timestamp: new Date().toISOString(),
    requestNumber: requestNum,

    // Layer 1: Basic Request
    request: {
      method: req.method,
      url: req.url,
      httpVersion: req.httpVersion,
      headers: req.headers,
    },

    // Layer 2: TCP / Socket
    network: socketDetails(req.socket),

    // Layer 3: Header Analysis
    headerAnalysis: analyzeHeaders(req.headers),

    // Layer 4: Reverse DNS
    dns: await reverseDNS(clientIP),

    // Layer 5: Geolocation + ISP
    geoIP: await geoFromIP(clientIP),

    // Layer 6: Server Context
    serverContext: {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      networkInterfaces: localNetworkInfo(),
      uptimeSeconds: Math.floor(os.uptime()),
      nodeVersion: process.version,
      totalRequestsServed: requestCounts.size,
    },

    // Layer 7: Timing
    timing: timingInfo(startTime),
  };

  // Log to file for later analysis
  logToFile(payload);

  // Send JSON response
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload, null, 2));
});

// ─── Start Server ────────────────────────────────────────────────
server.listen(PORT, HOST, () => {
  console.log(`🔍 Request Inspector listening on http://${HOST}:${PORT}`);
  console.log(`📁 Logs writing to: ${LOG_FILE}`);
});
