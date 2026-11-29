import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";
import { minify } from "html-minifier-terser";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "public");
const staging = await mkdtemp(join(root, ".site-build-"));
const loaders = { ".js": "js", ".css": "css" };

try {
  execFileSync("python3", ["-m", "zipfile", "-e", "LUSH_Netlify_Cloudflare.zip", staging], {
    cwd: root,
    stdio: "inherit",
  });
  for (const path of ["index.html", "story.js", "site.css", "media/lush-logo.webp"]) {
    await copyFile(join(root, path), join(staging, path));
  }

  const assets = await readdir(staging, { withFileTypes: true, recursive: true });
  for (const asset of assets) {
    if (!asset.isFile()) continue;
    const file = join(asset.parentPath, asset.name);
    const extension = extname(asset.name);
    if (extension === ".map") {
      await rm(file);
    } else if (extension === ".html") {
      const markup = await minify(await readFile(file, "utf8"), {
        collapseWhitespace: true,
        conservativeCollapse: true,
        removeComments: true,
      });
      await writeFile(file, markup + "\n");
    } else if (loaders[extension]) {
      const { code } = await transform(await readFile(file, "utf8"), {
        loader: loaders[extension],
        minify: true,
        charset: "utf8",
        legalComments: "inline",
        sourcefile: asset.name,
      });
      await writeFile(file, code);
    }
  }
  await copyFile(join(root, "robots.txt"), join(staging, "robots.txt"));

  await rm(output, { recursive: true, force: true });
  await rename(staging, output);
} finally {
  await rm(staging, { recursive: true, force: true });
}
