import { defineConfig } from 'vite';
import path from 'path';

export function createPreloadConfig(e2eBuild: boolean) {
  return defineConfig(() => {
    return {
      resolve: {
        alias: {
          '@': path.resolve(process.cwd(), './src'),
        },
      },
      build: {
        sourcemap: e2eBuild,
        rollupOptions: {
          external: ['@napi-rs/keyring', 'better-sqlite3'],
        },
      },
    };
  });
}
