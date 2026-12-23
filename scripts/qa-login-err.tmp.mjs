// QA: сообщение об ошибке входа
const BASE = process.env.QA_BASE || "http://127.0.0.1:4641";

export default async function run(page) {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(BASE + "/login", { waitUntil: "networkidle" });
  await page.fill("#login-form #username", "Kranin_Kranin");
  await page.fill("#login-form #password", "wrongpass");
  const t0 = Date.now();
  await page.click('#login-form button[type="submit"]');
  await page
    .waitForSelector("#form-error.show", { timeout: 20000 })
    .catch(() => {});
  const ms = Date.now() - t0;
  await page.waitForTimeout(200);
  return await page.evaluate((ms) => {
    const e = document.getElementById("form-error");
    const btn = document.querySelector('#login-form button[type="submit"]');
    return {
      ms,
      shown: e.classList.contains("show"),
      text: e.textContent,
      btnText: btn.textContent,
      btnDisabled: btn.disabled,
      errRect: e.getBoundingClientRect().top,
      errDisplay: getComputedStyle(e).display,
    };
  }, ms);
}
