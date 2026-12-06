/**
 * Política de antecedência para remarcar ou cancelar pelo assistente.
 *
 * Em cima da hora (menos de `noticeHours` antes do horário), a mudança fica com
 * a equipe: a vaga dificilmente é reaproveitada e a clínica pode ter regra
 * própria (taxa, encaixe). Zero desliga a política.
 */
export function tooLateToChange(startsAt: Date | string | null | undefined, now: Date, noticeHours: number): boolean {
  if (!noticeHours || !startsAt) return false;
  const time = new Date(startsAt).getTime();
  if (!Number.isFinite(time)) return false;
  return time - now.getTime() < noticeHours * 60 * 60_000;
}

export function lateChangeReason(kind: "reschedule" | "cancel", noticeHours: number): string {
  return `${kind === "cancel" ? "Cancelamento" : "Remarcação"} pedido com menos de ${noticeHours}h de antecedência`;
}
