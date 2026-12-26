import { prepareRetest } from '@/lib/antiFakeMastery';
import type { PocketDraft } from '@/lib/offlinePwa';
import type { Lang, MobileQuestion, MobileSnapshot, PocketTarget } from '@/lib/types';

export type PocketDeck = 'today' | 't0' | 'red' | 'cloze';
export type PocketCard = {
  key: string;
  target: PocketTarget;
  stem: string;
  answer: string;
  options?: string;
  analysis?: string;
  check?: string;
  tier?: string | null;
  red?: boolean;
  sourceLabel?: string;
  minutes?: number;
  firstStep?: boolean;
  retest?: ReturnType<typeof prepareRetest>;
};

function objective(answer: string) {
  const key = answer.trim();
  return /^[A-H]$|^[+-]?\d+(?:\.\d+)?$/.test(key)
    || (/[=＝]/.test(key) && !/[\u3400-\u9fff，。；;\n]/.test(key)) ? key : undefined;
}

function original(q: MobileQuestion, now: number): PocketCard {
  const retest = prepareRetest(q.options, {
    qid: q.qid, retest_at: q.retest_at ?? null,
    closed_book_passes: q.closed_book_passes ?? 0,
  }, now);
  const answer = retest.toDisplay(q.answer);
  return {
    key: 'q:' + q.qid, target: { kind: 't0_attempt', qid: q.qid },
    stem: q.stem, options: retest.options, answer, analysis: q.analysis, retest,
    check: objective(answer), tier: 'T0', red: q.red_card,
  };
}

/** Save the original label so a draft remains truthful when its retest becomes due. */
export function rememberResponse(card: PocketCard, value: string) {
  return card.retest?.displayToOriginal.length
    ? { response: card.retest.toOriginal(value), originalOrder: true }
    : { response: value };
}

export function displayedResponse(card: PocketCard, draft: PocketDraft) {
  if (!card.retest) return draft.response;
  if (draft.originalOrder) return card.retest.toDisplay(draft.response);
  // Unversioned drafts do not say whether letters denoted original or shuffled
  // choices. Don't guess after the order has changed.
  if (card.retest.displayToOriginal.some((original, i) => original !== i)) return '';
  return draft.response;
}

function cloze(entry: MobileSnapshot['clozes'][number]): PocketCard {
  const card = entry.card_id;
  return {
    key: card !== undefined ? 'cloze:c:' + card : 'cloze:q:' + entry.qid,
    target: card !== undefined ? { kind: 'review', card_id: card } : { kind: 't0_attempt', qid: entry.qid! },
    stem: entry.front, answer: entry.target || entry.back,
    analysis: entry.target && entry.target !== entry.back ? entry.back : undefined,
    check: card !== undefined ? entry.target : objective(entry.target ?? ''),
    tier: card !== undefined ? 'FSRS' : 'T0',
  };
}

export function buildDeck(snapshot: MobileSnapshot, deck: PocketDeck, lang: Lang, now = Date.now()): PocketCard[] {
  if (deck === 'red') return snapshot.red_cards.map(q => original(q, now));
  if (deck === 't0') return snapshot.t0_questions.map(q => original(q, now));
  const questions = new Map(snapshot.t0_questions.map(q => [q.qid, q]));
  if (deck === 'cloze') return snapshot.clozes.map(entry => {
    const q = entry.qid !== undefined && questions.get(entry.qid);
    if (!q) return cloze(entry);
    const card = original({ ...q, answer: entry.target ?? q.answer }, now);
    // Old packs stored stem, options and the answer blank in one string.
    const suffix = (q.options ? '\n' + q.options : '') + '\n____';
    const stem = entry.masked_stem ?? (entry.front.endsWith(suffix)
      ? entry.front.slice(0, -suffix.length) : entry.front);
    return { ...card, key: 'cloze:q:' + q.qid, stem: stem + '\n＿＿＿＿' };
  });
  if (!snapshot.daily) return snapshot.t0_questions.map(q => original(q, now));
  const cards = new Map(snapshot.clozes.map(c => [c.card_id, c]));
  const nodes = new Map(snapshot.nodes.map(n => [n.concept_id, n]));
  const items: PocketCard[] = [];
  for (const item of snapshot.daily.items) {
    const meta = { minutes: item.minutes, firstStep: item.first_step_only };
    if (item.kind === 't0_attempt') {
      const q = questions.get(item.qid);
      if (q) items.push({ ...original(q, now), ...meta });
    } else if (item.question) {
      const { qid, stem, answer, analysis, options, label } = item.question;
      // Keep the same progress key after the first attempt creates an FSRS card.
      items.push({
        ...meta, key: 'q:' + qid, stem, options, answer, analysis, check: objective(answer),
        sourceLabel: label === '自测' ? (lang === 'zh' ? '自测' : 'Self-test')
          : label ? (lang === 'zh' ? '生成题' : 'Generated') : undefined,
        tier: item.tier,
        target: item.kind === 'review'
          ? { kind: 'review', card_id: item.card_id } : { kind: 'daily_review', qid },
      });
    } else if (item.kind === 'review') {
      const card = cards.get(item.card_id);
      if (card) items.push({ ...cloze(card), ...meta });
    } else if (item.concept_id !== undefined) {
      const node = nodes.get(item.concept_id);
      if (node) items.push({
        ...meta, key: 'n:' + item.concept_id, tier: item.tier,
        stem: lang === 'zh' ? '怎样判断「' + node.title + '」是否适用？给出关键依据。'
          : 'When does “' + node.title + '” apply? Explain your reasoning.',
        answer: node.core, analysis: node.summary.join('\n'),
        target: { kind: 'daily_review', concept_id: item.concept_id },
      });
    }
  }
  return items;
}

// Only replace a complete contiguous A–H list. Other layouts remain readable
// text with a free input, including multi-select and formula-heavy questions.
export function singleChoices(options?: string) {
  if (!options) return [];
  const labels = Array.from(options.matchAll(/(?:^|\s+)([A-H])\s*[.、．)）:：]\s*/g));
  if (labels.length < 2 || labels[0].index !== 0
      || labels.some((m, i) => m[1] !== 'ABCDEFGH'[i])) return [];
  const choices = labels.map((m, i) => ({
    label: m[1], value: options.slice(m.index! + m[0].length, labels[i + 1]?.index).trim(),
  }));
  return choices.some(c => !c.value) ? [] : choices;
}

export function swipeRating(dx: number, dy: number, elapsedMs: number): 1 | 4 | undefined {
  const distance = Math.abs(dx);
  if (distance < 32 || distance < Math.abs(dy) * 1.6) return;
  if (distance < 72 && distance / Math.max(elapsedMs, 1) < 0.5) return;
  return dx > 0 ? 4 : 1;
}
