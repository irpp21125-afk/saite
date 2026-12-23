// QA: почему сайдбар открыт на десктопе
const BASE = process.env.QA_BASE || "http://127.0.0.1:4641";

export default async function run(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);
  return await page.evaluate(() => {
    const sb = document.getElementById("sidebar");
    const cs = getComputedStyle(sb);
    const rule = [...document.styleSheets].flatMap((sh) => {
      try {
        return [...sh.cssRules]
          .filter(
            (r) => r.selectorText && r.selectorText.includes("has-sidebar"),
          )
          .map((r) => r.cssText);
      } catch {
        return [];
      }
    });
    const mq = window.matchMedia("(min-width: 1024px)").matches;
    return {
      computedTransform: cs.transform,
      inline: sb.getAttribute("style"),
      hasSidebar: document.body.classList.contains("has-sidebar"),
      bodyPad: getComputedStyle(document.body).paddingLeft,
      mq1024: mq,
      rules: rule,
      sidebarClasses: sb.className,
    };
  });
}
