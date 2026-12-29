import type { ClientRequest, IncomingMessage } from "node:http";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// `npm run dev` serves the source and sends /api to a board that already runs.
const board = process.env.BOARD ?? "http://127.0.0.1:4317";

// The board takes a WebSocket only from its own page, so the page of this server passes as that one. Another website does not.
function asBoard(out: ClientRequest, { headers: { origin, host = "" } }: IncomingMessage): void {
  if (/^(?:localhost|127\.0\.0\.1):\d+$/.test(host) && origin === `http://${host}`) out.setHeader("Origin", new URL(board).origin);
}

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": { target: board, changeOrigin: true, ws: true, configure: (proxy) => void proxy.on("proxyReqWs", asBoard) } } },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0, // the server's policy allows fonts from files only
    modulePreload: { polyfill: false },
    license: { fileName: "licenses.md" },
  },
  test: { include: ["test/**/*.test.ts"] },
});
