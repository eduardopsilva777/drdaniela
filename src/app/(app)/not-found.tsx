import Link from "next/link";

import { PageContainer, Panel } from "@/components/layout/page";
import { buttonVariants } from "@/components/ui/button";

/**
 * Registro ou página inexistente dentro da área logada (ex.: paciente ou lead
 * removido): mantém a barra lateral, em vez da página "não encontrada" geral.
 */
export default function AppNotFound() {
  return (
    <PageContainer>
      <Panel className="max-w-2xl p-6 sm:p-8">
        <h1 className="text-title-2 text-foreground">Página não encontrada</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          O endereço pode estar incorreto, ou o registro foi removido ou não pertence a esta clínica. Use o menu para
          continuar.
        </p>
        <Link href="/dashboard" className={buttonVariants({ className: "mt-6" })}>
          Ir para o dashboard
        </Link>
      </Panel>
    </PageContainer>
  );
}
