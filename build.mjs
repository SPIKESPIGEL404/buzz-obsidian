// Bundles src/ into one self-contained ES module, as Buzz plugin API v1 needs:
// no runtime imports. Each internal module becomes a scoped namespace object,
// so names in one module never collide with another's.
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, "dist", "team-vault");
const order = ["core.js", "store.js", "git.js", "metrics.js", "plugin.js"]; // dependencies first
const entry = "plugin.js";

const IMPORT = /^import\s*\{([^}]*)\}\s*from\s*["']\.\/([\w.-]+)["'];?[ \t]*$/gm;
const EXPORT = /^export\s+((?:async\s+)?(?:function\*?|const|let|class))\s+([A-Za-z_$][\w$]*)/gm;
const namespace = (file) => `__${file.replace(/\W/g, "_")}`;

let bundle = "// Team Vault plugin for Buzz. Built by build.mjs from src/; edit src/, not this file.\n";
for (const file of order) {
  let code = await readFile(join(root, "src", file), "utf8");
  if (/^\s*import\s/m.test(code.replace(IMPORT, ""))) throw new Error(`${file} has an import build.mjs cannot inline`);
  code = code.replace(IMPORT, (_all, names, from) => {
    if (!order.includes(from)) throw new Error(`${file} imports unknown module ${from}`);
    return `const {${names}} = ${namespace(from)};`;
  });
  if (file === entry) {
    bundle += `\n// ---- ${file}\n${code}`;
    continue;
  }
  const exported = [];
  code = code.replace(EXPORT, (_all, keyword, name) => {
    exported.push(name);
    return `${keyword} ${name}`;
  });
  if (/^export\s/m.test(code)) throw new Error(`${file} has an export form build.mjs does not handle`);
  bundle += `\n// ---- ${file}\nconst ${namespace(file)} = (() => {\n${code}\nreturn { ${exported.join(", ")} };\n})();\n`;
}

await mkdir(out, { recursive: true });
await writeFile(join(out, "plugin.js"), bundle);
await copyFile(join(root, "manifest.json"), join(out, "manifest.json"));
await copyFile(join(root, "README.md"), join(out, "README.md"));
console.log(`Built ${join("dist", "team-vault")} (${Buffer.byteLength(bundle)} bytes)`);
