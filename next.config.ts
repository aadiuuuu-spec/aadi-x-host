import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Keep builds inside small containers: one worker, no extra webpack worker.
  experimental: {
    cpus: 1,
    webpackBuildWorker: false,
  },
  // `npm run lint` is the lint gate; avoid spawning a second lint worker
  // during `next build` in memory-constrained environments.
  eslint: {
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
