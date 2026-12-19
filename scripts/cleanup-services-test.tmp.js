"use strict";
// Временный скрипт: удаляет тестовых пользователей и их услуги.
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(
  require("node:path").join(__dirname, "..", "data", "site.db"),
);
const names = process.argv.slice(2);
const rows = db
  .prepare(
    `SELECT id FROM users WHERE ${names.map(() => "username = ?").join(" OR ")}`,
  )
  .all(...names);
const ids = rows.map((r) => Number(r.id));
if (ids.length) {
  const q = "(" + ids.join(",") + ")";
  db.exec("DELETE FROM service_sync_queue WHERE user_id IN " + q);
  db.exec("DELETE FROM user_services WHERE user_id IN " + q);
  db.exec("DELETE FROM sessions WHERE user_id IN " + q);
  db.exec("DELETE FROM users WHERE id IN " + q);
}
console.log("deleted users:", ids.join(",") || "none");
