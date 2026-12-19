// Admin console: Next server stores the session in an HttpOnly cookie and proxies the cortex admin API.
/** @type {import('next').NextConfig} */
const config = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  experimental: {
    optimizePackageImports: ["lucide-react", "radix-ui"],
  },
};

export default config;
