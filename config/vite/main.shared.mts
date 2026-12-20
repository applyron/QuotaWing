import { defineConfig } from 'vite';
import path from 'path';

export function createMainConfig(e2eBuild: boolean) {
  return defineConfig({
    define: {
      __QUOTAWING_E2E_BUILD__: JSON.stringify(e2eBuild),
    },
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
  });
}
