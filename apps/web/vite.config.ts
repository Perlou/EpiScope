import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('three') || id.includes('urdf-loader')) return 'vendor-three';
          if (id.includes('dockview')) return 'vendor-dockview';
          if (id.includes('uplot')) return 'vendor-plots';
          if (id.includes('@mcap') || id.includes('hyparquet')) return 'vendor-data';
          if (id.includes('react') || id.includes('zustand') || id.includes('lucide-react')) {
            return 'vendor-ui';
          }
          return 'vendor-misc';
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target:
          process.env.VITE_API_PROXY_TARGET ||
          process.env.VITE_API_BASE_URL ||
          'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
});
