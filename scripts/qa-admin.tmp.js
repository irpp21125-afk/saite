"use strict";
// QA админ-панели: вход под админом, проверка блока услуг, выдача, скриншот.
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");

module.exports = async function run(page, ui) {
  const base = "http://127.0.0.1:4651";
  const username = process.env.QA_ADMIN || "QaAdmin";
  const password = "secret123";

  // Вход (если ещё нет сессии)
  const reg = await page
    .evaluate(
      async ({ base, username, password }) => {
        const r = await fetch(base + "/api/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password }),
        });
        return r.status;
      },
      { base, username, password },
    )
    .catch(() => "eval-err");
  // Повышаем до Основателя напрямую в БД
  const db = new DatabaseSync(path.join(__dirname, "..", "data", "site.db"));
  db.prepare("UPDATE users SET rank_level = 100 WHERE username = ?").run(
    username,
  );
  const target = db
    .prepare("SELECT id, username FROM users WHERE username = 'Usr183458'")
    .get();
  db.close();

  await page.goto(base + "/admin", { waitUntil: "load" });
  await page.waitForSelector("#svc-grant", { timeout: 8000 });
  await page.waitForSelector("#svc-list tr", { timeout: 8000 });
  await page.waitForTimeout(500);

  const info = await page.evaluate(() => ({
    heading: [...document.querySelectorAll(".panel h3")].map((h) =>
      h.textContent.trim(),
    ),
    serviceOptions: [...document.querySelectorAll("#svc-type option")].map(
      (o) => o.textContent,
    ),
    syncText: document
      .querySelector("#svc-sync-box")
      ?.innerText.replace(/\s+/g, " ")
      .trim()
      .slice(0, 220),
    rows: document.querySelectorAll("#svc-list tr").length,
  }));

  // Выдаём GoldVIP тестовому игроку через UI
  await page.selectOption("#svc-user", String(target ? target.id : ""));
  await page.selectOption("#svc-type", "goldvip");
  await page.fill("#svc-days", "14");
  await page.click("#svc-grant");
  await page.waitForFunction(
    () =>
      (document.querySelector("#svc-msg")?.textContent || "").includes(
        "Готово",
      ),
    null,
    { timeout: 8000 },
  );
  const msg = await page.textContent("#svc-msg");
  await page.waitForTimeout(800);

  await page.screenshot({
    path: path.join(__dirname, "qa-admin.png"),
    fullPage: true,
  });
  const after = await page.evaluate(() => ({
    rows: [...document.querySelectorAll("#svc-list tr")]
      .slice(0, 3)
      .map((tr) => tr.innerText.replace(/\s+/g, " ").trim()),
  }));
  return { info, msg, after };
};
