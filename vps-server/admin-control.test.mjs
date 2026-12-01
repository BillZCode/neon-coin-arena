import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { createAdminController, hashAdminPassword } from "./admin-control.mjs";

test("Admin auth protects routing updates and public /api/routing exposes load-balancer policy", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nca-admin-test-"));
  const cfgPath = path.join(tmpDir, "routing-config.json");
  const passHash = hashAdminPassword("SuperSecretPass99!");

  const admin = createAdminController({
    configFilePath: cfgPath,
    frontendDir: tmpDir,
    getLiveMetrics: () => ({
      players: 1,
      vpsRoster: [{ id: "vps-1", name: "VpsRunner", color: "#34d399", score: 25, backend: "vps" }],
      coins: 12,
    }),
    env: {
      ADMIN_USERNAME: "admin",
      ADMIN_PASSWORD_HASH: passHash,
      AWS_WS_URL: "wss://example.execute-api.us-east-1.amazonaws.com/dev",
      VPS_WS_URL: "ws://127.0.0.1:8080/ws",
    },
  });

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host}`);
    const handled = await admin.handleRequest(req, res, reqUrl);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Public /api/routing returns default auto load balancer policy
    const pubRes = await fetch(`${base}/api/routing`);
    assert.equal(pubRes.status, 200);
    const pubJson = await pubRes.json();
    assert.equal(pubJson.mode, "auto");
    assert.equal(pubJson.primaryWsUrl, "wss://example.execute-api.us-east-1.amazonaws.com/dev");

    // 2. Unauthenticated admin access is rejected (401)
    const unauthStatus = await fetch(`${base}/api/admin/status`);
    assert.equal(unauthStatus.status, 401);
    const unauthPost = await fetch(`${base}/api/admin/routing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "vps" }),
    });
    assert.equal(unauthPost.status, 401);

    // 3. Wrong password fails (401)
    const badLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "wrong" }),
    });
    assert.equal(badLogin.status, 401);

    // 4. Valid admin login receives HttpOnly session cookie
    const okLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "SuperSecretPass99!" }),
    });
    assert.equal(okLogin.status, 200);
    const cookie = okLogin.headers.get("set-cookie").split(";")[0];
    assert.ok(cookie.startsWith("nca_admin_session="));

    // 5. Authenticated admin updates routing policy & persists to disk
    const updRes = await fetch(`${base}/api/admin/routing`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        mode: "aws",
        primaryWsUrl: "wss://newapi.execute-api.us-east-1.amazonaws.com/dev",
        fallbackWsUrl: "ws://127.0.0.1:8080/ws",
        httpApiUrl: "https://newhttp.execute-api.us-east-1.amazonaws.com",
      }),
    });
    assert.equal(updRes.status, 200);
    const afterPub = await (await fetch(`${base}/api/routing`)).json();
    assert.equal(afterPub.mode, "aws");
    assert.equal(afterPub.primaryWsUrl, "wss://newapi.execute-api.us-east-1.amazonaws.com/dev");
    assert.ok(fs.existsSync(cfgPath));

    // 5b. Unified player presence counts both AWS & VPS players and removes offline ones
    const presAws = await fetch(`${base}/api/presence`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess-aws-1",
        name: "AwsPac",
        color: "#38bdf8",
        score: 80,
        backend: "aws",
        platform: "android",
      }),
    });
    assert.equal(presAws.status, 200);

    const statusBoth = await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal(statusBoth.live.awsPlayers, 1);
    assert.equal(statusBoth.live.vpsPlayers, 1);
    assert.equal(statusBoth.live.totalPlayers, 2);
    assert.equal(statusBoth.live.roster.length, 2);
    assert.equal(statusBoth.live.roster[0].name, "AwsPac");
    assert.equal(statusBoth.live.roster[0].backend, "aws");
    assert.equal(statusBoth.live.roster[0].platform, "android");

    const presOff = await fetch(`${base}/api/presence`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "sess-aws-1", offline: true }),
    });
    assert.equal(presOff.status, 200);
    const statusAfterOff = await (
      await fetch(`${base}/api/admin/status`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal(statusAfterOff.live.awsPlayers, 0);
    assert.equal(statusAfterOff.live.vpsPlayers, 1);
    assert.equal(statusAfterOff.live.totalPlayers, 1);

    // 6. Logout revokes session
    const logoutRes = await fetch(`${base}/api/admin/logout`, {
      method: "POST",
      headers: { Cookie: cookie },
    });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await fetch(`${base}/api/admin/status`, {
      headers: { Cookie: cookie },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
