import "server-only";

import { phoneVariants } from "@/lib/phone";
import type { DbExecutor } from "@/server/db/prisma";

/**
 * Depois de trocar o telefone de um paciente ou lead: a conversa do número
 * antigo deixa de apontar para ele (o número pode ser de outra pessoa agora, e
 * o assistente veria os agendamentos e dados dele), e a conversa do número
 * novo, se existir e estiver livre, passa a apontar. Devolve quantas conversas
 * foram desligadas.
 */
export async function relinkConversationsAfterPhoneChange(
  db: DbExecutor,
  subject: { patientId: string } | { leadId: string },
  phone: string,
  options: { linkNew?: boolean } = {},
): Promise<number> {
  const linkNew = options.linkNew ?? true;
  // A conversa pode estar no número com ou sem o nono dígito do celular.
  const variants = phoneVariants(phone);
  if ("patientId" in subject) {
    const { patientId } = subject;
    const unlinked = await db.whatsAppConversation.updateMany({
      where: { patientId, contactPhone: { notIn: variants } },
      data: { patientId: null },
    });
    if (linkNew) {
      await db.whatsAppConversation.updateMany({ where: { contactPhone: { in: variants }, patientId: null }, data: { patientId } });
    }
    return unlinked.count;
  }
  const { leadId } = subject;
  const unlinked = await db.whatsAppConversation.updateMany({
    where: { leadId, contactPhone: { notIn: variants } },
    data: { leadId: null },
  });
  if (linkNew) {
    await db.whatsAppConversation.updateMany({ where: { contactPhone: { in: variants }, leadId: null }, data: { leadId } });
  }
  return unlinked.count;
}
