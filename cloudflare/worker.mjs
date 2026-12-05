/**
 * Entrada do worker no Cloudflare: o servidor gerado pelo OpenNext
 * (`.open-next/worker.js`, criado no build) mais o agendador.
 *
 * O Cron Trigger do wrangler.jsonc chama `scheduled` a cada 5 minutos, que
 * dispara o ciclo de automação (lembretes, acompanhamentos, fila do
 * assistente e reenvios) pela própria aplicação, com o CRON_SECRET — o mesmo
 * caminho de um agendador externo (docs/operacao.md).
 */
import openNextWorker from "../.open-next/worker.js";

const worker = {
  fetch: openNextWorker.fetch,

  async scheduled(_controller, env, ctx) {
    if (!env.CRON_SECRET) {
      console.warn(JSON.stringify({ level: "warn", msg: "jobs.automation.cron_secret_missing" }));
      return;
    }
    const request = new Request("https://clinni.internal/api/jobs/automation", {
      method: "POST",
      headers: { authorization: `Bearer ${env.CRON_SECRET}` },
    });
    ctx.waitUntil(
      env.WORKER_SELF_REFERENCE.fetch(request).then(async (response) => {
        if (!response.ok) {
          console.error(JSON.stringify({ level: "error", msg: "jobs.automation.cron_failed", status: response.status }));
        }
        await response.body?.cancel();
      }),
    );
  },
};

export default worker;
