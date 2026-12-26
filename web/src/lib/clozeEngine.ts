import { prepareRetest, splitScoringPoints } from './antiFakeMastery';
import type { SrsCard } from './types';
import { equivalentAnswer } from './recallAnswer';

export interface ClozeCard {
  id: number;
  front: string;
  back: string;
  tier?: string | null;
  template?: string;
  card_type?: string;
  recall_target?: string | null;
  question_id?: number | null;
}
// Project once per queue load. Reading a shuffled question never rewrites
// the server card, alters the rating, or changes order during an attempt.
export function reviewPresentation(card: SrsCard, now = Date.now()): SrsCard {
  const retest = card.choice_retest;
  const answer = card.recall_target;
  if (!retest || !answer || !/^[A-H]{1,8}$/.test(answer) || !card.front.endsWith(retest.options)
    || !(card.back === answer || card.back.startsWith(answer + '\n'))) return card;
  const order = prepareRetest(retest.options, retest, now);
  if (order.options === retest.options) return card;
  const display = order.toDisplay(answer);
  return {
    ...card, front: card.front.slice(0, -retest.options.length) + order.options,
    recall_target: display, back: display + card.back.slice(answer.length),
  };
}

export type ClozeFragment = { kind: 'text'; text: string } | { kind: 'blank'; index: number };
export interface ClozeItem {
  cardId: number;
  prompt: string;
  fragments: ClozeFragment[];
  answers: string[];
}

const patterns = new Map<string, RegExp>([
  ['stem_formula', /\${1,2}([^$\n]+)\${1,2}|[a-zA-Z]\w*\s*[=＝]\s*[^，。；\n]+/],
  ['cybersec_ops', /\b(?:[A-Z][A-Z0-9_-]{1,}|(?:\d{1,3}\.){3}\d{1,3}|\d{2,5})\b/],
  ['domain_anchor', /[《「“]([^》」”]+)[》」”]|(?:指的是|指|是|称为|包括|[:：])\s*([^，。；\n]+)/],
]);
const emphasis = /\*\*([^*]+)\*\*|\x60([^\x60]+)\x60/;
function pickAnswer(point: string, template: string) {
  const match = emphasis.exec(point) ?? patterns.get(template)?.exec(point) ??
    patterns.get('stem_formula')!.exec(point);
  if (match) return (match.slice(1).find(Boolean) ?? match[0]).trim();
  const terms = point.split(/[:：，、\s]+|(?:指的是|是|为|等于|包括)/).filter(Boolean);
  return terms.at(-1) ?? point;
}

// A learner may see the same fact in the heading, the stem or a different
// scoring point. Use a stricter mask than the grader to hide printed variants.
const maskKey = (value: string) => value.normalize('NFKC')
  .replace(/\\[dt]?frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2')
  .replace(/\\(?:cdot|times|left|right|[,;!])/g, '')
  .replace(/[\s$\x60{}_*·⋅×^]/g, '').toLowerCase();

function hideCopies(item: ClozeItem) {
  const keys = [...new Set(item.answers.map(maskKey).filter(Boolean))];
  const targets = [...new Set(item.answers)].filter(a => !/^[a-z0-9]$/i.test(a))
    .sort((a, b) => b.length - a.length);
  const redact = (text: string) => text.split('\n').map(line => {
    for (const answer of targets) line = line.replaceAll(answer, '____');
    const key = maskKey(line);
    // Do not single out the right option by erasing only its letter.
    if (/^\s*[A-H][.、)）]\s*/.test(line)) {
      return keys.some(answer => answer.length > 1 && key.includes(answer)) ? '____' : line;
    }
    return keys.some(answer => {
      if (/^[a-z0-9]$/.test(answer)) {
        return line.normalize('NFKC').toLowerCase().split(/[^a-z0-9]+/).includes(answer);
      }
      return key.includes(answer);
    }) ? '____' : line;
  }).join('\n');
  item.prompt = redact(item.prompt);
  for (const fragment of item.fragments) {
    if (fragment.kind === 'text') fragment.text = redact(fragment.text);
  }
}

/** Each blank is one grading point. Its answer stays out of the display fragments. */
export function buildClozeDeck(cards: readonly ClozeCard[], courseTemplate = '', limit = Infinity): ClozeItem[] {
  const template = (card: ClozeCard) => card.template ?? (patterns.has(card.card_type ?? '') ? card.card_type! : courseTemplate);
  const priority = (card: ClozeCard) => (card.tier === 'T0' ? 2 : 0) + Number(patterns.has(template(card)));
  const deck: ClozeItem[] = [];
  for (const card of [...cards].sort((a, b) => priority(b) - priority(a))) {
    if (deck.length >= limit) break;
    const item: ClozeItem = { cardId: card.id, prompt: card.front, fragments: [], answers: [] };
    if (card.question_id != null || card.card_type === 'question') {
      // A question back contains both reference and explanation. Never let
      // filling an arbitrary word in the explanation pass the original.
      if (!card.recall_target?.trim()) continue;
      item.fragments.push({ kind: 'blank', index: 0 });
      item.answers.push(card.recall_target);
      hideCopies(item);
      deck.push(item);
      continue;
    }
    // Reasoning and transfer cards introduce their evidence with self-rating
    // instructions. Only the evidence can supply recall targets.
    const body = card.back.replace(/^[\s\S]*?原页依据[:：]\s*/, '')
      .replace(/\([^()\n]* [pP]\.\s*\d+\)/g, '');
    for (const point of splitScoringPoints(body)) {
      const answer = pickAnswer(point.text, template(card));
      if (!answer) continue;
      const offset = point.text.indexOf(answer);
      const prefix = (item.answers.length ? '；' : '') + point.text.slice(0, offset);
      const suffix = point.text.slice(offset + answer.length);
      if (prefix) item.fragments.push({ kind: 'text', text: prefix });
      item.fragments.push({ kind: 'blank', index: item.answers.length });
      item.answers.push(answer);
      if (suffix) item.fragments.push({ kind: 'text', text: suffix });
    }
    if (item.answers.length) {
      hideCopies(item);
      deck.push(item);
    }
  }
  return deck;
}

export function scoreCloze(item: ClozeItem, responses: readonly string[]) {
  const hits = item.answers.map((answer, index) => equivalentAnswer(answer, responses[index] ?? ''));
  const correct = hits.filter(Boolean).length;
  return { hits, correct, total: hits.length, score: hits.length ? Math.round(100 * correct / hits.length) : 0,
    perfect: hits.length > 0 && correct === hits.length };
}
