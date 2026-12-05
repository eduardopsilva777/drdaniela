# Várias clínicas (multi-clínica)

A Clinni atende várias clínicas na mesma instalação. Cada clínica tem:

- **um endereço próprio**: `bellavita.clinni.com.br`;
- **um espaço próprio no banco**: um schema do PostgreSQL (`clinic_bellavita`) com todas as tabelas do CRM. Nenhuma tabela é compartilhada entre clínicas;
- **contas próprias**: quem trabalha em duas clínicas tem uma conta em cada uma.

Decisão de 05/12/2026: um espaço por clínica (e não todas as clínicas nas mesmas tabelas). Motivos: isolamento total dos dados de saúde, nenhuma mudança nas regras já testadas (agenda, funil, auditoria, unicidade de telefone e e-mail valem por clínica sem alteração) e menor risco de um dado aparecer na clínica errada.

## Como funciona

```
bellavita.clinni.com.br ──▶ Next.js ──▶ cadastro (schema clinni.clinics): bellavita → clinic_bellavita
                                   └──▶ Prisma com search_path = clinic_bellavita (só esse schema)
```

- `CLINNI_BASE_DOMAIN` liga o modo. Vazio, o sistema é uma instalação de uma clínica só, exatamente como antes.
- A clínica é descoberta pelo endereço acessado (`src/server/tenancy/request.ts`). Vale o primeiro `X-Forwarded-Host`, senão o `Host`.
- `getDb()` (`src/server/db/index.ts`) devolve o banco da clínica da requisição. Endereço desconhecido ou clínica desativada responde **404**: nunca cai no banco de outra clínica.
- Cada conexão nasce com `search_path` **só** no schema da clínica, sem `public` como reserva. Isso vale para o Prisma e para o SQL escrito à mão. Uma tabela ausente dá erro em vez de ler dados de outro lugar.
- O cookie de sessão é do endereço da clínica (`__Host-`), e as sessões ficam no banco da clínica. Uma sessão de uma clínica não vale em outra.
- O cadastro de clínicas fica 30 s em memória: desativar uma clínica vale em até 30 s.

### Por que o `X-Forwarded-Host` vale sempre

Depois de uma Server Action com `redirect()` (login, logout), o Next.js busca a página seguinte numa requisição interna com `Host: localhost`. Só o `X-Forwarded-Host` guarda o endereço da clínica. Forjar esse cabeçalho não dá acesso a nada: equivale a abrir o endereço da outra clínica, cujas contas e sessões são conferidas no banco dela. E o navegador de outra pessoa não envia esse cabeçalho a pedido de outro site, porque o CORS barra.

## Domínio principal (sem clínica)

| Rota | Comportamento |
| --- | --- |
| `/login` | Mostra “Entre pelo endereço da sua clínica” |
| `POST /api/jobs/automation` | Roda o ciclo de automação em **todas as clínicas ativas**, uma de cada vez. A falha de uma não impede as outras |
| `GET /api/health` | Testa o cadastro de clínicas |
| Demais páginas | 404 |

No endereço de uma clínica, o agendador processa só ela, e `/api/health` testa o banco dela.

## Comandos

```bash
# Criar clínica: schema + estrutura completa do CRM + cadastro
npm run clinic:create -- --slug bellavita --name "Clínica Bella Vita"

# Primeira conta de administração da clínica
npm run user:create -- --clinic bellavita --email admin@bellavita.com.br --name "Nome" --role ADMIN

# Listar, desativar/ativar (os dados ficam), renomear
npm run clinic:list
npm run clinic:deactivate -- --slug bellavita
npm run clinic:activate -- --slug bellavita
npm run clinic:rename -- --slug bellavita --name "Bella Vita Estética"

# A cada deploy (depois do backup): migrations em todas as clínicas
npm run clinic:migrate
```

Também aceitam `--clinic <endereço>`: `user:create`, `user:reset-password`, `data:retention` e `data:rotate-key`. O seed usa `npx tsx prisma/seed.ts --clinic demo` (ou `SEED_CLINIC=demo`). Com `CLINNI_BASE_DOMAIN` definido, esses comandos **exigem** `--clinic`, para nenhum gravar no lugar errado por esquecimento.

Regras do endereço: letras minúsculas, números e hífen, de 2 a 40 caracteres. Endereços reservados (`www`, `api`, `admin`, `app` e outros) não podem ser usados.

`clinic:create` se recusa a usar um schema que já existe fora do cadastro. Se a criação falhar no meio, o schema recém-criado é removido, para a tentativa poder ser repetida. **Nenhum comando apaga dados de clínicas.**

### Adotar a instalação antiga

Uma instalação de clínica única (dados em `public`) pode virar uma clínica do cadastro sem mover dados:

```bash
npm run clinic:adopt -- --slug bellavita --name "Clínica Bella Vita"
```

## Desenvolvimento

```bash
# .env: CLINNI_BASE_DOMAIN="localhost"
npm run clinic:create -- --slug demo --name "Clínica Demo"
npx tsx prisma/seed.ts --clinic demo
npm run dev        # acesse http://demo.localhost:3000
```

Os navegadores resolvem `*.localhost` para a própria máquina, sem configurar nada. Os testes rodam sempre como instalação única, a menos que o próprio teste ligue o modo multi-clínica (`tests/integration/clinics.test.ts` e `clinic-routes.test.ts`).

## Produção

- DNS curinga `*.clinni.com.br` e certificado curinga apontando para a aplicação.
- `CLINNI_BASE_DOMAIN=clinni.com.br`.
- O proxy reverso deve repassar o `Host` original, ou definir `X-Forwarded-Host`.
- Conexões: cada clínica usa até `CLINIC_DB_POOL_MAX` conexões (padrão 5) **por processo**. Com muitas clínicas, some tudo e confira o limite do PostgreSQL, ou use um pool externo (PgBouncer).
- Backup: um `pg_dump` do banco inteiro cobre todas as clínicas. Para restaurar uma clínica só: `pg_restore --schema=clinic_<endereço>`.

## Ainda falta (próximas etapas)

- **WhatsApp por clínica.** As credenciais da Meta ainda são uma só por instalação. Por isso `WHATSAPP_PROVIDER=cloud_api` é **recusado** com `CLINNI_BASE_DOMAIN` (todas as clínicas enviariam pelo mesmo número). Falta: número e credenciais por clínica no cadastro, e o webhook encaminhar pelo `phone_number_id`.
- **Chave de cifragem por clínica.** Hoje a `DATA_ENCRYPTION_KEY` é a mesma para todas. Os dados continuam separados por schema, mas uma chave por clínica reduz o impacto de um vazamento.
- **IA e limite de custo por clínica.** A chave da Anthropic é uma só. O limite mensal já é por clínica, porque é configurado no banco de cada uma.
- **Logotipo e página “Dados da clínica”.** Hoje o nome vem do cadastro (`clinic:rename`).
- **Painel da WYSEX** para criar e acompanhar clínicas pela interface (hoje é pela linha de comando).
- **Domínio próprio da clínica** (`crm.bellavita.com.br`), além do subdomínio.
