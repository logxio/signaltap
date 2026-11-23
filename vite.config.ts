import { defineConfig, loadEnv } from 'vite';
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return { root: 'app', envDir: '..', base: './', build: { outDir: '../dist', emptyOutDir: true },
    server: { host: '0.0.0.0', port: Number(env.VITE_DEV_PORT || 5173), strictPort: true,
      hmr: { port: Number(env.VITE_HMR_PORT || 5174) },
      proxy: { '/api': { target: `http://127.0.0.1:${env.PORT || 8787}` } } } };
});
