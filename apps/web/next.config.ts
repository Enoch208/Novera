import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@novera/market-protocol", "@novera/protocol"],
  reactStrictMode: true,
};

export default config;
