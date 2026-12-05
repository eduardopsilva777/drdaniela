/**
 * Cloudflare num contêiner Linux (Docker):
 *   npm run cf:build   — build + empacotamento de teste (mostra o tamanho)
 *   npm run cf:deploy  — build + publicação
 *
 * APP_URL vem do wrangler.jsonc (precisa existir já no build).
 *
 * Login do Cloudflare: se CLOUDFLARE_API_TOKEN estiver definido no terminal,
 * ele é repassado ao contêiner; senão, usa o login do `npx wrangler login`
 * feito nesta máquina (a pasta de configuração do wrangler é montada).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const mode = process.argv[2] === "deploy" ? "deploy" : "check";
const root = process.cwd();
const wrangler = readFileSync(path.join(root, "wrangler.jsonc"), "utf8");
const appUrl = /"APP_URL":\s*"([^"]+)"/.exec(wrangler)?.[1];
if (!appUrl) {
  console.error("APP_URL não encontrada em wrangler.jsonc.");
  process.exit(1);
}

const auth = [];
if (process.env.CLOUDFLARE_API_TOKEN) {
  // Só o nome: o valor sai do ambiente deste terminal, sem aparecer no comando.
  auth.push("-e", "CLOUDFLARE_API_TOKEN");
  if (process.env.CLOUDFLARE_ACCOUNT_ID) auth.push("-e", "CLOUDFLARE_ACCOUNT_ID");
} else {
  const loginDir =
    process.platform === "win32"
      ? path.join(process.env.APPDATA ?? "", "xdg.config", ".wrangler", "config")
      : process.platform === "darwin"
        ? path.join(os.homedir(), "Library", "Preferences", ".wrangler", "config")
        : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), ".wrangler", "config");
  if (!existsSync(path.join(loginDir, "default.toml"))) {
    console.error("Sem login no Cloudflare. Rode `npx wrangler login` ou defina CLOUDFLARE_API_TOKEN.");
    process.exit(1);
  }
  // Leitura e escrita: o wrangler renova o acesso e grava de volta.
  auth.push("-v", `${loginDir}:/root/.config/.wrangler/config`);
}

const result = spawnSync(
  "docker",
  [
    "run",
    "--rm",
    "-e",
    `APP_URL=${appUrl}`,
    ...auth,
    "-v",
    `${root}:/src:ro`,
    // Pasta de trabalho e dependências em cache entre builds.
    "-v",
    "clinni-cf-work:/work",
    "-v",
    "clinni-cf-node-modules:/work/node_modules",
    "node:24-bookworm",
    "bash",
    "/src/scripts/cloudflare-build.sh",
    mode,
  ],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
