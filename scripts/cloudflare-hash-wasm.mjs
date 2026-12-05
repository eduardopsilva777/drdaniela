/**
 * Só no build do Cloudflare (scripts/cloudflare-build.sh), depois do `npm ci`.
 *
 * O hash-wasm (Argon2id das senhas) guarda o WebAssembly em base64 dentro do
 * JavaScript e o compila na hora (`WebAssembly.compile`). O Workers proíbe
 * isso ("Wasm code generation disallowed by embedder"): todo login falhava.
 *
 * O Workers só aceita WebAssembly importado como arquivo .wasm no build. Então:
 * 1. extrai os módulos que o Argon2id usa (argon2 e blake2b) para arquivos
 *    .wasm num pacote local, `@clinni/hash-wasm-modules`;
 * 2. ajusta o hash-wasm para usar o módulo já compilado quando a entrada do
 *    worker (cloudflare/worker.mjs) o deixa em `globalThis.__clinniWasmModules`.
 * Fora do Workers (Node, testes) nada muda: sem o global, compila como antes.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MODULES = ["argon2", "blake2b"];
const DIST = "node_modules/hash-wasm/dist";
const OUT = "node_modules/@clinni/hash-wasm-modules";

const esm = readFileSync(join(DIST, "index.esm.js"), "utf8");

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const name of MODULES) {
  const match = new RegExp(`var name\\$(\\w+) = "${name}";\\s*var data\\$\\1 = "([A-Za-z0-9+/=]+)";`).exec(esm);
  if (!match) throw new Error(`hash-wasm: módulo ${name} não encontrado (versão mudou?)`);
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.subarray(0, 4).toString("binary") !== "\0asm") throw new Error(`hash-wasm: ${name} não é WebAssembly`);
  writeFileSync(join(OUT, `${name}.wasm`), bytes);
}
writeFileSync(
  join(OUT, "package.json"),
  JSON.stringify({ name: "@clinni/hash-wasm-modules", version: "0.0.0", type: "module", main: "./index.js", exports: { ".": "./index.js" } }),
);
writeFileSync(
  join(OUT, "index.js"),
  MODULES.map((name) => `import ${name} from "./${name}.wasm";`).join("\n") + `\nexport default { ${MODULES.join(", ")} };\n`,
);

// As duas versões não minificadas (ESM e UMD) têm o mesmo trecho.
const ORIGINAL = "const promise = WebAssembly.compile(asm);";
const PATCHED =
  "const precompiled = globalThis.__clinniWasmModules && globalThis.__clinniWasmModules[binary.name];\n" +
  "                const promise = precompiled ? Promise.resolve(precompiled) : WebAssembly.compile(asm);";
for (const file of ["index.esm.js", "index.umd.js"]) {
  const path = join(DIST, file);
  const source = readFileSync(path, "utf8");
  if (source.includes("__clinniWasmModules")) continue;
  if (source.split(ORIGINAL).length !== 2) throw new Error(`hash-wasm: trecho de compilação não encontrado em ${file}`);
  writeFileSync(path, source.replace(ORIGINAL, PATCHED));
}
console.log(`hash-wasm: ${MODULES.join(", ")} pré-compilados para o Workers.`);
