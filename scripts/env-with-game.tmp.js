"use strict";
// Запуск server.js с переменными для теста привязки через вход игры
process.env.PORT = "4641";
process.env.HOST = "127.0.0.1";
process.env.GAME_SERVER_URL = "http://127.0.0.1:4642";
process.env.GAME_API_KEY = "test-game-key-123";
require(require("node:path").join(process.argv[2], "server.js"));
