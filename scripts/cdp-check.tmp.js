"use strict";
// Ручная проверка UI рынка в headless Chrome через CDP (порт 9333)
const fs = require("node:fs");
const path = require("node:path");

const CDP = "http://127.0.0.1:9333";
const OUT = process.argv[2] || ".";

async function getWs() {
  const res = await fetch(`${CDP}/json/list`);
  const list = await res.json();
  const page = list.find((t) => t.type === "page");
  return page.webSocketDebuggerUrl;
}

function client(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method) {
      events.push(msg);
    }
  });
  return new Promise((resolve) => {
    ws.addEventListener("open", () => {
      resolve({
        events,
        send(method, params = {}) {
          return new Promise((res) => {
            const mid = ++id;
            pending.set(mid, res);
            ws.send(JSON.stringify({ id: mid, method, params }));
          });
        },
        close() {
          ws.close();
        },
      });
    });
  });
}

async function evalJs(cdp, expression, awaitPromise = true) {
  const r = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise,
    returnByValue: true,
  });
  if (r.result && r.result.exceptionDetails) {
    throw new Error(
      "eval error: " + JSON.stringify(r.result.exceptionDetails).slice(0, 600),
    );
  }
  return r.result && r.result.result ? r.result.result.value : undefined;
}

async function waitFor(cdp, expr, timeout = 8000) {
  const start = Date.now();
  for (;;) {
    if (await evalJs(cdp, expr)) return true;
    if (Date.now() - start > timeout) return false;
    await new Promise((r) => setTimeout(r, 150));
  }
}

async function shot(cdp, file) {
  const r = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, file), Buffer.from(r.result.data, "base64"));
}

async function goto(cdp, url) {
  await cdp.send("Page.navigate", { url });
  await new Promise((r) => setTimeout(r, 1200));
}

async function loginAs(cdp, base, user) {
  const r = await evalJs(
    cdp,
    `(async () => {
    const res = await fetch('${base}/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: ${JSON.stringify(user)}, password: 'secret123' }) });
    return res.status;
  })()`,
  );
  if (r !== 200) throw new Error("login failed " + r);
}

async function main() {
  const base = "http://127.0.0.1:4641";
  const user = "UiUser_" + Date.now().toString(36).slice(-4);
  const ws = await client(await getWs());
  await ws.send("Page.enable");
  await ws.send("Runtime.enable");
  await ws.send("Log.enable");
  await ws.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 1400,
    deviceScaleFactor: 1,
    mobile: false,
  });

  // Регистрация
  await goto(ws, `${base}/register`);
  const reg = await evalJs(
    ws,
    `(async () => {
    const res = await fetch('${base}/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: ${JSON.stringify(user)}, password: 'secret123' }) });
    return res.status;
  })()`,
  );
  console.log("register:", reg);

  // 1. Рынок без привязки: должна быть форма с паролем
  await goto(ws, `${base}/market`);
  console.log(
    "verify form shown:",
    await waitFor(
      ws,
      `document.getElementById('game-password-input') !== null`,
    ),
  );
  const state1 = await evalJs(
    ws,
    `({ title: document.querySelector('#game-verify-content p')?.textContent.trim().slice(0, 60), hasPass: !!document.getElementById('game-password-input'), createBtn: document.getElementById('market-create-btn-box')?.style.display, bodyText: document.body.innerText.slice(0, 200) })`,
  );
  console.log("state1:", JSON.stringify(state1));
  await shot(ws, "market-unlinked.png");

  // 2. Неверный пароль
  await evalJs(
    ws,
    `(() => { document.getElementById('game-nick-input').value = 'Game_1'; document.getElementById('game-password-input').value = 'nope'; document.querySelector('[data-action="game-link"]').click(); })()`,
  );
  console.log(
    "wrong pass msg:",
    (await waitFor(
      ws,
      `(document.getElementById('game-verify-msg')?.textContent || '').includes('пароль')`,
    )) &&
      (await evalJs(
        ws,
        `document.getElementById('game-verify-msg').textContent + ' | ' + document.getElementById('game-verify-msg').className`,
      )),
  );

  // 3. Верный пароль
  await evalJs(
    ws,
    `(() => { document.getElementById('game-password-input').value = 'secret123'; document.querySelector('[data-action="game-link"]').click(); })()`,
  );
  console.log(
    "linked:",
    await waitFor(
      ws,
      `document.getElementById('game-verify-content')?.textContent.includes('Подтверждён')`,
    ),
  );
  console.log(
    "linked text:",
    await evalJs(
      ws,
      `document.getElementById('game-verify-content').innerText.replace(/\\s+/g, ' ').trim()`,
    ),
  );
  await waitFor(
    ws,
    `document.getElementById('market-create-btn-box')?.style.display === 'block'`,
  );
  console.log(
    "create btn after link:",
    await evalJs(
      ws,
      `document.getElementById('market-create-btn-box').style.display`,
    ),
  );
  await shot(ws, "market-linked.png");

  // 4. Отвязка
  await evalJs(
    ws,
    `window.confirm = () => true; document.querySelector('[data-action="game-unlink"]').click();`,
  );
  console.log(
    "unlinked form back:",
    await waitFor(
      ws,
      `document.getElementById('game-password-input') !== null`,
    ),
  );
  await waitFor(
    ws,
    `document.getElementById('market-create-btn-box')?.style.display === 'none'`,
  );
  console.log(
    "create btn after unlink:",
    await evalJs(
      ws,
      `document.getElementById('market-create-btn-box').style.display`,
    ),
  );

  // 5. Консольные ошибки
  const errs = ws.events.filter(
    (e) =>
      e.method === "Runtime.exceptionThrown" ||
      (e.method === "Log.entryAdded" && e.params.entry.level === "error"),
  );
  console.log(
    "console errors:",
    errs.length
      ? JSON.stringify(
          errs.map((e) =>
            e.params.entry
              ? e.params.entry.text
              : e.params.exceptionDetails.text,
          ),
        )
      : "none",
  );
  ws.close();
}

main().catch((e) => {
  console.error("CDP CHECK FAILED:", e);
  process.exit(1);
});
