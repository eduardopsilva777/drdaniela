import type { AssistantState } from "./state";
import { normalizeText } from "./text";

/**
 * Regras de segurança de saúde compartilhadas pelos dois motores (guiado e
 * IA generativa). Valem em qualquer modo — inclusive com a equipe já no
 * atendimento — e não dependem do modelo de linguagem.
 */

/**
 * Sinais de possível urgência, incluindo complicações de procedimentos
 * estéticos (oclusão vascular após preenchimento, reação alérgica grave,
 * efeitos à distância da toxina, infecção). Na dúvida, a equipe é acionada.
 */
const URGENT_HEALTH = new RegExp(
  String.raw`\b(` +
    [
      // Respiração, consciência, peito
      String.raw`falta de ar|nao consigo respirar|dificuldade (para|pra|de) respirar|respirando mal|garganta (fechando|fechada|inchada)|lingua (inchad\w*|enrolando)`,
      String.raw`desmai\w*|perdi (a consciencia|os sentidos)|convuls\w*|dor no peito|aperto no peito`,
      // Sangramento
      String.raw`sangrando muito|sangramento (forte|intenso|que nao para|sem parar)|hemorragia`,
      // Dor e inchaço intensos
      String.raw`dor (muito )?(forte|intensa|insuportavel)|muita dor|inchaco (forte|intenso|muito grande)|muito inchad\w*|rosto (todo )?inchad\w*|olho (todo )?inchad\w*|labios? (muito |todo )?inchad\w*`,
      // Pele após preenchimento: palidez, manchas que se espalham, bolhas, escurecimento
      String.raw`pele (ficou |esta |ta |ficando )?(branca|esbranquicad\w*|palida|arroxead\w*|acinzentad\w*|escurecendo|escura|fria)|mancha (roxa|escura|arroxeada) (que )?(esta |ta )?(aumentando|aumentou|espalhando|espalhou|crescendo|cresceu)`,
      String.raw`(com|cheio de|apareceram|apareceu|surgiram|surgiu) bolhas?|bolhas? (no|na|nos|nas|em volta|depois)|necros\w*`,
      // Visão, fala, deglutição (preenchimento perto dos olhos, toxina)
      String.raw`perdi a visao|visao (turva|embacad\w*|dupla|escura)|vendo (duplo|embacado)|nao (consigo|to conseguindo|estou conseguindo) (enxergar|ver|engolir|falar)|dificuldade (para|pra|de) (engolir|falar|enxergar)|fala (enrolad\w*|arrastad\w*)`,
      // Alergia grave
      String.raw`anafila\w*|choque alergico|reacao alergica (forte|grave|seria)|alergia (forte|grave)|empolad\w* (o corpo|no corpo|inteir\w*)|placas vermelhas (no corpo|pelo corpo)`,
      // Infecção
      String.raw`febre alta|(estou|to|tou|fiquei|tive|com) febre|calafrios?|infecciona\w*|infeccao|abscesso|(saindo|sai|com|cheio de|formando|formou|virou) pus|secrecao (amarela|verde|com cheiro)|vermelhidao (que )?(espalhando|aumentando|aumentou|espalhou)|quente e vermelh\w*`,
      // Pedido explícito e crise emocional
      String.raw`emergencia|e urgente|urgencia|pensando em suicid\w*|quero (me matar|morrer)|tirar (a )?minha (propria )?vida`,
    ].join("|") +
    String.raw`)\b`,
);

export function isUrgentHealthMessage(text: string): boolean {
  return URGENT_HEALTH.test(normalizeText(text));
}

export const URGENT_HANDOFF_REASON = "Possível urgência de saúde relatada pelo contato";

/**
 * Com a equipe já no atendimento, o aviso de segurança (procure atendimento /
 * SAMU) é enviado no máximo uma vez a cada 6 horas por conversa; a tarefa
 * urgente para a equipe é aberta (ou marcada como urgente) a cada mensagem.
 */
export const URGENT_NOTICE_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function urgentNoticeDue(state: Pick<AssistantState, "urgentNoticeAt">, now: Date): boolean {
  if (!state.urgentNoticeAt) return true;
  const last = new Date(state.urgentNoticeAt).getTime();
  return !Number.isFinite(last) || now.getTime() - last >= URGENT_NOTICE_INTERVAL_MS;
}

// -----------------------------------------------------------------------------
// Orientação de saúde nas respostas geradas
// -----------------------------------------------------------------------------

/** Remédios, pomadas e condutas caseiras: só podem aparecer se estiverem nas orientações aprovadas. */
const MEDICATION_TERMS =
  /\b(dipirona|paracetamol|tylenol|ibuprofeno|nimesulida|diclofenaco|cetoprofeno|aspirina|antialergic\w*|anti-?histaminic\w*|loratadina|desloratadina|cetirizina|fexofenadina|allegra|polaramine|antibiotic\w*|amoxicilina|cefalexina|azitromicina|corticoide\w*|prednisona|prednisolona|dexametasona|betametasona|anti-?inflamatori\w*|analgesic\w*|aciclovir|valaciclovir|hialuronidase|arnica|hirudoid|trombofob|pomada|compressas? (fria|frias|quente|quentes|morna|mornas|de gelo)|bolsa de gelo|\d+ ?mg|\d+ ?gotas)\b/g;

/** Frases de conduta ou de "isso é normal" — orientação que só a profissional dá. */
const CLINICAL_ADVICE_PHRASES = new RegExp(
  String.raw`\b(` +
    [
      String.raw`pode tomar`,
      String.raw`pode (usar|passar|aplicar) (um |uma |o |a )?(remedio|medicamento|pomada|creme|maquiagem|protetor|filtro solar|acido|hidratante|gelo|compressa)`,
      String.raw`(tome|use|passe|aplique) (um |uma |o |a )?(remedio|medicamento|pomada|creme|compressa|gelo|antialergic\w*|analgesic\w*)`,
      String.raw`(e|eh) (normal|esperado|comum) (ficar|sentir|inchar|doer|arder|cocar|ter (dor|inchaco|hematoma|roxo|vermelhidao|bolha|caroco))`,
      String.raw`isso (e|eh) (normal|esperado|comum)`,
      String.raw`nao (e|eh) (nada )?(grave|preocupante|perigoso)`,
      String.raw`(e|eh) (seguro|tranquilo) (fazer|para (gravidas|gestantes|lactantes))`,
      String.raw`pode fazer (sim |tranquil\w* |normalmente )?(mesmo|estando|tomando|gravida|gestante|amamentando)`,
      String.raw`(recomendo|indico|sugiro) (que voce )?(tome|tomar|use|usar|passe|passar|aplique|aplicar)`,
    ].join("|") +
    String.raw`)\b`,
  "g",
);

/**
 * Trecho da resposta com orientação de saúde que NÃO está nos fatos aprovados
 * (base de conhecimento, resultados das ferramentas). Nulo se não houver.
 */
export function unsupportedClinicalAdvice(reply: string, facts: string): string | null {
  const text = normalizeText(reply);
  const allowed = normalizeText(facts);
  for (const pattern of [MEDICATION_TERMS, CLINICAL_ADVICE_PHRASES]) {
    for (const match of text.matchAll(pattern)) {
      if (!allowed.includes(match[0])) return match[0];
    }
  }
  return null;
}
