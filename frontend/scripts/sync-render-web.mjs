import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Render builds from backend/ and serves backend/web, not frontend/dist.
// Keep prior hashed assets: a cached index may still reference them.
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const web = fileURLToPath(new URL("../../backend/web/", import.meta.url));
const checkOnly = process.argv.includes("--check");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function listFiles(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(path));
    else if (entry.isFile()) files.push(path);
    else throw new Error("Unexpected non-file in Vite build: " + entry.name);
  }
  return files;
}

const sourceFiles = await listFiles(dist);
if (!sourceFiles.some((path) => relative(dist, path) === "index.html")) {
  throw new Error("Run npm run build before syncing the Render web bundle.");
}
const mismatches = [];
for (const path of sourceFiles) {
  const name = relative(dist, path);
  const actual = join(web, name);
  if (!checkOnly) {
    await mkdir(dirname(actual), { recursive: true });
    await copyFile(path, actual);
  }
  const sourceHash = hash(await readFile(path));
  const actualHash = await readFile(actual).then(hash).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (sourceHash !== actualHash) mismatches.push(name);
  else console.log(sourceHash + "  " + name);
}
if (mismatches.length) {
  console.error("Render web bundle stale or missing: " + mismatches.join(", "));
  process.exitCode = 1;
} else {
  console.log("Render web bundle matches " + sourceFiles.length + " Vite files.");
}
