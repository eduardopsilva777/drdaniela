# Auditoria completa — Cloudflare Workers (05/12/2026)

Escopo: a Clinni já no ar no Cloudflare Workers (OpenNext + Hyperdrive + Supabase em São Paulo). Quatro frentes: segurança, dados e rotinas automáticas, comportamento no Workers e telas/acessibilidade. A IA (assistente do WhatsApp) teve auditoria própria; os achados dela entram na fase seguinte, de desenvolvimento da IA.

Escala: **Crítica** · **Alta** · **Média** · **Baixa**.

**Resultado:** um achado crítico (ninguém conseguia entrar no sistema no Workers), corrigido e conferido no ar. Os demais corrigidos, salvo os marcados como pendentes.

## Segurança

| # | Severidade | Achado | Situação |
| --- | --- | --- | --- |
| S1 | Crítica | **Login impossível no Workers.** O Argon2id (hash-wasm) compilava WebAssembly na hora, o que o Workers proíbe. A verificação engolia o erro e respondia "senha incorreta" — e a tentativa ainda contava para o bloqueio. | **Corrigido:** o build extrai o WebAssembly para arquivos `.wasm` importados (`scripts/cloudflare-hash-wasm.mjs`); a verificação só trata hash malformado como senha errada, o resto vira erro. Conferido no ar (workerd local e produção, ~170–560 ms de CPU por login). |
| S2 | Alta | **Corrida no limite de tentativas.** Várias tentativas em paralelo passavam pela mesma contagem antes de qualquer falha ser gravada. | **Corrigido:** reserva da tentativa sob trava por e-mail (`pg_advisory_xact_lock`) antes de conferir a senha; vale para login e troca de senha. |
| S3 | Média | **IP falsificável e limite por IP desligado no Cloudflare.** O IP vinha do X-Forwarded-For mesmo sem proxy confiável; no Workers o limite por IP ficava desligado (Argon2 é caro: abuso de CPU). | **Corrigido:** IP só de fonte confiável — `CF-Connecting-IP` no Workers, X-Forwarded-For só com `TRUST_PROXY`; sem fonte, nenhum IP. Limite por IP sempre ativo no Workers. |
| S4 | Média | **Bloqueio proposital da conta.** Errar 5 vezes a senha de alguém trancava a pessoa por 15 min. | **Corrigido:** com IP confiável, quem entra de um IP onde já entrou com sucesso (30 dias) só é barrado pelas falhas desse IP. |
| S5 | Média | **Sessão mantida após troca de senha.** O token antigo seguia válido. | **Corrigido:** todas as sessões encerradas e uma nova criada (novo cookie). |
| S6 | Média | **Conversa ligada ao telefone antigo.** Trocando o telefone de paciente/lead, a conversa do número antigo continuava ligada a ele (o assistente veria agendamentos de outra pessoa). | **Corrigido:** desliga a conversa antiga, liga a do número novo; o assistente confere o vínculo antes de usar. |
| S7 | Média | **Apagamento LGPD incompleto.** Ficavam detalhes de tarefas (resumo do encaminhamento), motivo do encaminhamento e anotações do assistente. | **Corrigido** e testado. |
| S8 | Média | **Webhook sem conferir o número.** Eventos de outro número da mesma conta Meta eram aceitos. | **Corrigido:** filtra por `WHATSAPP_PHONE_NUMBER_ID`. |
| S9 | Baixa | **Auditoria apagável com TRUNCATE** (direto ou em cascata). | **Corrigido:** trigger por comando (migração `20261205120000`). **Pendente:** aplicar no Supabase (`npm run cf:migrate`). |
| S10 | Baixa | **Testes da base de conhecimento fora do limite de gasto com IA.** | **Corrigido:** respeitam e entram no limite mensal; no máximo 30 por pessoa por hora. |
| S11 | Baixa | **Memória de endereços de clínicas inundável** (endereços aleatórios expulsavam as clínicas reais). | **Corrigido:** listas separadas, com descarte do mais antigo. |
| S12 | Baixa | Cabeçalho `Cross-Origin-Resource-Policy` ausente. | **Corrigido** (`same-origin`). |

## Dados e rotinas automáticas

| # | Severidade | Achado | Situação |
| --- | --- | --- | --- |
| D1 | Alta | **Cache de consultas do Hyperdrive ligado.** Leituras logo após escritas podiam vir com até ~75 s de atraso (sessão encerrada ainda valendo, listas antigas, checagem de duplicidade errada). | **Corrigido:** cache desligado no Hyperdrive em uso e no script de criação. |
| D2 | Média | **Webhook respondia 200 mesmo com evento falho** (a Meta não reenviava). | **Corrigido:** 500 quando algum evento falha; os já processados são ignorados na reentrega. |
| D3 | Média | **Tempo esgotado no envio gerava reenvio** (a Meta pode ter aceitado: mensagem duplicada). | **Corrigido:** tempo esgotado = resultado desconhecido, sem reenvio automático; a equipe confere (tarefa). |
| D4 | Média | **Lembretes de retorno acumulados** com o WhatsApp desligado sairiam todos fora de hora ao ligar. | **Corrigido:** atrasados mais de 3 dias são cancelados; o retorno segue na lista de retornos. |
| D5 | Baixa | Acompanhamentos da IA com falha temporária nunca eram reenviados; primeiro envio interrompido ficava pendente para sempre. | **Corrigido:** reenvio inclui acompanhamentos (só texto); envio interrompido vira falha com tarefa para a equipe. |
| D6 | Baixa | Painel: "agendamentos hoje" parava em 30. | **Corrigido:** contagem à parte. |
| D7 | Baixa | Duas marcações simultâneas podiam "ganhar" o mesmo retorno; remarcações simultâneas davam erro genérico. | **Corrigido:** atualização condicional e mensagem clara. |
| D8 | Baixa | Lembrete com erro inesperado repetia para sempre. | **Corrigido:** conta tentativas; esgotadas, falha com tarefa. |
| D9 | Baixa | Janela de envio com início depois do fim parava os lembretes. | **Corrigido:** validação na configuração. |
| D10 | Baixa | Lead marcado como perdido mantinha horário na agenda. | **Corrigido:** exige cancelar ou concluir o agendamento antes. |
| D11 | Baixa | Lembrete em envio durante uma remarcação podia sair com o horário antigo. | **Pendente** (janela de segundos; baixo impacto). |
| D12 | Média (inativo) | **Várias clínicas no Workers não funcionam** (cadastro de clínicas usa conexão global e `DATABASE_URL`). | **Pendente:** hoje o Workers roda com uma clínica. Ver [hospedagem.md](hospedagem.md). |
| D13 | Alta (inativo) | **Fila da IA dentro do webhook** passa do limite de 30 s do Workers; execuções cortadas voltavam sem limite de tentativas. | **Fase da IA** (fila primeiro, tentativas limitadas). Inativo enquanto WhatsApp e IA estão desligados no Workers. |

## Telas e acessibilidade

| # | Severidade | Achado | Situação |
| --- | --- | --- | --- |
| U1 | Média | Configurações do assistente e teste de pergunta falhavam sem mensagem visível. | **Corrigido:** aviso + foco no primeiro campo com erro (todas as telas que usam `useAction`). |
| U2 | Média | Diálogos reabriam com os erros e valores da tentativa anterior. | **Corrigido:** `useDialogAction` limpa tudo em qualquer fechamento (lead, paciente, procedimento, equipe, modelos, base, protocolos, cuidados, agendamento). |
| U3 | Média | Quadro de leads: o cartão inteiro arrastava, atrapalhando o teclado e o leitor de tela. | **Corrigido:** botão próprio de arrastar em cada cartão. |
| U4 | Média | A recepção abria o assistente numa aba sem permissão. | **Corrigido:** só aparecem as abas do perfil; abre na primeira permitida. |
| U5 | Média | WhatsApp: conversa longa empurrava a página e abria na mensagem mais antiga. | **Corrigido:** rolagem própria, abre na mais recente. |
| U6 | Baixa | Diálogos com valores antigos ao ocultar a página. | **Corrigido** (junto com U2). |
| U7 | Baixa | Sem tela de erro geral e sem "não encontrado" dentro da área logada. | **Corrigido.** |
| U8 | Baixa | Contorno de foco fraco (contraste). | **Corrigido:** cor cheia nos componentes base. |
| U9 | Baixa | Diálogos altos cortados em telas pequenas. | **Corrigido:** altura máxima com rolagem. |
| U10–U13 | Baixa | Erros silenciosos na conversão de lead, busca que não seguia o endereço, listas sem ligação de erro para leitor de tela, menu móvel que não fechava. | **Corrigidos.** |
| U14 | Baixa | Textos técnicos em inglês nos registros do assistente; "dia(s)". | **Corrigido:** rótulos em português e plural correto. |
| U15 | Baixa | Cores fora do padrão visual na agenda e nas mensagens automáticas da ficha do paciente. | **Corrigido.** |
| U16 | Baixa | Painel inicial contava só as consultas exibidas (máx. 30), não o dia inteiro. | **Corrigido.** |

# IA do WhatsApp — travas de segurança v2 (05/12/2026)

Auditoria própria da IA: 15 achados. Primeira entrega, a de maior risco: segurança do paciente.

| # | Severidade | Achado | Situação |
| --- | --- | --- | --- |
| IA1 | Alta | **Urgência de saúde ignorada com a equipe atendendo** (e com a IA desligada, que é o padrão). | **Corrigido:** a checagem de urgência roda antes de tudo nos dois motores. Abre tarefa urgente sempre; o aviso de segurança (SAMU 192) sai no máximo a cada 6 h por conversa. Lista de sinais ampliada com complicações estéticas (pele branca após preenchimento, mancha roxa que se espalha, bolhas, visão dupla, dificuldade para engolir, garganta fechando, reação alérgica forte, pus, febre). |
| IA2 | Alta | Pergunta de saúde respondida com o texto do próprio modelo. | **Corrigido:** vai sempre o texto aprovado pela clínica. Nova checagem barra remédio, dose, pomada, compressa e frases como "é normal inchar" quando não estão na base aprovada. |
| IA7 | Média | Checagem de preço e promessas fácil de driblar. | **Corrigido:** valor sem "R$" ("fica 350 no pix"), parcela ("12x de 99"), número de parcelas, desconto/grátis/brinde/promoção sem fonte, "confirmado"/"te espero" sem ação concluída, link comparado por inteiro. |
| IA12 | Baixa | "ok, vou ver com meu marido" contava como confirmação; "não confirmo" confirmava presença. | **Corrigido.** |
| IA3 | Alta | Mensagem enviada durante uma resposta esperava o próximo ciclo (até 5 min) e repetia a resposta anterior, com nova apresentação. | **Corrigido:** espera de 3 s no webhook (rajada vira uma resposta só); ao terminar, a fila puxa na hora as mensagens da mesma conversa; histórico montado com todas as mensagens até agora, separando só o que nenhuma execução tratou. |
| IA4 / D13 | Alta (inativo) | No Workers, o segundo plano é cortado em 30 s; execução cortada voltava à fila sem limite. Vaga do limitador de chamadas à IA ficava presa. | **Parcial:** execução cortada mais de 3 vezes para, a equipe assume e o contato é avisado; vaga do limitador volta sozinha após o tempo limite. **Pendente:** fila do Cloudflare (Queues) antes de ligar WhatsApp e IA no Workers. |
| IA5 | Média-alta | Agendamento confirmado não era à prova de repetição (turno refeito após queda). | **Corrigido:** agendar, remarcar e cancelar reconhecem a ação já feita e contam como concluída. |
| IA13 | Baixa | Nova tentativa do turno repetia observação e oportunidade na linha do tempo do lead. | **Corrigido.** |
| IA14 | Baixa | `register_lead` contava ao modelo que existe outro cadastro com o mesmo nome (consulta de "fulana é cliente?"). | **Corrigido:** checagem uma vez por conversa, só para a equipe. |
| IA9 | Alta | Celular com e sem o 9º dígito virava duas pessoas: conversa separada, paciente sem vínculo e o "PARAR" não valia para o cadastro (risco LGPD). Lembretes e limite de mensagens também comparavam o número exato. | **Corrigido:** `phoneVariants` em vínculo, conversa, descadastro, lembretes, limite e duplicidade de cadastro. |
| IA6 | Média | Mensagem do contato com quebra de linha podia imitar fala da equipe ou aviso do sistema no histórico. | **Corrigido:** cada mensagem vai em `<msg>` e os avisos do servidor em `<aviso_do_sistema>`; regra 7 atualizada. |
| IA8 | Média | Telefone de mais de um paciente: o contexto ainda levava nome, agenda, retornos e último atendimento de uma delas; a IA podia listar agenda e confirmar presença. | **Corrigido:** nada pessoal no contexto e ferramentas de agenda/presença/retorno recusadas; vale também no acompanhamento. |
| IA11 | Média (custo) | Cada chamada do mesmo turno (2 a 5) pagava de novo o contexto inteiro do contato (base, histórico, notas). | **Corrigido:** cache automático da conversa, além do cache fixo das instruções. |
| IA15 | Baixa | Dava para cancelar ou remarcar pela IA minutos antes do horário; confirmar um agendamento não conferia se a clínica tinha desligado o agendamento. | **Corrigido:** antecedência configurável (padrão 24 h, 0 desliga) — em cima da hora a equipe assume; trava repetida no servidor na confirmação. |
| IA10 | Média | Áudio, foto e toque em botão não geravam resposta nem tarefa (o PARAR pelo botão do lembrete era ignorado). | **Corrigido:** botões e listas viram texto; áudio, foto, vídeo e documento recebem aviso pedindo texto (mensagem configurável) e viram tarefa — urgente para foto/vídeo de paciente; a legenda é lida. O conteúdo da mídia continua sem download (próximo passo, se a clínica quiser ver no Clinni). |

# Auditoria técnica — preparação para produção (02/11/2026)

Escopo: todo o conjunto de alterações não commitadas (etapas 2–8), segurança da aplicação e prontidão operacional. Sem funcionalidades novas: as mudanças abaixo corrigem riscos ou dão suporte à operação (rotação de chave, avisos de configuração).

Escala: **Crítica** (exploração imediata, dano grave) · **Alta** · **Média** · **Baixa** · **Informativa**.

**Resultado:** nenhum achado crítico ou alto. Cinco médios (quatro corrigidos, um operacional pendente na hospedagem), oito baixos corrigidos e itens informativos documentados.

## Achados

| # | Severidade | Achado | Situação |
| --- | --- | --- | --- |
| 1 | Média | **Dados pessoais podiam chegar aos logs de produção.** O Prisma, com `log: ["error"]`, imprime erros por conta própria, fora da redação (erros de validação incluem os argumentos da consulta); e mensagens de restrição do PostgreSQL repetem a linha (`Failing row contains (…nome…)`, `Key (phone)=(…)`), com nomes que a redação não mascarava. | **Corrigido:** Prisma sem saída própria e `errorFormat: "minimal"` em produção; redação omite os valores das mensagens de restrição (testado com CHECK, UNIQUE e EXCLUDE). |
| 2 | Média | **Chave de cifragem das observações sem caminho de rotação.** Um vazamento da `DATA_ENCRYPTION_KEY` não podia ser corrigido sem perder a leitura de todas as observações. | **Corrigido:** leitura com chave anterior (`DATA_ENCRYPTION_KEY_PREVIOUS`) e `npm run data:rotate-key` (simulação por padrão, atualização condicional, nunca altera nota ilegível, auditado). Procedimento em [operacao.md](operacao.md#rotação-da-data_encryption_key). |
| 3 | Média | **Troca de senha sem limite de tentativas.** Uma sessão sequestrada permitia testar a senha atual sem limite (para tomar a conta). | **Corrigido:** mesmo limite do login (5 falhas/15 min por e-mail; por IP com `TRUST_PROXY`), falhas auditadas e contadas também para o login. |
| 4 | Média | **Testes de integração apagam o banco de `TEST_DATABASE_URL`** (TRUNCATE em todas as tabelas) com uma única trava (“diferente de `DATABASE_URL`”). Uma configuração errada em CI apontando para produção destruiria os dados. | **Corrigido:** recusa bancos sem “test” no nome e `NODE_ENV=production` (na preparação global e em cada arquivo). |
| 5 | Média | **Fila de lembretes sem agendador.** O endpoint existe, mas nada o chama em produção: nenhum lembrete seria processado automaticamente. | **Documentado** (crontab, systemd, Vercel, GitHub Actions) e **aviso na inicialização** sem `CRON_SECRET`. **Pendente:** configurar na hospedagem. |
| 6 | Baixa | Exportação de dados do paciente (GET autenticado por cookie) podia ser disparada por um link de outro site clicado pela administração (download + registro de exportação indevido). | **Corrigido:** navegações de outros sites são recusadas (`Sec-Fetch-Site`). |
| 7 | Baixa | Assinatura do webhook calculada sobre o texto já decodificado, não sobre os bytes recebidos. | **Corrigido:** HMAC sobre os bytes brutos (testado com acentos). |
| 8 | Baixa | O servidor de desenvolvimento imprimia os argumentos das Server Actions no terminal (texto de mensagens, buscas por nome, motivos de cancelamento). | **Corrigido:** `logging.serverFunctions: false`. Senhas nunca apareceram (FormData é impresso como `{}`). |
| 9 | Baixa | O seed cria contatos fictícios com consentimento de WhatsApp e telefones de formato válido, que podem pertencer a pessoas reais; com a API oficial configurada nesse banco, lembretes iriam a terceiros. | **Corrigido:** o seed recusa `WHATSAPP_PROVIDER=cloud_api`; homologar em banco separado ([whatsapp.md](whatsapp.md)). |
| 10 | Baixa | `npm run db:reset` usava `--force` (apaga o banco sem confirmação). | **Corrigido:** o Prisma pede confirmação. |
| 11 | Baixa | CLI `shadcn` em `dependencies` (só o CSS dele é usado, no build): 6 alertas do `npm audit` na árvore de produção. | **Corrigido:** movido para `devDependencies`; `npm audit --omit=dev`: 0 vulnerabilidades. |
| 12 | Baixa | Conversão de formulário aceitava chaves `__proto__`/`constructor` (sem impacto explorável encontrado; defesa em profundidade). | **Corrigido** e testado. |
| 13 | Baixa | Teste de redação usava um e-mail com aparência de real (`@gmail.com`). | **Corrigido** (domínio de exemplo). |
| 14 | Informativa | Código sem uso e duplicado: 6 exports sem referência, helper de query string repetido em 4 arquivos, lista de tipos de interação em 3 lugares, relógio divergente em uma action. | **Corrigido.** Componentes de UI sem uso — `scroll-area`, `switch`, `tabs`, `toggle-group`, `toggle` (novos) e `alert`, `badge`, `breadcrumb`, `card` (etapa 1) — **mantidos**: excluir arquivos não rastreados é irreversível e depende da sua autorização. |
| 15 | Informativa | A migration `20261031180000_crm_modules` remove `lead_interactions`, `return_reminders` e `patients.archived_at` (este depois de migrado para `is_active`). | **Sem perda:** o código da etapa 1 nunca gravou nessas tabelas. Só exigiria cuidado em um ambiente com dados inseridos manualmente nelas. Schema e banco conferidos sem *drift*. |
| 16 | Informativa | 19 alertas moderados do `npm audit` em ferramentas de desenvolvimento (cadeia do ESLint/shadcn). | Não vão para produção; acompanhar atualizações (as correções propostas pelo npm são *breaking*). |
| 17 | Informativa | CSP com `'unsafe-inline'` em scripts (exigência do Partial Prerendering). | Risco residual aceito (etapa 1); nenhum HTML injetado com dados foi encontrado e o React escapa todo o conteúdo. |
| 18 | Informativa | Isolamento por perfil, não por profissional: quem tem acesso a pacientes vê todos. | Decisão de produto para clínica única; observações clínicas seguem restritas e auditadas. |

## Verificado sem achados

- **Segredos:** nenhuma chave, token ou credencial real nos arquivos versionáveis; `.env*` ignorado (exceto o exemplo, com valores de desenvolvimento documentados).
- **Dados pessoais:** só dados fictícios (domínio `.test`, sobrenome “Demo”) em seed e testes.
- **Arquivos temporários/binários:** nenhum no conjunto a commitar.
- **Autenticação e sessões:** token de 256 bits (banco guarda o SHA-256), cookie `__Host-`/`HttpOnly`/`SameSite=Lax`/`Secure`, expiração absoluta e por inatividade, invalidação ao desativar conta, redefinir ou trocar senha, proteção contra *open redirect* e enumeração de contas.
- **Autorização:** das 42 Server Actions, 39 passam por `runAction` (sessão + permissão) e as de login, logout e troca da própria senha têm checagem própria; as 31 consultas exigem a permissão junto ao dado; os serviços conferem de novo. Arquivos `"use server"` só exportam funções assíncronas (e tipos).
- **Entradas:** todas as actions validam com Zod (IDs como UUID, limites de tamanho); consultas SQL cruas usam *tagged templates* parametrizados.
- **CSRF:** Server Actions com verificação de origem do Next.js; rotas sem cookie usam assinatura (webhook) ou segredo (cron).
- **XSS:** nenhum `dangerouslySetInnerHTML` com dados (o único é o estilo estático do gráfico); links dinâmicos só com UUIDs/datas; nenhum `target=_blank`.
- **Webhooks:** HMAC em tempo constante, limite de 1 MB, deduplicação por evento, reprocessamento só do que falhou, payload não armazenado.
- **Migrations:** schema válido e idêntico ao banco migrado.

# Consolidação de 04/11/2026

Revisão do que foi commitado em `7a2797b` (fila do assistente, rotação completa da chave, decifragem na ficha e na exportação, leitura do webhook limitada a 1 MB, remarcação/cancelamento concorrentes, bloqueio de reenvio de texto apagado/ilegível) e em `75c1a89` (deploy no Cloudflare). As correções do `7a2797b` foram conferidas no código e cobertas pelos testes existentes (307 na linha de base, todos passando).

| # | Severidade | Achado | Situação |
| --- | --- | --- | --- |
| 19 | Alta | `next.config.ts` importava `@opennextjs/cloudflare` (dependência de desenvolvimento) em todo `next dev`/`build`/`start`. Em produção Node.js sem dependências de desenvolvimento, a importação falha como rejeição não tratada, o que pode encerrar o processo; com elas instaladas, o simulador do Cloudflare (workerd) era iniciado dentro do servidor de produção. | **Corrigido:** só com `OPENNEXT_CLOUDFLARE_DEV=1` em desenvolvimento, com falha tratada. |
| 20 | Média | `npm run lint` falhava (8.812 apontamentos) por analisar o bundle gerado em `.open-next/`. | **Corrigido:** `.open-next/**` e `.wrangler/**` ignorados. |
| 21 | Média | Argon2id trocado de `@node-rs/argon2` (nativo) para `hash-wasm` para o Workers. Mesmo algoritmo e parâmetros (hashes compatíveis nos dois sentidos, verificado), porém ~2,3× mais lento e executado na thread principal (logins simultâneos em fila). | **Documentado** em [hospedagem.md](hospedagem.md) com a recomendação de voltar ao nativo na hospedagem Node.js (não alterado: decisão da clínica). |
| 22 | Média | Deploy no Workers sem validação: empacotamento falhou; `after()` limitado a 30 s (`waitUntil`) não comporta o atendimento com IA; Prisma exigiria Hyperdrive. | **Documentado** ([hospedagem.md](hospedagem.md)); recomendação: Node.js. README corrigido (não descreve mais o deploy no Workers como funcional). |
| 23 | Baixa | A checagem de identidade não reconhecia "Dra." com ponto ("Aqui é a Dra. Daniela"). | **Corrigido** e testado (vale para os motores guiado e agente). |
| 24 | Informativa | `npm audit` (desenvolvimento): 4 altos e 19 moderados nas cadeias do `shadcn`, ESLint e `@opennextjs/cloudflare`; produção sem vulnerabilidades. | Acompanhar; as correções propostas pelo npm são *breaking*. |

Validação final: lint, typecheck, 375 testes (unitários + integração com PostgreSQL), migrations sem *drift*, `npm audit --omit=dev` sem vulnerabilidades, build de produção e verificação visual (sem rolagem horizontal) em 390, 768 e 1440 px.
