"use strict";
// Запуск server.js БЕЗ GAME_SERVER_URL: проверка только по game_players
process.env.PORT = "4643";
process.env.HOST = "127.0.0.1";
delete process.env.GAME_SERVER_URL;
process.env.GAME_API_KEY = "test-game-key-123";
require(require("node:path").join(process.argv[2], "server.js"));
