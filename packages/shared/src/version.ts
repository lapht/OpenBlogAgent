import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The OpenBlogAgent version. Every workspace shares one version (`npm run version:set`), so this
 * package's own `package.json` is the source; it ships next to `dist/` in the image, unlike
 * `npm_package_version`, which only exists under `npm run`.
 */
export const OPENBLOG_VERSION: string = (
  JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as { version: string }
).version;
