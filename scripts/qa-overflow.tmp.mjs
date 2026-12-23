// QA: что именно вылезает за экран на мобильном
const BASE = process.env.QA_BASE || "http://127.0.0.1:4641";

export default async function run(page) {
  await page.setViewportSize({ width: 375, height: 812 });
  const out = {};
  for (const path of ["/stats", "/game"]) {
    await page.goto(BASE + path, { waitUntil: "networkidle", timeout: 20000 });
    await page.waitForTimeout(500);
    out[path] = await page.evaluate(() => {
      const vw = window.innerWidth;
      const res = [];
      for (const el of document.querySelectorAll("body *")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const st = getComputedStyle(el);
        if (st.position === "fixed") continue;
        if (r.right > vw + 1) {
          res.push({
            tag: el.tagName.toLowerCase(),
            cls: (typeof el.className === "string" ? el.className : "").slice(
              0,
              50,
            ),
            id: el.id || "",
            left: Math.round(r.left),
            right: Math.round(r.right),
            w: Math.round(r.width),
            parent: el.parentElement
              ? el.parentElement.tagName.toLowerCase() +
                "." +
                String(el.parentElement.className || "").slice(0, 30)
              : "",
          });
        }
      }
      return {
        vw,
        docW: document.documentElement.scrollWidth,
        items: res.slice(0, 25),
      };
    });
  }
  return out;
}
