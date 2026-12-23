// QA: скриншоты ключевых страниц на мобильном и планшете
const BASE = process.env.QA_BASE || "http://127.0.0.1:4641";
const OUT = "e:\\GTA BR\\scripts\\_qa";

export default async function run(page) {
  const fs = await import("node:fs");
  fs.mkdirSync(OUT, { recursive: true });

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(BASE + "/stocks", { waitUntil: "networkidle" });
  await page.waitForTimeout(900);
  await page.screenshot({ path: OUT + "/m-stocks.png" });

  await page.goto(BASE + "/login", { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  await page.screenshot({ path: OUT + "/m-login.png" });

  // Вход и кабинет на телефоне
  await page.fill("#login-form #username", "Kranin_Kranin");
  await page.fill("#login-form #password", "wrongpass");
  await page.click('#login-form button[type="submit"]');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: OUT + "/m-login-error.png" });

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto(BASE + "/stocks", { waitUntil: "networkidle" });
  await page.waitForTimeout(900);
  await page.screenshot({ path: OUT + "/t-stocks.png" });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.waitForTimeout(900);
  await page.screenshot({ path: OUT + "/d-index.png" });

  return { done: true };
}
