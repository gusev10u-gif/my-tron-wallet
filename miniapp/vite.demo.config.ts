import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** Прототип на фиктивных данных: npm run build:demo -> dist-demo/ */
export default defineConfig({
  plugins: [react()],
  base: './',
  build: { target: 'es2022', outDir: 'dist-demo', rollupOptions: { input: 'demo.html' }, chunkSizeWarningLimit: 3000 },
});
