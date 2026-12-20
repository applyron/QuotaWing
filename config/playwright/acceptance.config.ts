import { defineConfig } from '@playwright/test';
import app from './app.config';

export default defineConfig(app, { testMatch: '**/*.acceptance.ts', retries: 0, reporter: 'line' });
