// CORS для cortex: консоль администратора ходит в API через свой BFF (design, решение об админ-консоли),
// клиент и runtime — не из браузера. Поэтому по умолчанию чужие origin не допускаются; список
// разрешённых задаёт установка через CORTEX_CORS_ORIGINS (через запятую).
// `preflightContinue: false` обязателен: иначе OPTIONS уходит в роутер и получает 404 без заголовков.
const origins = (process.env.CORTEX_CORS_ORIGINS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

export default {
  origin: origins.length > 0 ? origins : false,
  methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Origin', 'Content-Type', 'Accept', 'Authorization'],
  preflightContinue: false,
  optionsSuccessStatus: 204,
  credentials: true,
};
