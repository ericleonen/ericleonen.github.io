// @ts-check
import { defineConfig } from 'astro/config';

import react from '@astrojs/react';
import icon from 'astro-icon';
import tailwindcss from '@tailwindcss/vite';

import sitemap from '@astrojs/sitemap';
import { execSync } from 'node:child_process';

// The commit this build comes from, baked into every page and /build.json so
// the admin editor can tell whether the live site has caught up with the repo.
function buildSha() {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'unknown';
  }
}

// https://astro.build/config
export default defineConfig({
  integrations: [react(), icon(), sitemap()],
  output: "static",
  vite: {
    plugins: [tailwindcss()],
    define: { __BUILD_SHA__: JSON.stringify(buildSha()) },
  },

  site: "https://ericleonen.com"
});