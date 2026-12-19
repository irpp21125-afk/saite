"use strict";
// Проверка автоматической (push) синхронизации после выдачи и повторной попытки.
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const BASE = "http://127.0.0.1:4651";
const LOG = path.join(__dirname, "mock-game.log");

function req(method, p, body, cookie) {
  const headers = { "Content-Type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  return fetch(BASE + p, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function main() {
  const suffix = String(Date.now()).slice(-6);
  const adminName = "Adm" + suffix;
  const userName = "Usr" + suffix;
  const adminCookie = (
    await req("POST", "/api/register", {
      username: adminName,
      password: "secret123",
    })
  ).headers
    .get("set-cookie")
    .split(";")[0];
  await req("POST", "/api/register", {
    username: userName,
    password: "secret123",
  });
  const db = new DatabaseSync(path.join(__dirname, "..", "data", "site.db"));
  const admin = db
    .prepare("SELECT id FROM users WHERE username = ?")
    .get(adminName);
  const target = db
    .prepare("SELECT id FROM users WHERE username = ?")
    .get(userName);
  db.prepare("UPDATE users SET rank_level = 100 WHERE id = ?").run(admin.id);
  db.close();

  const before = fs.existsSync(LOG)
    ? fs.readFileSync(LOG, "utf8").trim().split("\n").length
    : 0;
  const g = await req(
    "POST",
    "/api/admin/services/grant",
    { userId: target.id, service: "vip", days: 10 },
    adminCookie,
  );
  console.log("grant ->", g.status);
  await new Promise((r) => setTimeout(r, 2500));
  const lines = fs.existsSync(LOG)
    ? fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean)
    : [];
  const fresh = lines.slice(before).map((l) => JSON.parse(l));
  console.log(
    "auto pushed events:",
    fresh.length,
    fresh[0] ? fresh[0].url + " " + fresh[0].key : "",
  );
  const ev = fresh[0] && JSON.parse(fresh[0].body).events[0];
  console.log("event ->", JSON.stringify(ev));
  const ok =
    fresh.length === 1 &&
    ev &&
    ev.action === "grant" &&
    ev.service === "vip" &&
    ev.username === userName;
  console.log(ok ? "AUTO-SYNC OK" : "AUTO-SYNC FAIL");
  if (!ok) process.exitCode = 1;

  // Очередь должна быть пуста
  const list = await (
    await req("GET", "/api/admin/services", null, adminCookie)
  ).json();
  console.log(
    "pending after auto push ->",
    list.sync.pending,
    "vip synced:",
    list.grants[0].synced,
  );
  if (list.sync.pending !== 0 || !list.grants[0].synced) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
