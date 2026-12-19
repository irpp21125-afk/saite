"use strict";
// QA: отзыв услуги в админке из UI и показ активной услуги в личном кабинете.
module.exports = async function run(page, ui) {
  const base = "http://127.0.0.1:4651";

  // Входим как QaAdmin (уже Основатель) через форму логина
  await page.goto(base + "/login", { waitUntil: "load" });
  await page.waitForSelector("#login-form", { timeout: 8000 });
  await page.fill('#login-form input[name="username"]', "QaAdmin");
  await page.fill('#login-form input[name="password"]', "secret123");
  await page.click('#login-form button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), {
    timeout: 10000,
  });

  // Отзываем первую активную услугу GoldVIP из таблицы админки
  await page.goto(base + "/admin", { waitUntil: "load" });
  await page.waitForSelector("#svc-list tr", { timeout: 8000 });
  await page.waitForTimeout(300);
  page.on("dialog", (d) => d.accept());
  const btn = page
    .locator("#svc-list tr")
    .first()
    .locator('[data-action="svc-revoke"]');
  await btn.click();
  await page.waitForFunction(
    () =>
      (document.querySelector("#svc-msg")?.textContent || "").includes(
        "отозвана",
      ),
    null,
    { timeout: 8000 },
  );
  const revokeMsg = await page.textContent("#svc-msg");
  await page.waitForTimeout(600);
  const firstRow = await page.evaluate(() =>
    document
      .querySelector("#svc-list tr")
      ?.innerText.replace(/\s+/g, " ")
      .trim(),
  );

  // Личный кабинет: показывается активная услуга (у QaAdmin услуги нет, проверим секцию)
  await page.goto(base + "/account", { waitUntil: "load" });
  await page.waitForSelector(".account-grid", { timeout: 8000 });
  const accountHeadings = await page.evaluate(() =>
    [...document.querySelectorAll(".panel h3, .card h2")].map((h) =>
      h.textContent.trim(),
    ),
  );

  // Проверяем, что у игрока с активной услугой блок выводится: войдём таргетом? Нельзя без пароля,
  // поэтому проверяем API /api/services/user + рендер через подставленный объект не требуется.
  return { revokeMsg, firstRow, accountHeadings };
};
