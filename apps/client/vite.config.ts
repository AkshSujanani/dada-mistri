import { defineConfig } from 'vite';

/** Where `apps/server` listens by default. */
const SERVER = process.env.DADA_SERVER_URL ?? 'http://127.0.0.1:3001';

const proxy = {
  '/ws': { target: SERVER, ws: true, changeOrigin: true },
  '/health': { target: SERVER, changeOrigin: true },
};

export default defineConfig({
  server: { proxy },
  preview: { proxy },
  build: {
    target: 'es2022',
    // Babylon.js is one large vendor chunk that rarely changes, so browsers can cache it on its own.
    chunkSizeWarningLimit: 3000,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'babylon', test: /node_modules[\\/]@babylonjs[\\/]core[\\/](?!Shaders)/ }],
        },
      },
    },
  },
});
