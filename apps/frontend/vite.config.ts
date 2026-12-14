import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import svgr from "vite-plugin-svgr";

import { DISABLED_AUTH_DIAGNOSTICS_ENVIRONMENT_VALUE } from "./src/common/api/diagnostics/auth-diagnostics-config.ts";

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiBaseUrl = command === "build" ? (env.VITE_API_URL ?? "") : "";
  const authDiagnosticsEnabled =
    (process.env.AUTH_DIAGNOSTICS_ENABLED ?? env.AUTH_DIAGNOSTICS_ENABLED) !==
    DISABLED_AUTH_DIAGNOSTICS_ENVIRONMENT_VALUE;

  return {
    plugins: [
      {
        name: "auth-diagnostics-runtime-config",
        transformIndexHtml(html) {
          return html.replace(
            "authDiagnosticsEnabled: true",
            `authDiagnosticsEnabled: ${authDiagnosticsEnabled}`,
          );
        },
      },
      svgr(),
      tanstackRouter({
        target: "react",
        autoCodeSplitting: true,
        routesDirectory: "./src/app/routes",
        generatedRouteTree: "./src/app/routes/routeTree.gen.ts",
        routeFileIgnorePattern: "routeTree.gen.ts",
      }),
      VitePWA({
        registerType: "autoUpdate",
        manifest: {
          name: "Бюджет",
          short_name: "Бюджет",
          description: "Учёт доходов и расходов",
          theme_color: "#ffffff",
          background_color: "#ffffff",
          display: "standalone",
          start_url: "/",
          icons: [
            {
              src: "/icons/icon-192.png",
              sizes: "192x192",
              type: "image/png",
            },
            {
              src: "/icons/icon-512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "any maskable",
            },
          ],
        },
        workbox: {
          globPatterns: ["**/*.{js,css,ico,png,svg,woff2}"],
          navigateFallback: null,
        },
        devOptions: {
          enabled: true,
        },
      }),
      react({
        babel: {
          plugins: [
            [
              "babel-plugin-react-compiler",
              {
                logger: {
                  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
                  // @ts-expect-error
                  logEvent(filename, event) {
                    switch (event.kind) {
                      case "CompileSuccess": {
                        console.log(`✅ Compiled: ${filename}`);
                        break;
                      }
                      case "CompileError": {
                        console.log(`❌ Skipped: ${filename}`);
                        break;
                      }
                      default: {
                        /* empty */
                      }
                    }
                  },
                },
              },
            ],
          ],
        },
      }),
    ],
    publicDir: path.resolve(__dirname, "./src/app/public"),
    build: {
      target: "es2022",
      rollupOptions: {
        treeshake: {
          moduleSideEffects: (id) => {
            const isGeneratedModel =
              /[\\/]common[\\/]api[\\/]generate[\\/]model[\\/].+\.gen\.ts$/.test(
                id,
              );
            const isCategoryManagementModule =
              /[\\/]modules[\\/]categories[\\/]modules[\\/]management[\\/].+\.[jt]sx?$/.test(
                id,
              );

            return !isGeneratedModel && !isCategoryManagementModule;
          },
        },
      },
    },
    define: {
      __API_BASE_URL__: JSON.stringify(apiBaseUrl),
    },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    server: {
      cors: false,
      host: true,
      port: 3001,
      strictPort: true,
      proxy: {
        "/api": {
          target: env.VITE_API_URL ?? "",
          changeOrigin: true,
          secure: false,
        },
      },
      allowedHosts: [env.VITE_NGROK_DOMAIN ?? ""],
    },
  };
});
