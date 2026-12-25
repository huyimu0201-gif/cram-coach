/** Zero-based maps work even when two options have identical text. */
export function shuffleOptions<T>(options: readonly T[], seed: string | number) {
  let state = 2166136261;
  for (const ch of String(seed)) state = Math.imul(state ^ ch.charCodeAt(0), 16777619);
  const displayToOriginal = options.map((_, i) => i);
  // Sattolo: a single cycle, so even the correct answer must change position.
  for (let i = options.length - 1; i > 0; i--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const j = Math.floor((state / 2 ** 32) * i);
    [displayToOriginal[i], displayToOriginal[j]] = [displayToOriginal[j], displayToOriginal[i]];
  }
  const originalToDisplay: number[] = [];
  displayToOriginal.forEach((original, display) => { originalToDisplay[original] = display; });
  return { options: displayToOriginal.map(i => options[i]), displayToOriginal, originalToDisplay };
}

const letters = 'ABCDEFGH';
function mapAnswer(answer: string, indices: number[], feedback = false) {
  // Only remap the final answer field or the server's structured feedback.
  const start = Math.max(answer.lastIndexOf('\n'), answer.lastIndexOf('='), answer.lastIndexOf('＝')) + 1;
  const last = answer.slice(start);
  const pattern = feedback
    ? /^((?:[✓✗]\s*)?(?:(?:修正为|Use)\s+)?)([A-H]+)(\s+\(.* p\.\d+\))$/
    : null;
  const field = pattern?.exec(last) ?? /^(\s*(?:(?:答(?:案)?|结果|answer)\s*[:：]\s*)?)(.+?)\s*$/i.exec(last);
  if (!field) return answer;
  const normalized = field[2].normalize('NFKC').toUpperCase().replace(/[\s,。、.;!]/g, '');
  if (!/^[A-H]{1,8}$/.test(normalized)) return answer;
  const labels = [...normalized];
  if (labels.some(ch => letters.indexOf(ch) >= indices.length)) return answer;
  const mapped = labels.map(ch => letters[indices[letters.indexOf(ch)]]).sort().join('');
  return answer.slice(0, start) + field[1] + mapped + (field[3] ?? '');
}

type Recommendation = Pick<import('./types').T0Recommendation, 'qid' | 'closed_book_passes' | 'retest_at'>;

/** Call once on entering a question. The server computes the next eligible UTC instant. */
export function prepareRetest(options: string, recommendation?: Recommendation | null, now = Date.now()) {
  const parts = Array.from(options.matchAll(/(^\s*|(?<=\S)\s+)([A-H])([ \t]*[.、．)）:：][ \t]*)/g));
  const ids = parts.map((_, i) => i);
  const identity = (answer: string) => answer;
  const unchanged = { options, displayToOriginal: ids, originalToDisplay: ids, toOriginal: identity, toDisplay: identity };
  if (!recommendation?.retest_at || recommendation.closed_book_passes < 1 ||
      !(Date.parse(recommendation.retest_at) <= now) ||
      parts.length < 2 || parts[0].index !== 0 ||
      parts.some((part, i) => part[2] !== letters[i])) {
    return unchanged;
  }
  const values = parts.map((part, i) =>
    options.slice(part.index! + part[0].length, parts[i + 1]?.index).trim());
  if (values.some(value => !value || /以上|上述|all of the above|none of the above/i.test(value) ||
      /[A-H]\s*(?:和|与|、|and|or)\s*[A-H]/.test(value))) return unchanged;
  const seed = [recommendation.qid, recommendation.closed_book_passes, recommendation.retest_at].join('/');
  const shuffled = shuffleOptions(values, seed);
  return {
    ...shuffled,
    options: parts.map((part, i) => part[0] + shuffled.options[i]).join(''),
    toOriginal: (answer: string) => mapAnswer(answer, shuffled.displayToOriginal),
    toDisplay: (answer: string) => mapAnswer(answer, shuffled.originalToDisplay, true),
  };
}

export interface ScoringPoint {
  id: number;
  text: string;
  core: boolean;
}

/** Prefer explicit enumeration. Never pad an indivisible answer with invented facts. */
export function splitScoringPoints(reference: string): ScoringPoint[] {
  const numbered = /(?:^|[\s。；;])(?:[（(]\d{1,2}[）)]|\d{1,2}(?:[、)）]|\.(?!\d)))/g;
  const body = (reference.match(numbered)?.length ?? 0) >= 2 ? reference.replace(numbered, '\n') : reference;
  const normalized = body.replace(/^[ \t]*[-*•]\s+/gm, '\n').replace(/[①-⑩]/g, '\n');
  let parts = normalized.split(/[\r\n；;。！？]+|\.\s+/).map(s => s.trim()).filter(Boolean);
  if (parts.length < 3) parts = parts.flatMap(s => s.split(/[，、]|,\s+/)).map(s => s.trim()).filter(Boolean);
  const count = Math.min(5, parts.length);
  const core = /核心|必答|关键|要点|必须|必写|★|\b(?:core|must)\b/i;
  const hasCore = parts.some(s => core.test(s));
  return Array.from({ length: count }, (_, id) => {
    const text = parts.slice(Math.floor(id * parts.length / count), Math.floor((id + 1) * parts.length / count)).join('；');
    return { id, text, core: hasCore ? core.test(text) : id === 0 };
  });
}

export function scoreChecklist(points: readonly ScoringPoint[], checked: Iterable<number>, total = 100) {
  const ids = new Set(checked);
  const missed = points.filter(point => !ids.has(point.id));
  const missedCore = missed.filter(point => point.core);
  const hits = points.length - missed.length;
  const rate = points.length ? hits / points.length : 0;
  return { hits, rate, score: Math.round(rate * total * 100) / 100, missed, missedCore,
    perfect: rate === 1, redCard: missedCore.length > 0 };
}

const TRAILING_WEIGHT_RE = /[（(]\s*(\d+(?:\.\d{1,2})?)\s*(?:分|pts?|points?)\s*[）)]\s*$/i;

export interface WeightedChecklistResult {
  hasWeights: boolean;
  earnedWeight: number;
  totalWeight: number;
  weightedPct: number;
}

/**
 * Computes explicit point-weighted score when every scoring point carries a structured
 * rubric weight or trailing "(N分)" / "(N pts)" annotation; otherwise reports hasWeights=false.
 */
export function computeWeightedChecklist(
  points: readonly ScoringPoint[],
  checked: Iterable<number>,
  rubric?: ReadonlyArray<{ weight?: number; points?: number }>,
): WeightedChecklistResult {
  if (!points.length) {
    return { hasWeights: false, earnedWeight: 0, totalWeight: 0, weightedPct: 0 };
  }
  const weights: number[] = [];
  const useRubric = Boolean(rubric && rubric.length === points.length);
  for (let i = 0; i < points.length; i++) {
    let w: number | null = null;
    if (useRubric) {
      const candidate = rubric![i].weight ?? rubric![i].points;
      if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
        w = candidate;
      }
    }
    if (w === null) {
      const m = TRAILING_WEIGHT_RE.exec(points[i].text.trim());
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed) && parsed > 0) w = parsed;
      }
    }
    if (w === null) {
      return { hasWeights: false, earnedWeight: 0, totalWeight: 0, weightedPct: 0 };
    }
    weights.push(w);
  }
  const ids = new Set(checked);
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const totalWeight = round2(weights.reduce((acc, w) => acc + w, 0));
  const earnedWeight = round2(
    points.reduce((acc, pt, i) => acc + (ids.has(pt.id) ? weights[i] : 0), 0),
  );
  const weightedPct = totalWeight > 0 ? round2((earnedWeight / totalWeight) * 100) : 0;
  return { hasWeights: true, earnedWeight, totalWeight, weightedPct };
}
