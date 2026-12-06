import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// Cache de páginas: só o que foi pré-renderizado no build (sem revalidação —
// a Clinni não usa ISR). Sem cache configurado, todo acesso a uma página com
// pré-renderização parcial (ex.: /login) era tratado como ausente e o Next
// regenerava a casca estática compartilhando o trabalho entre requisições, o
// que no Workers trava a resposta (promessa presa a outra requisição).
export default defineCloudflareConfig({
	incrementalCache: staticAssetsIncrementalCache,
	// Sem interceptação: ela entregaria só a casca estática, sem as partes
	// dinâmicas (o formulário de login ficava em esqueleto). Com o Next
	// atendendo, a casca vem do cache e o restante é renderizado na hora.
	enableCacheInterception: false,
});
