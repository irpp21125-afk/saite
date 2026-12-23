// QA: остальные страницы на телефоне + проверка личного кабинета после входа
const BASE = process.env.QA_BASE || "http://127.0.0.1:4641";
const OUT = "e:\\GTA BR\\scripts\\_qa";

export default async function run(page) {
  const fs = await import("node:fs");
  fs.mkdirSync(OUT, { recursive: true });
  const res = {};

  // 1. Мобильная карточка сервера на /stats и /game
  await page.setViewportSize({ width: 375, height: 812 });
  for (const p of ["/stats", "/game", "/market", "/announcements"]) {
    await page.goto(BASE + p, { waitUntil: "networkidle" });
    await page.waitForTimeout(900);
    res[p] = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      h1: (document.querySelector("h1") || {}).textContent,
      serverMeta:
        [...document.querySelectorAll(".server-meta span")]
          .map((e) => e.textContent.trim())
          .join(" | ") ||
        [...document.querySelectorAll(".game-status .meta")]
          .map((e) => e.textContent.trim())
          .join(" | "),
      statLabels: [...document.querySelectorAll(".stat-label")].map((e) =>
        e.textContent.trim(),
      ),
    }));
  }
  await page.goto(BASE + "/stats", { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.scrollTo(0, 420));
  await page.waitForTimeout(400);
  await page.screenshot({ path: OUT + "/m-stats-scroll.png" });
  await page.evaluate(() => window.scrollTo(0, 1200));
  await page.waitForTimeout(400);
  await page.screenshot({ path: OUT + "/m-stats-scroll2.png" });

  // 2. Вход существующим сайтовым пользователем (HALLO) не требует игрового
  await page.goto(BASE + "/login", { waitUntil: "networkidle" });
  const cfg = await page.evaluate(async () =>
    (await fetch("/api/game/verify-config")).json(),
  );
  res.verifyConfig = cfg;

  // 3. Кабинет под гостем редиректит на логин
  await page.goto(BASE + "/account", { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  res.accountAsGuest = await page.evaluate(
    () => location.pathname + location.search,
  );
  return res;
}
