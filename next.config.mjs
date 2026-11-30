/** @type {import('next').NextConfig} */
const nextConfig = {
  webpack: (config, { isServer }) => {
    config.ignoreWarnings = [
      { module: /@supabase/ },
    ];
    return config;
  },
  turbopack: {},
  serverExternalPackages: ['@supabase/supabase-js', 'handlebars', 'puppeteer-core', '@sparticuz/chromium', 'exceljs'],
  // The report template and its images are read from disk at runtime, and so is the
  // compressed Chromium that @sparticuz/chromium unpacks to build the PDF on Vercel.
  outputFileTracingIncludes: {
    '/api/report/**': ['./templates/**/*', './node_modules/@sparticuz/chromium/bin/**/*'],
  },
};

export default nextConfig;
