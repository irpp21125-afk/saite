// QA: проверка форм входа/регистрации/кабинета и админки на мобильном и десктопе
const BASE = process.env.QA_BASE || "http://127.0.0.1:4641";

export default async function run(page) {
  const out = {};

  // 1. Регистрация с телефона: новая учётка через форму
  await page.setViewportSize({ width: 375, height: 812 });
  const uname = "Qa_Mobile_" + Date.now().toString().slice(-6);
  await page.goto(BASE + "/register", { waitUntil: "networkidle" });
  await page.fill("#username", uname);
  await page.fill("#password", "secret123");
  await page.click('#register-form button[type="submit"]');
  await page.waitForURL("**/account", { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1200);

  out.register = await page.evaluate(() => ({
    url: location.pathname,
    user:
      (document.querySelector(".profile-card h2") || {}).textContent || null,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    bars: document.querySelectorAll(".stats-strip .stat-box").length,
    gameStats:
      (document.querySelector("#account-content .empty h3") || {})
        .textContent || "stats shown",
    bodyHasProvider: document.body.innerText.includes("Игровая статистика"),
  }));

  // 2. Выход и обычный вход через форму
  await page.evaluate(() => logout());
  await page.waitForTimeout(800);
  await page.goto(BASE + "/login", { waitUntil: "networkidle" });
  await page.fill("#login-form #username", uname);
  await page.fill("#login-form #password", "secret123");
  await page.click('#login-form button[type="submit"]');
  await page.waitForURL("**/account", { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1000);
  out.login = await page.evaluate(() => ({
    url: location.pathname,
    user:
      (document.querySelector(".profile-card h2") || {}).textContent || null,
  }));

  // 3. Неверный пароль показывает ошибку
  await page.evaluate(() => logout());
  await page.waitForTimeout(600);
  await page.goto(BASE + "/login", { waitUntil: "networkidle" });
  await page.fill("#login-form #username", uname);
  await page.fill("#login-form #password", "wrongpass");
  await page.click('#login-form button[type="submit"]');
  await page.waitForTimeout(1500);
  out.badLogin = await page.evaluate(() => ({
    url: location.pathname,
    err: (document.querySelector("#form-error.show") || {}).textContent || "",
  }));

  // 4. Мобильная админ-панель и рынок/акции без входа
  const pages = ["/market", "/stocks", "/announcements", "/admin"];
  out.guestPages = {};
  for (const p of pages) {
    await page.goto(BASE + p, { waitUntil: "networkidle" });
    await page.waitForTimeout(800);
    out.guestPages[p] = await page.evaluate(() => ({
      url: location.pathname,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      chars: document.body.innerText.trim().length,
    }));
  }

  // 5. планшет: /account (после редиректа на логин), /stats
  await page.setViewportSize({ width: 768, height: 1024 });
  for (const p of ["/stats", "/stocks", "/market"]) {
    await page.goto(BASE + p, { waitUntil: "networkidle" });
    await page.waitForTimeout(800);
    out["tablet " + p] = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
  }

  return out;
}
