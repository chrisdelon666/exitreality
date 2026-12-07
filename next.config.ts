import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // CoinGecko + Jupiter keys must never reach the client: all upstream calls
  // happen in Route Handlers only. No env vars are exposed via next.config.
};

export default nextConfig;
