/**
 * Build step: copies Open Sans's licence (SIL Open Font License 1.1, with the copyright
 * notice) into dist/client/fonts/open-sans-LICENSE.txt. The licence requires it to go with
 * every copy of the font, and the site serves the font files from /_astro/
 * (toiletmap-design-system/fonts.css). The admin ships the same file (the server's
 * vite.config.client.ts).
 */
import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";

/** The licence file in @fontsource/open-sans, a dependency of the design system. */
function openSansLicencePath(): string {
  const fontsCss = createRequire(import.meta.url).resolve("toiletmap-design-system/fonts.css");
  return createRequire(fontsCss).resolve("@fontsource/open-sans/LICENSE");
}

export default function fontLicence(): AstroIntegration {
  let clientDir: URL | undefined;
  return {
    name: "toiletmap:font-licence",
    hooks: {
      "astro:config:done": ({ config }) => {
        clientDir = config.build.client;
      },
      "astro:build:done": async () => {
        if (!clientDir) return;
        const target = join(fileURLToPath(clientDir), "fonts", "open-sans-LICENSE.txt");
        await mkdir(dirname(target), { recursive: true });
        await copyFile(openSansLicencePath(), target);
      },
    },
  };
}
