import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@novera/market-protocol", "@novera/protocol"],
  reactStrictMode: true,
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: process.env.NOVERA_SETTLEMENT_ADDRESS
            ? "/r/:code"
            : "/r/:code([A-Za-z0-9_-]{32})",
          destination: "/buy/:code",
        },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default config;
