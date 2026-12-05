"use client";

import { useState } from "react";

import type { ActionResult } from "@/lib/action-result";

import { useAction, type UseActionOptions } from "./use-action";
import { useResetOnHide } from "./use-reset-on-hide";

/**
 * Diálogo com formulário: estado de abertura + Server Action (`useAction`),
 * fechando após salvar. O Radix só chama `onOpenChange` quando o próprio
 * diálogo fecha (Esc, clique fora, "Fechar"); ao fechar por código (Cancelar,
 * após salvar) a limpeza seria pulada. Aqui todo fechamento passa pelo mesmo
 * caminho: limpa os erros da action e chama `onClose` (estado local do
 * formulário). Use o `setOpen` devolvido no `onOpenChange` e no Cancelar.
 * Também fecha o diálogo quando a página é ocultada (ver `useResetOnHide`).
 */
export function useDialogAction<TArgs extends unknown[], TData>(
  action: (...args: TArgs) => Promise<ActionResult<TData>>,
  options: UseActionOptions<TData> & { onClose?: () => void } = {},
) {
  const [open, setOpenState] = useState(false);
  const result = useAction(action, {
    ...options,
    onSuccess: (data) => {
      // Sucesso já limpa os erros da action; falta o estado local.
      setOpenState(false);
      options.onClose?.();
      options.onSuccess?.(data);
    },
  });

  const setOpen = (next: boolean) => {
    setOpenState(next);
    if (!next) {
      result.reset();
      options.onClose?.();
    }
  };
  useResetOnHide(() => setOpen(false));

  return { ...result, open, setOpen };
}
