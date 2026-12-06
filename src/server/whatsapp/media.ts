/**
 * Mensagens recebidas que não são texto.
 *
 * - Toque em botão (resposta a modelo, como "Confirmar presença") e respostas
 *   de listas/botões interativos viram texto normal.
 * - Áudio, foto, vídeo e documento: o Clinni não baixa nem mostra o conteúdo.
 *   A mensagem é guardada com um rótulo (e a legenda, se houver), o contato
 *   recebe um aviso pedindo texto e a equipe ganha uma tarefa.
 * - Figurinhas, reações e outros tipos ficam só registrados.
 */

export type InboundMedia = "AUDIO" | "IMAGE" | "VIDEO" | "DOCUMENT";

export const MEDIA_LABELS: Record<InboundMedia, string> = {
  AUDIO: "Áudio",
  IMAGE: "Foto",
  VIDEO: "Vídeo",
  DOCUMENT: "Documento",
};

/** Como o assistente se refere ao que recebeu ("Recebi seu áudio"). */
const MEDIA_MENTION: Record<InboundMedia, string> = {
  AUDIO: "seu áudio",
  IMAGE: "sua foto",
  VIDEO: "seu vídeo",
  DOCUMENT: "seu arquivo",
};

const MEDIA_BY_PROVIDER_TYPE: Record<string, InboundMedia> = {
  audio: "AUDIO",
  voice: "AUDIO",
  image: "IMAGE",
  video: "VIDEO",
  document: "DOCUMENT",
};

/** Tipos da Meta tratados como texto digitado pelo contato. */
export const TEXT_MESSAGE_TYPES: ReadonlySet<string> = new Set(["text", "button", "interactive"]);

export function inboundMediaType(providerType: string): InboundMedia | null {
  return MEDIA_BY_PROVIDER_TYPE[providerType] ?? null;
}

export function isInboundMedia(type: string): type is InboundMedia {
  return type in MEDIA_LABELS;
}

/** Texto guardado para a mídia (aparece assim na conversa): "[Foto] legenda". */
export function mediaBody(media: InboundMedia, caption: string | null): string {
  const label = `[${MEDIA_LABELS[media]}]`;
  const text = caption?.trim();
  return text ? `${label} ${text}` : label;
}

/** Só a legenda de uma mídia guardada com `mediaBody`. */
export function mediaCaption(media: InboundMedia, body: string): string {
  const label = `[${MEDIA_LABELS[media]}]`;
  return (body.startsWith(label) ? body.slice(label.length) : body).trim();
}

/** "seu áudio", "sua foto" ou, com tipos diferentes, "seus arquivos". */
export function mediaMention(media: readonly InboundMedia[]): string {
  const kinds = [...new Set(media)];
  if (kinds.length === 1) {
    const kind = kinds[0]!;
    if (media.length === 1) return MEDIA_MENTION[kind];
    return { AUDIO: "seus áudios", IMAGE: "suas fotos", VIDEO: "seus vídeos", DOCUMENT: "seus arquivos" }[kind];
  }
  return "seus arquivos";
}
