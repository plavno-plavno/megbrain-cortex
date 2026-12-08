// Консоль администратора: сервер Next держит сессию в cookie HttpOnly и проксирует админ-API cortex.
/** @type {import('next').NextConfig} */
const config = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
};

export default config;
