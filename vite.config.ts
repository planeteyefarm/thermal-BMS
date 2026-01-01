
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // Load env file based on `mode` in the current working directory.
  // Fix: use process.cwd() directly which is standard in Vite configuration files.
  // Using (process as any) to bypass environment-specific type missing for process.cwd
  const env = loadEnv(mode, (process as any).cwd(), '');

  return {
    plugins: [react()],
    // Critical for APK/WebView: Use relative base path so assets load from file://
    base: './',
    resolve: {
      alias: {
        '@': path.resolve((process as any).cwd(), './'),
      },
    },
    define: {
      // Polyfill process.env.API_KEY so it can be accessed in the browser
      'process.env.API_KEY': JSON.stringify(env.API_KEY || ''),
    },
    build: {
      outDir: 'dist',
    }
  };
});
