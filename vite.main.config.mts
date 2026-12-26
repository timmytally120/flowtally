import { defineConfig } from 'vite';

// https://vitejs.dev/config
// Native modules stay external; forge.config.mts copies them into the package.
export default defineConfig({
  build: {
    rollupOptions: {
      external: ['better-sqlite3'],
    },
  },
});
