import type { NextConfig } from 'next';

import { PROXY_CLIENT_MAX_BODY_BYTES } from './lib/server/body-limits';

// Proxy PostHog through /ingest, to the region in NEXT_PUBLIC_POSTHOG_HOST (us.i.posthog.com or eu.i.posthog.com).
const configuredPosthogHost = process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim();
const posthogApiHost = new URL(
  configuredPosthogHost?.startsWith('http')
    ? configuredPosthogHost
    : 'https://us.i.posthog.com',
).hostname;
const posthogAssetHost = posthogApiHost.replace(
  '.i.posthog.com',
  '-assets.i.posthog.com',
);

const nextConfig: NextConfig = {
  reactStrictMode: true,

  rewrites() {
    return [
      {
        source: '/ingest/static/:path*',
        destination: `https://${posthogAssetHost}/static/:path*`,
      },
      {
        source: '/ingest/array/:path*',
        destination: `https://${posthogAssetHost}/array/:path*`,
      },
      {
        source: '/ingest/:path*',
        destination: `https://${posthogApiHost}/:path*`,
      },
    ];
  },

  // Required to support PostHog's trailing-slash API requests.
  skipTrailingSlashRedirect: true,

  output: 'standalone',

  images: {
    remotePatterns: [],
  },

  turbopack: {
    root: process.cwd(),
    resolveAlias: {
      '@aws-sdk/client-s3': './lib/shims/aws-sdk-client-s3.ts',
    },
  },

  experimental: {
    proxyClientMaxBodySize: PROXY_CLIENT_MAX_BODY_BYTES,
    optimizePackageImports: [
      'lucide-react',
      '@radix-ui/react-alert-dialog',
      '@radix-ui/react-avatar',
      '@radix-ui/react-checkbox',
      '@radix-ui/react-collapsible',
      '@radix-ui/react-dialog',
      '@radix-ui/react-dropdown-menu',
      '@radix-ui/react-label',
      '@radix-ui/react-popover',
      '@radix-ui/react-progress',
      '@radix-ui/react-select',
      '@radix-ui/react-separator',
      '@radix-ui/react-slot',
      '@radix-ui/react-switch',
      '@radix-ui/react-tabs',
      '@radix-ui/react-tooltip',
      '@tanstack/react-query',
      'framer-motion',
      'recharts',
      'date-fns',
    ],
  },

  webpack: (config) => {
    config.watchOptions = {
      ...config.watchOptions,
      ignored: ['**/node_modules/**', '**/backend/**', '**/.next/**', '**/.git/**'],
    };

    return config;
  },

  compress: true,

  poweredByHeader: false,
};

export default nextConfig;
