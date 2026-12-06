#!/usr/bin/env bash
# Build e publicação no Cloudflare (OpenNext) dentro de um contêiner Linux.
# Roda pelo `npm run cf:build` / `npm run cf:deploy` (scripts/cloudflare-build.mjs),
# que monta o projeto em /src (somente leitura).
#
# Tudo acontece no contêiner porque:
# - no Windows, o OpenNext falha ao criar symlinks (EPERM);
# - o pacote gerado guarda caminhos absolutos do Linux (/work/...), então o
#   wrangler precisa empacotar no mesmo lugar onde o build rodou.
#
# Modo (1º argumento):
#   check  — build + empacotamento de teste (wrangler --dry-run), mostra o tamanho
#   deploy — build + publicação (wrangler deploy)
set -euo pipefail

MODE="${1:-check}"
WORK=/work
mkdir -p "$WORK"
# /work fica num volume do Docker (cache e inspeção); limpa tudo menos as dependências.
find "$WORK" -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +
# Copia o projeto sem dependências, builds antigos, git e arquivos .env
# (segredos locais nunca entram no build).
tar -C /src \
  --exclude=./node_modules --exclude=./.next --exclude=./.open-next --exclude=./.wrangler \
  --exclude=./.git --exclude='./.env' --exclude='./.env.*' --exclude='./.dev.vars*' \
  -cf - . | tar -C "$WORK" -xf -
cd "$WORK"

# Prisma Client no formato do Workers (WebAssembly importado como módulo).
# Só neste build: no Node (desenvolvimento e testes) continua o padrão.
sed -i 's|^  output   = "../src/generated/prisma"$|&\n  runtime  = "cloudflare"|' prisma/schema.prisma
grep -q 'runtime  = "cloudflare"' prisma/schema.prisma

npm ci --no-audit --no-fund
npx prisma generate

# Argon2id das senhas: WebAssembly pré-compilado (o Workers não compila na hora).
node scripts/cloudflare-hash-wasm.mjs

# O motor de consultas do Prisma (WebAssembly) vira um pacote externo ao Next.
# Se o Turbopack carregar o .wasm, o rastreio de arquivos passa a abranger o
# projeto inteiro e o OpenNext embute todo .wasm do node_modules (CLI do
# Prisma, PGlite...): ~20 MiB comprimidos, acima do limite do Workers.
# Externo, o import chega intacto ao wrangler, que embute só este arquivo.
QC=node_modules/@clinni/prisma-query-compiler
rm -rf "$QC"
mkdir -p "$QC"
mv src/generated/prisma/internal/query_compiler_fast_bg.wasm "$QC/"
cat > "$QC/package.json" <<'JSON'
{ "name": "@clinni/prisma-query-compiler", "version": "0.0.0", "type": "module", "main": "./index.js", "exports": { ".": "./index.js" } }
JSON
cat > "$QC/index.js" <<'JS'
import wasm from "./query_compiler_fast_bg.wasm";
export default wasm;
JS
sed -i 's|await import("./query_compiler_fast_bg.wasm?module")|await import("@clinni/prisma-query-compiler")|' \
  src/generated/prisma/internal/class.ts
grep -q '@clinni/prisma-query-compiler' src/generated/prisma/internal/class.ts
sed -i 's|^  poweredByHeader: false,$|&\n  serverExternalPackages: ["@clinni/prisma-query-compiler"],\n  outputFileTracingIncludes: { "/**": ["./node_modules/@clinni/prisma-query-compiler/**"] },|' \
  next.config.ts
grep -q 'serverExternalPackages' next.config.ts

# Sem Cache Components (e portanto sem pré-renderização parcial) no Workers.
# O OpenNext roda o Next em "minimal mode": uma página parcialmente
# pré-renderizada volta só com a casca estática (x-nextjs-postponed) e o resto
# deveria ser completado pela plataforma — o OpenNext não faz isso, e sem cache
# a geração da casca travava a requisição. Sem PPR, cada página é renderizada
# inteira na hora, como no SSR comum. No Node.js (next start) nada muda.
sed -i 's|^  cacheComponents: true,$|  cacheComponents: false,|; s|^  partialPrefetching: true,$|  partialPrefetching: false,|' next.config.ts
grep -q 'cacheComponents: false' next.config.ts
grep -q 'partialPrefetching: false' next.config.ts

# Valores só para o build (a configuração real vem do wrangler.jsonc e dos segredos).
export NEXT_TELEMETRY_DISABLED=1
export DATABASE_URL="postgresql://build:build@localhost:5432/build_unused"
export DATA_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export APP_URL="${APP_URL:?defina APP_URL (URL pública, também usada no build)}"
# O deploy do OpenNext monta uma simulação local dos bindings e exige um
# endereço "local" para o Hyperdrive. Nada se conecta a ele; em produção vale
# o Hyperdrive real do wrangler.jsonc.
export CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE="postgresql://local:local@localhost:5432/unused"

npx opennextjs-cloudflare build

case "$MODE" in
  check)
    npx wrangler deploy --dry-run --outdir "$WORK/.cf-dry"
    echo "Maiores arquivos do pacote:"
    find "$WORK/.cf-dry" -type f -printf '%s\t%P\n' | sort -rn | head -15 |
      awk -F'\t' '{ printf "  %8.0f KiB  %s\n", $1 / 1024, $2 }'
    ;;
  deploy)
    npx wrangler deploy
    ;;
  *)
    echo "Modo desconhecido: $MODE (use check ou deploy)" >&2
    exit 1
    ;;
esac
