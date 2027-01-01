/** @type {import('next').NextConfig} */

// NEXT_PUBLIC_STATIC_EXPORT=true builds a fully static site into `out/`
// (used for Cloudflare Pages). In that mode the server-only API routes in app/api
// are left out and the pages use browser-only alternatives (see lib/static-deployment.ts).
const isStaticExport = process.env.NEXT_PUBLIC_STATIC_EXPORT === 'true'

// API route handlers are named `route.api.ts` so that they are only picked up
// when the "api.ts" page extension is enabled (i.e. in the normal server build).
const pageExtensions = isStaticExport
  ? ['tsx', 'ts', 'jsx', 'js']
  : ['api.ts', 'tsx', 'ts', 'jsx', 'js']

const nextConfig = isStaticExport
  ? {
      reactStrictMode: false,
      pageExtensions,
      output: 'export',
      // next/image optimization needs a server
      images: { unoptimized: true },
      // redirects() is not supported with output: 'export'.
      // The /home -> / redirect is provided by public/_redirects on Cloudflare Pages.
    }
  : {
      reactStrictMode: false,
      pageExtensions,
      async redirects() {
        return [
          {
            source: '/home',
            destination: '/',
            permanent: true,
          },
        ]
      },
    }

module.exports = nextConfig
