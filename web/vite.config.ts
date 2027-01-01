import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // Older targets turn :dir() into a list of languages, which is wrong for an English table in an Arabic app.
  build: { cssTarget: ['chrome120', 'safari16.4', 'firefox121'] },
  server: { proxy: { '/api': { target: 'http://localhost:8080', ws: true } }, fs: { allow: ['.', '../languages'] } },
});
