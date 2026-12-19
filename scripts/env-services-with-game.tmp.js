"use strict";
// Временный запуск server.js для проверки услуг: С игровым сервером
process.env.PORT = "4651";
process.env.HOST = "127.0.0.1";
process.env.GAME_SERVER_URL = "http://127.0.0.1:4652";
process.env.GAME_API_KEY = "test-game-key-123";
require(require("node:path").join(process.argv[2], "server.js"));
