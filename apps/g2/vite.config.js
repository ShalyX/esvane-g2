import { defineConfig } from 'vite';

const useQaFixture = process.env.ESVANE_DEV_PROXY_QA_FIXTURE === '1';
const useProductionApiProxy = process.env.ESVANE_DEV_PROXY_PRODUCTION_API === '1';

if (useQaFixture && useProductionApiProxy) {
  throw new Error('Choose exactly one Esvane development API proxy mode.');
}

const proxyTarget = useQaFixture
  ? 'http://127.0.0.1:8788'
  : useProductionApiProxy
    ? 'https://esvane.vercel.app'
    : null;
const proxyOrigin = useQaFixture
  ? 'http://127.0.0.1:8788'
  : 'https://esvane.vercel.app';

const proxy = proxyTarget
  ? {
      '/api': {
        target: proxyTarget,
        changeOrigin: true,
        secure: true,
        configure(server) {
          // Header rewriting is restricted to the loopback-only development proxy.
          // The QA fixture and production API are mutually exclusive modes.
          server.on('proxyReq', (proxyReq) => {
            proxyReq.setHeader('Origin', proxyOrigin);
          });
        },
      },
    }
  : undefined;

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy,
  },
});
