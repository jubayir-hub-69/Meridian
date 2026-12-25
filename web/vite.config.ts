import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

const apiTarget = process.env.MERIDIAN_API_URL || "http://127.0.0.1:4020";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    nodePolyfills({
      include: ["buffer", "crypto", "events", "process", "stream", "util"],
      globals: {
        Buffer: true,
        global: true,
        process: true,
      },
      protocolImports: true,
    }),
  ],
  define: {
    global: "globalThis",
  },
  optimizeDeps: {
    include: [
      "buffer",
      "@stellar/stellar-sdk",
      "smart-account-kit",
      "@noble/post-quantum/ml-dsa.js",
      "@stellar/varial-sdk",
      "qrcode",
    ],
  },
  server: {
    port: 3000,
    host: true,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks: {
          "stellar-sdk": ["@stellar/stellar-sdk"],
          "smart-account": ["smart-account-kit", "@stellar/varial-sdk"],
          "post-quantum": ["@noble/post-quantum/ml-dsa.js"],
          "react-vendor": ["react", "react-dom", "react-router-dom"],
        },
      },
    },
  },
});
