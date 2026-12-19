"use strict";
// Временный мок игрового сервера: принимает push-синхронизацию услуг и пишет в лог.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const LOG = path.join(__dirname, "mock-game.log");
http
  .createServer((rq, rs) => {
    let b = "";
    rq.on("data", (c) => (b += c));
    rq.on("end", () => {
      fs.appendFileSync(
        LOG,
        JSON.stringify({
          url: rq.url,
          key: rq.headers["x-game-key"],
          at: new Date().toISOString(),
          body: b,
        }) + "\n",
      );
      rs.writeHead(200, { "Content-Type": "application/json" });
      rs.end(JSON.stringify({ ok: true }));
    });
  })
  .listen(4652, "127.0.0.1", () => console.log("mock game on 4652"));
