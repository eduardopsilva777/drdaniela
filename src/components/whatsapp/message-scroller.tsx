"use client";

import { useLayoutEffect, useRef, type ComponentProps } from "react";

/**
 * Lista de mensagens com rolagem própria: abre na mensagem mais recente e volta
 * para ela quando chega mensagem nova (`lastKey` = id da última mensagem).
 */
export function MessageScroller({ lastKey, ...props }: ComponentProps<"ol"> & { lastKey?: string }) {
  const ref = useRef<HTMLOListElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [lastKey]);

  return <ol ref={ref} {...props} />;
}
