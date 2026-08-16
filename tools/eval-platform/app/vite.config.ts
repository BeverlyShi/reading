import path from "path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// 评测平台轨迹视图的独立 dev server：root 就是本目录，跟主 app 的根级 vite.config.ts 互不相干。
// /api 代理到旧评测平台的 server.mjs（`pnpm eval:platform`，1424 端口），trace 数据仍由它供给。
export default defineConfig({
  root: __dirname,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "../../../src"),
    },
  },
  server: {
    port: 1425,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://localhost:1424",
        changeOrigin: true,
      },
    },
  },
});
