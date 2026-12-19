"use strict";
// QA: у игрока с активной услугой в личном кабинете показывается блок «Активная услуга».
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");

module.exports = async function run(page) {
  const base = "http://127.0.0.1:4651";
  const username = "SvcView";
  const password = "secret123";

  // Регистрируем пользователя и выдаём ему услугу через БД (как выдала бы админка)
  await page.goto(base + "/register", { waitUntil: "load" });
  await page.waitForSelector("#register-form", { timeout: 8000 });
  await page.fill('#register-form input[name="username"]', username);
  await page.fill('#register-form input[name="password"]', password);
  await page.click('#register-form button[type="submit"]');
  await page.waitForURL((u) => u.pathname === "/account", { timeout: 10000 });

  const db = new DatabaseSync(path.join(__dirname, "..", "data", "site.db"));
  const u = db.prepare("SELECT id FROM users WHERE username = ?").get(username);
  const now = new Date().toISOString();
  const exp = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();
  db.prepare(
    `INSERT INTO user_services (user_id, username, service, granted_by, granted_by_name, expires_at, status, synced, created_at, updated_at)
    VALUES (?, ?, 'goldvip', NULL, 'QaAdmin', ?, 'active', 1, ?, ?)`,
  ).run(u.id, username, exp, now, now);
  db.close();

  await page.reload({ waitUntil: "load" });
  await page.waitForSelector(".account-grid", { timeout: 8000 });
  await page.waitForTimeout(300);
  const serviceBlock = await page.evaluate(() => {
    const panels = [...document.querySelectorAll(".panel")];
    const p = panels.find((x) => x.querySelector(".svc-badge"));
    return p ? p.innerText.replace(/\s+/g, " ").trim() : null;
  });
  await page.screenshot({ path: path.join(__dirname, "qa-account.png") });
  return { serviceBlock };
};
