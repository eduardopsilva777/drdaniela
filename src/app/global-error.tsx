"use client";

import { RotateCcw } from "lucide-react";
import { useLayoutEffect } from "react";

import { applyThemePreference, readThemePreference } from "@/components/theme/theme";
import { Button, buttonVariants } from "@/components/ui/button";

import "./globals.css";

/**
 * Erro no layout raiz (ou em algo acima da área logada, como o login). Substitui
 * o layout raiz quando ativo, por isso tem o próprio `<html>` e `<body>`. Não
 * exibe detalhes técnicos; o código de referência ajuda o suporte a achar o log.
 */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  // Este documento substitui o layout raiz, sem o script de tema do <head>: reaplica a preferência salva.
  useLayoutEffect(() => applyThemePreference(readThemePreference()), []);

  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <title>Erro — Clinni</title>
      </head>
      <body className="min-h-dvh bg-background text-foreground">
        <main role="alert" className="flex min-h-dvh flex-col items-start justify-center gap-6 px-6 py-16 sm:px-16">
          <div className="space-y-3">
            <h1 className="text-title-1 text-foreground">Não foi possível abrir a Clinni</h1>
            <p className="max-w-[52ch] text-[0.9375rem] leading-relaxed text-muted-foreground">
              Algo falhou ao carregar o sistema. Tente novamente; se o problema continuar, informe o código abaixo à
              administração da clínica.
            </p>
            {error.digest ? (
              <p className="text-xs text-muted-foreground">
                Código de referência: <span className="text-foreground tabular-nums">{error.digest}</span>
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-3">
            <Button size="lg" onClick={() => retry()}>
              <RotateCcw aria-hidden />
              Tentar novamente
            </Button>
            {/* Link comum (e não next/link): recarrega a página inteira, inclusive o layout que falhou. */}
            <a href="/dashboard" className={buttonVariants({ size: "lg", variant: "outline" })}>
              Ir para o dashboard
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
