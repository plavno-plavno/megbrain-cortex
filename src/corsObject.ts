// CORS for cortex: the admin console calls the API through its own BFF (design, admin console decision),
// while the client and runtime are non-browser. Thus, external origins are disallowed by default; the list
// of allowed origins is configured per installation via CORTEX_CORS_ORIGINS (comma-separated).
// `preflightContinue: false` is required: otherwise OPTIONS reaches the router and returns 404 without headers.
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
