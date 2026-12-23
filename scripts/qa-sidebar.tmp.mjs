// QA: состояние сайдбара на десктопе
const BASE = process.env.QA_BASE || "http://127.0.0.1:4641";

export default async function run(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  const r = await page.evaluate(() => {
    const sb = document.getElementById("sidebar");
    const r = sb.getBoundingClientRect();
    return {
      rect: { left: Math.round(r.left), right: Math.round(r.right) },
      open: sb.classList.contains("open"),
      bodyPad: getComputedStyle(document.body).paddingLeft,
      bodyClass: document.body.className,
      hover: sb.matches(":hover"),
      hasSidebar: document.body.classList.contains("has-sidebar"),
      firstChild:
        document.body.firstElementChild && document.body.firstElementChild.id,
      hotzone: !!document.getElementById("sidebar-hotzone"),
      scrollY: window.scrollY,
      vw: window.innerWidth,
    };
  });
  return r;
}
