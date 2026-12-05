import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient, type Prisma } from "@/generated/prisma/client";

/**
 * Fábrica do Prisma Client (Prisma 7 + driver adapter `pg`).
 *
 * Sem `server-only` de propósito: também é usada por scripts de linha de
 * comando (seed, criação de usuário) e testes. Na aplicação, use `getDb()`.
 */
export function createPrismaClient(
  connectionString: string,
  options: {
    log?: Prisma.LogLevel[];
    errorFormat?: Prisma.ErrorFormat;
    /**
     * Schema da clínica (multi-clínica). Vale para as consultas do Prisma E
     * para o SQL escrito à mão: cada conexão do pool nasce com o
     * `search_path` só nesse schema — sem `public` como reserva, para que uma
     * tabela ausente dê erro em vez de ler dados de outro lugar.
     */
    schema?: string;
    /** Conexões no pool (padrão do `pg`: 10). */
    maxConnections?: number;
  } = {},
) {
  const adapter = options.schema
    ? new PrismaPg(
        {
          connectionString: withoutSchemaParam(connectionString),
          options: `-c search_path=${assertSchemaName(options.schema)}`,
          max: options.maxConnections,
        },
        { schema: options.schema },
      )
    : new PrismaPg({ connectionString, max: options.maxConnections });
  return new PrismaClient({
    adapter,
    log: options.log ?? ["error"],
    errorFormat: options.errorFormat ?? "colorless",
  });
}

/** Só nomes simples (letras minúsculas, números, `_`): nunca entra texto livre no SQL. */
function assertSchemaName(schema: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error("Nome de schema inválido.");
  return schema;
}

/** O parâmetro `?schema=` é do Prisma CLI; na conexão da aplicação vale o `search_path`. */
function withoutSchemaParam(connectionString: string): string {
  const url = new URL(connectionString);
  url.searchParams.delete("schema");
  return url.toString();
}

export type DbClient = ReturnType<typeof createPrismaClient>;

/** Cliente ou transação — permite compor operações dentro de `$transaction`. */
export type DbExecutor = DbClient | Prisma.TransactionClient;
