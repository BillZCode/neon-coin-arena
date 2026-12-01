import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import tls from "node:tls";
import path from "node:path";

const SESSION_COOKIE = "nca_admin_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILS = 10;

const VALID_MODES = new Set(["auto", "aws", "vps"]);

/**
 * Generates a salted scrypt password hash string: scrypt$<saltHex>$<hashHex>.
 */
export function hashAdminPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

function timingSafeEqualsText(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Verifies an admin password against either ADMIN_PASSWORD_HASH or ADMIN_PASSWORD.
 */
export function verifyAdminPassword(password, env = process.env) {
  const storedHash = env.ADMIN_PASSWORD_HASH || "";
  if (storedHash.startsWith("scrypt$")) {
    const parts = storedHash.split("$");
    if (parts.length !== 3) return false;
    const [, salt, hex] = parts;
    const derived = crypto.scryptSync(String(password || ""), salt, 64);
    const expected = Buffer.from(hex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }
  const plain = env.ADMIN_PASSWORD || "";
  if (!plain) return false;
  return timingSafeEqualsText(password, plain);
}

function parseFrontendConfigDefaults(frontendDir) {
  const cfgFile = path.join(frontendDir, "config.js");
  const defaults = { primaryWsUrl: "", fallbackWsUrl: "", httpApiUrl: "" };
  try {
    const text = fs.readFileSync(cfgFile, "utf8");
    const mAws = text.match(/"?AWS_WS_URL"?\s*:\s*"([^"]*)"/);
    const mVps = text.match(/"?VPS_WS_URL"?\s*:\s*"([^"]*)"/);
    const mHttp = text.match(/"?AWS_HTTP_API_URL"?\s*:\s*"([^"]*)"/);
    if (mAws) defaults.primaryWsUrl = mAws[1];
    if (mVps) defaults.fallbackWsUrl = mVps[1];
    if (mHttp) defaults.httpApiUrl = mHttp[1];
  } catch {
    // config.js optional
  }
  return defaults;
}

function sanitizeWsUrl(val) {
  const s = String(val || "").trim().slice(0, 260);
  if (!s) return "";
  if (!s.startsWith("wss://") && !s.startsWith("ws://")) return null;
  return s;
}

function sanitizeHttpUrl(val) {
  const s = String(val || "").trim().slice(0, 260);
  if (!s) return "";
  if (!s.startsWith("https://") && !s.startsWith("http://")) return null;
  return s;
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function readJsonBody(req, limitBytes = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

/**
 * Probes an HTTP/1.1 WebSocket endpoint (ws:// or wss://) for 101 Switching Protocols.
 */
export function probeWebSocketUrl(rawUrl, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      resolve({ ok: false, statusCode: 0, latencyMs: 0, error: "Invalid URL" });
      return;
    }

    const isTls = parsed.protocol === "wss:";
    const port = Number(parsed.port) || (isTls ? 443 : 80);
    const host = parsed.hostname;
    const reqPath = `${parsed.pathname || "/"}${parsed.search || ""}`;
    const key = crypto.randomBytes(16).toString("base64");

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      resolve({ ...result, latencyMs: Date.now() - startedAt });
    };

    const onConnect = () => {
      const req = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: ${parsed.host}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13",
        "",
        "",
      ].join("\r\n");
      sock.write(req);
    };

    const sock = isTls
      ? tls.connect({ host, port, servername: host }, onConnect)
      : net.connect({ host, port }, onConnect);

    const timer = setTimeout(() => {
      finish({ ok: false, statusCode: 0, error: "Timeout" });
    }, timeoutMs);

    let buf = "";
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const endIdx = buf.indexOf("\r\n\r\n");
      if (endIdx !== -1) {
        const firstLine = buf.slice(0, buf.indexOf("\r\n"));
        const match = firstLine.match(/^HTTP\/\d\.\d\s+(\d+)/);
        const statusCode = match ? Number(match[1]) : 0;
        if (statusCode === 101) {
          // Send polite masked close frame before destroying
          try {
            const mask = crypto.randomBytes(4);
            sock.write(Buffer.concat([Buffer.from([0x88, 0x80]), mask]));
          } catch {
            // ignore
          }
          finish({ ok: true, statusCode: 101, error: "" });
        } else {
          finish({ ok: false, statusCode, error: firstLine || "Handshake rejected" });
        }
      }
    });

    sock.on("error", (err) => {
      finish({ ok: false, statusCode: 0, error: err?.message || "Connection failed" });
    });
  });
}

/**
 * Creates stateful routing load-balancer & admin authentication handlers.
 */
export function createAdminController({
  configFilePath,
  frontendDir,
  getLiveMetrics,
  env = process.env,
}) {
  const sessions = new Map();
  const failedLogins = new Map();
  const startedAt = Date.now();

  const fileDefaults = parseFrontendConfigDefaults(frontendDir);
  let routing = {
    mode: VALID_MODES.has(env.ROUTING_MODE) ? env.ROUTING_MODE : "auto",
    primaryWsUrl: env.AWS_WS_URL || fileDefaults.primaryWsUrl || "",
    fallbackWsUrl: env.VPS_WS_URL || fileDefaults.fallbackWsUrl || "",
    httpApiUrl: env.AWS_HTTP_API_URL || fileDefaults.httpApiUrl || "",
    updatedAt: Date.now(),
    updatedBy: "system",
  };

  if (fs.existsSync(configFilePath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(configFilePath, "utf8"));
      if (VALID_MODES.has(saved.mode)) routing.mode = saved.mode;
      if (typeof saved.primaryWsUrl === "string") routing.primaryWsUrl = saved.primaryWsUrl;
      if (typeof saved.fallbackWsUrl === "string") routing.fallbackWsUrl = saved.fallbackWsUrl;
      if (typeof saved.httpApiUrl === "string") routing.httpApiUrl = saved.httpApiUrl;
      if (saved.updatedAt) routing.updatedAt = saved.updatedAt;
      if (saved.updatedBy) routing.updatedBy = saved.updatedBy;
    } catch {
      // Ignore corrupt saved routing file and keep defaults
    }
  }

  function saveRouting() {
    fs.mkdirSync(path.dirname(configFilePath), { recursive: true });
    fs.writeFileSync(configFilePath, JSON.stringify(routing, null, 2) + "\n", "utf8");
  }

  function getClientIp(req) {
    const fwd = req.headers["x-forwarded-for"];
    if (typeof fwd === "string" && fwd.trim()) {
      return fwd.split(",")[0].trim();
    }
    return req.socket?.remoteAddress || "unknown";
  }

  function getSession(req) {
    const cookies = parseCookies(req);
    let token = cookies[SESSION_COOKIE] || "";
    const auth = req.headers.authorization || "";
    if (!token && auth.startsWith("Bearer ")) {
      token = auth.slice(7).trim();
    }
    if (!token) return null;
    const sess = sessions.get(token);
    if (!sess) return null;
    if (Date.now() > sess.expiresAt) {
      sessions.delete(token);
      return null;
    }
    return { token, ...sess };
  }

  function isRateLimited(ip) {
    const rec = failedLogins.get(ip);
    if (!rec) return false;
    if (Date.now() > rec.resetAt) {
      failedLogins.delete(ip);
      return false;
    }
    return rec.count >= RATE_MAX_FAILS;
  }

  function recordFailedLogin(ip) {
    const now = Date.now();
    const rec = failedLogins.get(ip);
    if (!rec || now > rec.resetAt) {
      failedLogins.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    } else {
      rec.count += 1;
    }
  }

  function isAdminConfigured() {
    return Boolean(env.ADMIN_PASSWORD_HASH || env.ADMIN_PASSWORD);
  }

  async function handleRequest(req, res, reqUrl) {
    const pathname = reqUrl.pathname;

    // Public read-only load balancer policy for game clients (.apk, .exe, web)
    if (pathname === "/api/routing" && req.method === "GET") {
      sendJson(
        res,
        200,
        {
          mode: routing.mode,
          primaryWsUrl: routing.primaryWsUrl,
          fallbackWsUrl: routing.fallbackWsUrl,
          httpApiUrl: routing.httpApiUrl,
          updatedAt: routing.updatedAt,
        },
        { "Access-Control-Allow-Origin": "*" }
      );
      return true;
    }

    if (!pathname.startsWith("/api/admin/")) {
      return false;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type,Authorization",
      });
      res.end();
      return true;
    }

    if (pathname === "/api/admin/login" && req.method === "POST") {
      if (!isAdminConfigured()) {
        sendJson(res, 503, { ok: false, error: "Akun administrator belum dikonfigurasi di server." });
        return true;
      }
      const ip = getClientIp(req);
      if (isRateLimited(ip)) {
        sendJson(res, 429, { ok: false, error: "Terlalu banyak percobaan login. Coba lagi nanti." });
        return true;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
        return true;
      }
      const expectedUser = env.ADMIN_USERNAME || "admin";
      const userOk = timingSafeEqualsText(String(body.username || "").trim(), expectedUser);
      const passOk = verifyAdminPassword(body.password || "", env);
      if (!userOk || !passOk) {
        recordFailedLogin(ip);
        sendJson(res, 401, { ok: false, error: "Username atau password administrator salah." });
        return true;
      }

      failedLogins.delete(ip);
      const token = crypto.randomBytes(32).toString("hex");
      sessions.set(token, {
        username: expectedUser,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });

      const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
        .split(",")[0]
        .trim()
        .toLowerCase();
      const isSecureReq = forwardedProto === "https" || Boolean(req.socket?.encrypted);

      const cookieParts = [
        `${SESSION_COOKIE}=${token}`,
        "HttpOnly",
        "Path=/",
        "SameSite=Strict",
        `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
      ];
      if (isSecureReq) cookieParts.push("Secure");
      sendJson(
        res,
        200,
        { ok: true, username: expectedUser },
        { "Set-Cookie": cookieParts.join("; ") }
      );
      return true;
    }

    if (pathname === "/api/admin/logout" && req.method === "POST") {
      const sess = getSession(req);
      if (sess) sessions.delete(sess.token);
      const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
        .split(",")[0]
        .trim()
        .toLowerCase();
      const isSecureReq = forwardedProto === "https" || Boolean(req.socket?.encrypted);
      const clearParts = [
        `${SESSION_COOKIE}=`,
        "HttpOnly",
        "Path=/",
        "SameSite=Strict",
        "Max-Age=0",
      ];
      if (isSecureReq) clearParts.push("Secure");
      sendJson(
        res,
        200,
        { ok: true },
        { "Set-Cookie": clearParts.join("; ") }
      );
      return true;
    }

    // All routes below require authenticated administrator session
    const sess = getSession(req);
    if (!sess) {
      sendJson(res, 401, { ok: false, error: "Unauthorized — silakan login sebagai administrator." });
      return true;
    }

    if (pathname === "/api/admin/status" && req.method === "GET") {
      const live = getLiveMetrics ? getLiveMetrics() : {};
      sendJson(res, 200, {
        ok: true,
        admin: sess.username,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        routing,
        live,
      });
      return true;
    }

    if (pathname === "/api/admin/routing" && req.method === "POST") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
        return true;
      }

      const mode = String(body.mode || routing.mode).trim().toLowerCase();
      if (!VALID_MODES.has(mode)) {
        sendJson(res, 400, { ok: false, error: "Mode harus salah satu dari: auto, aws, vps" });
        return true;
      }

      const primaryWsUrl = sanitizeWsUrl(body.primaryWsUrl);
      const fallbackWsUrl = sanitizeWsUrl(body.fallbackWsUrl);
      const httpApiUrl = sanitizeHttpUrl(body.httpApiUrl);
      if (primaryWsUrl === null || fallbackWsUrl === null || httpApiUrl === null) {
        sendJson(res, 400, { ok: false, error: "Format URL tidak valid (gunakan wss://, ws://, atau https://)." });
        return true;
      }

      routing = {
        mode,
        primaryWsUrl,
        fallbackWsUrl,
        httpApiUrl,
        updatedAt: Date.now(),
        updatedBy: sess.username,
      };
      saveRouting();
      sendJson(res, 200, { ok: true, routing });
      return true;
    }

    if (pathname === "/api/admin/probe" && req.method === "POST") {
      const [primaryProbe, fallbackProbe] = await Promise.all([
        routing.primaryWsUrl
          ? probeWebSocketUrl(routing.primaryWsUrl, 4500)
          : Promise.resolve({ ok: false, statusCode: 0, latencyMs: 0, error: "Belum diisi" }),
        routing.fallbackWsUrl
          ? probeWebSocketUrl(routing.fallbackWsUrl, 3000)
          : Promise.resolve({ ok: false, statusCode: 0, latencyMs: 0, error: "Belum diisi" }),
      ]);
      sendJson(res, 200, {
        ok: true,
        primary: { url: routing.primaryWsUrl, ...primaryProbe },
        fallback: { url: routing.fallbackWsUrl, ...fallbackProbe },
        checkedAt: Date.now(),
      });
      return true;
    }

    sendJson(res, 404, { ok: false, error: "Admin endpoint not found" });
    return true;
  }

  return {
    handleRequest,
    getRouting: () => ({ ...routing }),
  };
}
