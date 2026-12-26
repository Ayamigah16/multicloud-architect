import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist/web' },
  // `npm run dev` runs the API on 8787; the dev server forwards API calls and client links to it.
  server: {
    proxy: {
      '/api': 'http://localhost:8787',
      '/p/': 'http://localhost:8787',
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
