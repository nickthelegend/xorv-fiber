import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// VITE_API_BASE points the browser at xorv-api. When it is empty in dev, /api is proxied to
// XORV_API_PROXY (default: the hosted API), so the app also works before CORS is in place.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const target = env.XORV_API_PROXY || "https://xorv-fiber.201-18-198-162.sslip.io";
  return {
    plugins: [react()],
    server: {
      port: 5188,
      proxy: { "/api": { target, changeOrigin: true, secure: true } },
    },
    build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 900 },
  };
});
