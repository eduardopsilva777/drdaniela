"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import type { ActionResult, FieldErrors } from "@/lib/action-result";

export interface UseActionOptions<TData> {
  /** Executado após sucesso (ex.: fechar o diálogo). */
  onSuccess?: (data: TData) => void;
  /** Mensagem de sucesso; usa a mensagem do servidor quando omitida. */
  successMessage?: string | false;
}

/**
 * Executa uma Server Action dentro de uma transição, expondo `pending`, erros de
 * campo e feedback por toast. Usado com `onSubmit` (e não `<form action>`) para
 * que os campos não sejam limpos quando a validação falha. Com erros de campo,
 * o toast avisa (mesmo que o formulário não mostre algum deles) e o foco vai
 * para o primeiro campo marcado como inválido do formulário enviado.
 */
export function useAction<TArgs extends unknown[], TData>(
  action: (...args: TArgs) => Promise<ActionResult<TData>>,
  options: UseActionOptions<TData> = {},
) {
  const [pending, startTransition] = useTransition();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [meta, setMeta] = useState<Record<string, string> | undefined>();
  // Formulário de onde partiu o envio (o foco está no botão ou no campo ao enviar).
  const formRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    if (!fieldErrors) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [fieldErrors]);

  function run(...args: TArgs) {
    formRef.current = document.activeElement instanceof HTMLElement ? document.activeElement.closest("form") : null;
    startTransition(async () => {
      let result: ActionResult<TData> | undefined;
      try {
        result = await action(...args);
      } catch {
        result = { ok: false, error: "Falha de conexão com o servidor. Verifique a internet e tente de novo." };
      }
      // A action redirecionou (ex.: após a troca obrigatória de senha): nada a exibir.
      if (!result) return;

      if (result.ok) {
        setFieldErrors(undefined);
        setError(undefined);
        setMeta(undefined);
        const message = options.successMessage === false ? undefined : (options.successMessage ?? result.message);
        if (message) toast.success(message);
        options.onSuccess?.(result.data);
        return;
      }

      setFieldErrors(result.fieldErrors);
      setError(result.error);
      setMeta(result.meta);
      // Erros de validação já chegam como "Revise os campos destacados."; erros de
      // regra com campo (ex.: procedimento obrigatório) trazem a frase específica.
      toast.error(result.error || "Revise os campos destacados.");
    });
  }

  function reset() {
    setFieldErrors(undefined);
    setError(undefined);
    setMeta(undefined);
  }

  return { run, pending, fieldErrors, error, meta, reset };
}
