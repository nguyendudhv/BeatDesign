import { paraglideVitePlugin } from '@inlang/paraglide-js';
import mdx from '@mdx-js/rollup';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { nitro } from 'nitro/vite';
import { defineConfig } from 'vite';

import { paraglideCompilerOptions } from './src/config/paraglide.ts';
import { shouldNormalizeProjectAssetMediaRequest } from './src/lib/project-asset-media-request.ts';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 3020,
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    {
      name: 'beatdesign-project-asset-media-routes',
      enforce: 'pre',
      configureServer(server) {
        server.middlewares.use((request, _response, next) => {
          const destination = request.headers['sec-fetch-dest'];
          if (
            shouldNormalizeProjectAssetMediaRequest({
              method: request.method,
              url: request.url,
              destination:
                typeof destination === 'string' ? destination : undefined,
            })
          ) {
            delete request.headers['sec-fetch-dest'];
          }
          next();
        });
      },
    },
    {
      // The dev server hands each request on to the app over connections it
      // keeps and reuses. A request sent on one that the app closes for being
      // idle, which happens while the app is busy, fails with ECONNRESET.
      name: 'beatdesign-fresh-app-connections',
      enforce: 'pre',
      configureServer(server) {
        server.middlewares.use((request, _response, next) => {
          // The request is handed on with the headers as they arrived.
          const headers = request.rawHeaders;
          for (let i = headers.length - 2; i >= 0; i -= 2) {
            if (headers[i].toLowerCase() === 'connection') headers.splice(i, 2);
          }
          headers.push('connection', 'close');
          request.headers.connection = 'close';
          next();
        });
      },
    },
    // MDX must run before the react plugin so JSX in compiled MDX gets transformed.
    { enforce: 'pre', ...mdx({ providerImportSource: '@mdx-js/react' }) },
    tailwindcss(),
    paraglideVitePlugin(paraglideCompilerOptions),
    tanstackStart({
      srcDirectory: 'src',
    }),
    viteReact(),
    nitro(),
  ],
});
