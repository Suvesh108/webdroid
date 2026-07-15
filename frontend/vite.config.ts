import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    host: '0.0.0.0',
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true
      },
      '/stream': {
        target: 'ws://localhost:8080',
        ws: true
      },
      '/icons': {
        target: 'http://localhost:8080',
        changeOrigin: true
      }
    }
  }
});
