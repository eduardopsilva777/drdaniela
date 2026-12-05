/**
 * Preparação do Cloudflare com um banco no Supabase (uma clínica só).
 * Roda no terminal de quem tem as credenciais; nada é gravado em arquivo,
 * e o endereço do banco nunca aparece na tela.
 *
 *   npm run cf:setup [-- --url <endereço com [YOUR-PASSWORD]>]
 *                        — banco: cria o Hyperdrive (grava o id no
 *                          wrangler.jsonc), aplica as migrações e cria o
 *                          primeiro administrador.
 *   npm run cf:secrets   — depois do 1º deploy: cria DATA_ENCRYPTION_KEY e
 *                          CRON_SECRET no worker. A chave aparece UMA vez,
 *                          para guardar no gerenciador de senhas.
 *
 * O `.env` local (desenvolvimento) é ignorado de propósito: os comandos daqui
 * falam só com o banco de produção.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const wranglerPath = path.join(root, "wrangler.jsonc");
const PLACEHOLDER = "HYPERDRIVE_ID_PENDENTE";
const HYPERDRIVE_NAME = "clinni-db";

const bin = {
  wrangler: path.join(root, "node_modules", "wrangler", "bin", "wrangler.js"),
  prisma: path.join(root, "node_modules", "prisma", "build", "index.js"),
  tsx: path.join(root, "node_modules", "tsx", "dist", "cli.mjs"),
};

function readWrangler() {
  return readFileSync(wranglerPath, "utf8");
}

function workerName() {
  return /"name":\s*"([^"]+)"/.exec(readWrangler())?.[1] ?? "clinni";
}

function appUrl() {
  return /"APP_URL":\s*"([^"]+)"/.exec(readWrangler())?.[1];
}

/** Roda um CLI do projeto com o Node atual, sem shell (a senha não passa por cmd.exe). */
function run(script, args, { env = process.env, input, capture = false } = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    env,
    input,
    encoding: "utf8",
    stdio: capture || input !== undefined ? ["pipe", "pipe", "pipe"] : "inherit",
  });
}

/**
 * Lê uma linha do terminal em modo bruto. `hidden`: não mostra o que é
 * digitado/colado (senhas). Um leitor só para tudo: misturar readline com
 * modo bruto no Windows deixava o eco ligado.
 */
function readLine(question, { hidden = false } = {}) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      reject(new Error("Rode este comando num terminal interativo."));
      return;
    }
    process.stdout.write(question);
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const char of chunk) {
        // Enter chega como "\r" em modo bruto. Um "\n" sozinho no início é
        // sobra da etapa anterior (Windows manda "\r\n"): ignorado.
        if (char === "\n" && !value) continue;
        if (char === "\r" || char === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value.trim());
          return;
        }
        if (char === "\u0003") {
          stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130);
        }
        if (char === "\u0008" || char === "\u007f") {
          if (value && !hidden) process.stdout.write("\b \b");
          value = value.slice(0, -1);
        } else if (char >= " ") {
          value += char;
          if (!hidden) process.stdout.write(char);
        }
      }
    };
    stdin.on("data", onData);
  });
}

const askHidden = (question) => readLine(question, { hidden: true });
const ask = (question) => readLine(question);

function parseDatabaseUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Isso não parece um endereço de banco. Copie de novo em Connect → Session pooler.");
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) throw new Error("O endereço deve começar com postgresql://");
  if (!url.password) throw new Error("Falta a senha do banco.");
  return url;
}

/**
 * Endereço do banco. Pode vir em `--url` (com [YOUR-PASSWORD] no lugar da
 * senha, como o Supabase mostra) ou colado; a senha é pedida à parte, sem eco.
 */
async function readDatabaseUrl() {
  const flag = process.argv.indexOf("--url");
  let raw = flag > 0 ? (process.argv[flag + 1] ?? "") : "";
  if (!raw) {
    raw = await askHidden("Cole o endereço do Supabase (Session pooler) e tecle Enter (não aparece na tela): ");
  }
  // O Supabase mostra [YOUR-PASSWORD] ou [YOUR-DATABASE-PASSWORD].
  const placeholder = /\[YOUR-(?:DATABASE-)?PASSWORD\]/;
  let needsPassword = placeholder.test(raw);
  if (!needsPassword) {
    try {
      needsPassword = !new URL(raw).password;
    } catch {
      // parseDatabaseUrl explica o erro.
    }
  }
  if (needsPassword) {
    const password = await askHidden("Senha do banco do Supabase (não aparece na tela): ");
    if (!password) throw new Error("Senha vazia.");
    const encoded = encodeURIComponent(password);
    if (placeholder.test(raw)) {
      raw = raw.replace(placeholder, encoded);
    } else {
      const url = new URL(raw);
      url.password = encoded;
      raw = url.toString();
    }
  }
  return parseDatabaseUrl(raw);
}

/** Endereço com parâmetros extras (sem mexer no original). */
function withParams(url, params) {
  const copy = new URL(url.toString());
  for (const [key, value] of Object.entries(params)) copy.searchParams.set(key, value);
  return copy.toString();
}

/** Tira a senha de qualquer texto antes de mostrar. */
function redact(text, url) {
  let out = text ?? "";
  for (const secret of [url.password, decodeURIComponent(url.password)]) {
    if (secret) out = out.split(secret).join("***");
  }
  return out;
}

/** Ambiente só com o necessário para falar com o banco de produção. */
function productionEnv(databaseUrl) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(DATABASE_URL|DATABASE_URL_TEST|CLINNI_|DATA_ENCRYPTION_KEY|SEED_)/.test(key)) delete env[key];
  }
  return {
    ...env,
    // Impede o @next/env de carregar o .env local (desenvolvimento).
    __NEXT_PROCESSED_ENV: "true",
    NODE_ENV: "production",
    DATABASE_URL: databaseUrl,
    APP_URL: appUrl() ?? "",
    APP_TIMEZONE: "America/Sao_Paulo",
  };
}

async function setupDatabase() {
  console.log("\nClinni — preparar o banco (Supabase) para o Cloudflare\n");
  const url = await readDatabaseUrl();

  // 1. Hyperdrive (pool de conexões do Cloudflare)
  if (readWrangler().includes(PLACEHOLDER)) {
    console.log("\n1/3 Criando a conexão no Cloudflare (Hyperdrive)...");
    // Sem cache de consultas: com ele, leituras logo após uma escrita (sessão
    // encerrada, conta desativada, listas, checagem de duplicidade) podiam
    // devolver dados de até ~75 s atrás.
    const result = run(
      bin.wrangler,
      ["hyperdrive", "create", HYPERDRIVE_NAME, `--connection-string=${url.toString()}`, "--caching-disabled"],
      { capture: true },
    );
    const output = redact(`${result.stdout}\n${result.stderr}`, url);
    const id = /\b[0-9a-f]{32}\b/.exec(result.stdout ?? "")?.[0];
    if (result.status !== 0 || !id) {
      console.error(output);
      throw new Error(
        output.includes("already exists")
          ? `Já existe um Hyperdrive "${HYPERDRIVE_NAME}". Veja o id com: npx wrangler hyperdrive list — e coloque no wrangler.jsonc.`
          : "Não foi possível criar o Hyperdrive (veja a mensagem acima).",
      );
    }
    writeFileSync(wranglerPath, readWrangler().replace(PLACEHOLDER, id));
    console.log(`   Pronto. Id gravado no wrangler.jsonc: ${id}`);
  } else {
    console.log("\n1/3 Hyperdrive já configurado no wrangler.jsonc — pulando.");
  }

  // 2. Migrações (cria as tabelas)
  console.log("\n2/3 Criando as tabelas no banco...");
  const migrate = run(bin.prisma, ["migrate", "deploy"], {
    env: productionEnv(withParams(url, { sslmode: "require" })),
  });
  if (migrate.status !== 0) throw new Error("As migrações falharam (veja a mensagem acima).");

  // 3. Primeiro administrador
  console.log("\n3/3 Primeiro administrador");
  let email = "";
  while (!email) email = await ask("   E-mail: ");
  {
    const name = await ask("   Nome completo: ");
    // A senha é lida aqui (sem eco) e passada ao script pela variável
    // USER_PASSWORD: o prompt do script filho, no Windows, mostrava a senha.
    const password = await askHidden("   Senha de acesso à Clinni (não aparece na tela): ");
    const again = await askHidden("   Repita a senha: ");
    if (password !== again) throw new Error("As senhas não conferem. Rode de novo.");
    const created = run(bin.tsx, ["scripts/manage-user.ts", "create", "--email", email, "--name", name, "--role", "ADMIN"], {
      // `pg` com TLS (o Supabase usa certificado próprio).
      env: {
        ...productionEnv(withParams(url, { uselibpqcompat: "true", sslmode: "require" })),
        USER_PASSWORD: password,
      },
    });
    if (created.status !== 0) throw new Error("Não foi possível criar o administrador (veja a mensagem acima).");
  }

  console.log("\nBanco pronto. Próximo passo: publicar (npm run cf:deploy), depois npm run cf:secrets.\n");
}

function secretNames(name) {
  const result = run(bin.wrangler, ["secret", "list", "--name", name, "--format", "json"], { capture: true });
  if (result.status !== 0) {
    console.error(result.stderr || result.stdout);
    throw new Error(`Não consegui ler os segredos do worker "${name}". Ele já foi publicado (npm run cf:deploy)?`);
  }
  const match = /\[[\s\S]*\]/.exec(result.stdout ?? "");
  return new Set(match ? JSON.parse(match[0]).map((item) => item.name) : []);
}

function putSecret(name, key, value) {
  const result = run(bin.wrangler, ["secret", "put", key, "--name", name], { input: `${value}\n` });
  if (result.status !== 0) {
    console.error(result.stderr || result.stdout);
    throw new Error(`Falha ao gravar ${key}.`);
  }
}

async function setupSecrets() {
  const name = workerName();
  console.log(`\nClinni — segredos do worker "${name}"\n`);
  const existing = secretNames(name);

  if (existing.has("CRON_SECRET")) {
    console.log("CRON_SECRET já existe — mantido.");
  } else {
    putSecret(name, "CRON_SECRET", randomBytes(32).toString("base64url"));
    console.log("CRON_SECRET criado (agendador interno; ninguém precisa saber o valor).");
  }

  if (existing.has("DATA_ENCRYPTION_KEY")) {
    // Trocar a chave sem migrar os dados deixaria tudo ilegível: isso é feito
    // com o npm run data:rotate-key (docs/operacao.md), não aqui.
    console.log("DATA_ENCRYPTION_KEY já existe — mantida.");
  } else {
    const key = randomBytes(32).toString("base64");
    putSecret(name, "DATA_ENCRYPTION_KEY", key);
    console.log("\nDATA_ENCRYPTION_KEY criada. Guarde AGORA no gerenciador de senhas:\n");
    console.log(`   ${key}\n`);
    console.log("Sem ela, as observações cifradas não podem ser recuperadas. Depois de guardar, limpe o terminal (cls).");
  }
  console.log("\nPronto.\n");
}

/**
 * Só as migrações (atualizações de versão que mudam o banco). Pede o endereço
 * do Supabase como o setup; a senha é digitada sem aparecer na tela.
 */
async function migrateDatabase() {
  console.log("\nClinni — atualizar as tabelas do banco (Supabase)\n");
  const url = await readDatabaseUrl();
  const migrate = run(bin.prisma, ["migrate", "deploy"], {
    env: productionEnv(withParams(url, { sslmode: "require" })),
  });
  if (migrate.status !== 0) throw new Error("As migrações falharam (veja a mensagem acima).");
  console.log("\nPronto.\n");
}

const command = process.argv[2] ?? "db";
try {
  if (command === "secrets") await setupSecrets();
  else if (command === "migrate") await migrateDatabase();
  else await setupDatabase();
} catch (error) {
  console.error(`\nErro: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
