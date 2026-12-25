import { splitScoringPoints } from './antiFakeMastery';

export interface ClozeCard {
  id: number;
  front: string;
  back: string;
  tier?: string | null;
  template?: string;
  card_type?: string;
}
export type ClozeFragment = { kind: 'text'; text: string } | { kind: 'blank'; index: number };
export interface ClozeItem {
  cardId: number;
  prompt: string;
  fragments: ClozeFragment[];
  answers: string[];
}

const patterns = new Map<string, RegExp>([
  ['stem_formula', /\${1,2}([^$\n]+)\${1,2}|[a-zA-Z]\w*\s*=\s*([^，。；\n]+)/],
  ['cybersec_ops', /\b(?:[A-Z][A-Z0-9_-]{1,}|(?:\d{1,3}\.){3}\d{1,3}|\d{2,5})\b/],
  ['domain_anchor', /[《「“]([^》」”]+)[》」”]|(?:指的是|指|是|称为|包括|[:：])\s*([^，。；\n]+)/],
]);
const emphasis = /\*\*([^*]+)\*\*|\x60([^\x60]+)\x60/;
function pickAnswer(point: string, template: string) {
  const match = emphasis.exec(point) ?? patterns.get(template)?.exec(point);
  if (match) return (match.slice(1).find(Boolean) ?? match[0]).trim();
  const terms = point.split(/[:：，、\s]+|(?:指的是|是|为|等于|包括)/).filter(Boolean);
  return terms.at(-1) ?? point;
}

/** Each blank is one grading point. Its answer stays out of the display fragments. */
export function buildClozeDeck(cards: readonly ClozeCard[], courseTemplate = '', limit = Infinity): ClozeItem[] {
  const template = (card: ClozeCard) => card.template ?? (patterns.has(card.card_type ?? '') ? card.card_type! : courseTemplate);
  const priority = (card: ClozeCard) => (card.tier === 'T0' ? 2 : 0) + Number(patterns.has(template(card)));
  const deck: ClozeItem[] = [];
  for (const card of [...cards].sort((a, b) => priority(b) - priority(a))) {
    if (deck.length >= limit) break;
    const item: ClozeItem = { cardId: card.id, prompt: card.front, fragments: [], answers: [] };
    const body = card.back.replace(/\([^()\n]* [pP]\.\s*\d+\)/g, '').replace(/原页依据[:：]/g, '');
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
    if (item.answers.length) deck.push(item);
  }
  return deck;
}

export function scoreCloze(item: ClozeItem, responses: readonly string[]) {
  // Preserve case and operators in formulas and code.
  const normalize = (text: string) => text.normalize('NFC').trim().replace(/\s+/g, ' ');
  const hits = item.answers.map((answer, index) => normalize(responses[index] ?? '') === normalize(answer));
  const correct = hits.filter(Boolean).length;
  return { hits, correct, total: hits.length, score: hits.length ? Math.round(100 * correct / hits.length) : 0,
    perfect: hits.length > 0 && correct === hits.length };
}
