import type {
  BlueprintGroup,
  InlineMediaItem,
  MemoryItem,
  MockExam,
  OutlineResponse,
  SubmittedExamSummary,
  TutorResponse,
} from './types';

export interface InterleavedLine {
  lineNumber: number;
  text: string;
  mediaAfter: InlineMediaItem[];
}

export interface InterleavedContent {
  mediaBefore: InlineMediaItem[];
  lines: InterleavedLine[];
  mediaOverflow: InlineMediaItem[];
}

/**
 * Interleave backend `inline_media[]` into text lines according to API_V5_CONTRACT.md:
 * - `after_line === 0`: before line 1 (preserving array order)
 * - `after_line === k` (1 <= k <= lineCount): immediately after 1-indexed line k
 * - `after_line > lineCount` or invalid: appended after the final line in array order
 */
export function interleaveInlineMedia(
  content: string,
  media: InlineMediaItem[] = [],
): InterleavedContent {
  const rawLines = String(content ?? '').replace(/\r\n?/g, '\n').split('\n');
  const lineCount = rawLines.length;
  const mediaBefore: InlineMediaItem[] = [];
  const byLine = new Map<number, InlineMediaItem[]>();
  const mediaOverflow: InlineMediaItem[] = [];

  for (const item of media) {
    const pos = item.after_line;
    if (typeof pos === 'number' && Number.isInteger(pos) && pos === 0) {
      mediaBefore.push(item);
    } else if (typeof pos === 'number' && Number.isInteger(pos) && pos >= 1 && pos <= lineCount) {
      const list = byLine.get(pos) ?? [];
      list.push(item);
      byLine.set(pos, list);
    } else {
      mediaOverflow.push(item);
    }
  }

  const lines: InterleavedLine[] = rawLines.map((text, idx) => {
    const lineNumber = idx + 1;
    return {
      lineNumber,
      text,
      mediaAfter: byLine.get(lineNumber) ?? [],
    };
  });

  return { mediaBefore, lines, mediaOverflow };
}

export interface BlueprintDraftRow {
  type: BlueprintGroup['type'];
  count: string;
  points: string;
}

export interface BlueprintValidationResult {
  valid: boolean;
  totalCount: number;
  totalPoints: number;
  groups: BlueprintGroup[];
  errors: string[];
}

/**
 * Strict integer & bounds validation for mock exam blueprints (fixes P1-07).
 * Never silently truncates decimals with Math.floor.
 */
export function validateBlueprintDraft(rows: BlueprintDraftRow[]): BlueprintValidationResult {
  const errors: string[] = [];
  const groups: BlueprintGroup[] = [];
  let totalCount = 0;
  let totalPoints = 0;

  if (rows.length === 0) {
    return {
      valid: false,
      totalCount: 0,
      totalPoints: 0,
      groups: [],
      errors: ['At least one blueprint group is required'],
    };
  }

  const intRe = /^[1-9]\d*$/;
  rows.forEach((row, idx) => {
    const cRaw = row.count.trim();
    const pRaw = row.points.trim();
    const cOk = intRe.test(cRaw);
    const pOk = intRe.test(pRaw);
    if (!cOk) {
      errors.push(`Row ${idx + 1}: question count must be a positive integer`);
    }
    if (!pOk) {
      errors.push(`Row ${idx + 1}: points per question must be a positive integer`);
    }
    if (cOk && pOk) {
      const c = Number(cRaw);
      const p = Number(pRaw);
      if (!Number.isSafeInteger(c) || !Number.isSafeInteger(p)) {
        errors.push(`Row ${idx + 1}: value out of safe integer range`);
        return;
      }
      totalCount += c;
      totalPoints += c * p;
      groups.push({ type: row.type, count: c, points: p });
    }
  });

  if (totalCount < 1 || totalCount > 100) {
    errors.push(`Total question count (${totalCount}) must be between 1 and 100`);
  }
  if (totalPoints < 1 || totalPoints > 10000) {
    errors.push(`Total points (${totalPoints}) must be between 1 and 10000`);
  }

  return {
    valid: errors.length === 0,
    totalCount,
    totalPoints,
    groups,
    errors,
  };
}

/**
 * Check if a MemoryItem matches the current masteredFilter (fixes P2-04).
 */
export function matchesMemoryFilter(
  item: Pick<MemoryItem, 'mastered'>,
  filter: 'all' | 'active' | 'mastered',
): boolean {
  if (filter === 'active') return !item.mastered;
  if (filter === 'mastered') return Boolean(item.mastered);
  return true;
}

/**
 * Format a numeric value into Intl.NumberFormat parts for CSP-safe Light DOM NumberFlow.
 */
export function formatNumberParts(
  value: number,
  options?: { locales?: string | string[]; format?: Intl.NumberFormatOptions },
): Array<{ type: string; value: string }> {
  try {
    const fmt = new Intl.NumberFormat(options?.locales, options?.format);
    return fmt.formatToParts(Number.isFinite(value) ? value : 0);
  } catch {
    return [{ type: 'integer', value: String(value) }];
  }
}

/**
 * Classify a Lens section's epistemic badge from its text markers.
 */
export function detectSectionTone(text: string): 'extra' | 'inferred' | 'grounded' {
  if (text.includes('⚠')) return 'inferred';
  if (text.includes('🟡')) return 'extra';
  return 'grounded';
}

export interface TutorCompletionOutcome {
  status: 'active' | 'passed' | 'failed';
  isProblemFirst: boolean;
  score: number | null;
  label: 'feynman' | 'variant';
}

/**
 * V5-07: Strictly distinguish passed vs failed completion states.
 * A session with status="completed" and score=0 or passed=false MUST NEVER render as passed.
 */
export function resolveTutorCompletionOutcome(tutor: TutorResponse): TutorCompletionOutcome {
  const isProblemFirst = tutor.flow === 'problem_first' || Boolean(tutor.grading);
  const label: 'feynman' | 'variant' = isProblemFirst ? 'variant' : 'feynman';

  if (tutor.session.status !== 'completed') {
    return { status: 'active', isProblemFirst, score: null, label };
  }

  if (isProblemFirst) {
    const score = typeof tutor.grading?.score === 'number' ? tutor.grading.score : null;
      const passed = score === 100 && tutor.passed !== false && tutor.grading?.passed !== false;
    return {
      status: passed ? 'passed' : 'failed',
      isProblemFirst: true,
      score,
      label: 'variant',
    };
  }

  const evalTurns = (tutor.turns ?? []).filter((t) => t.kind === 'feynman_eval');
  const lastEval = evalTurns.length > 0 ? evalTurns[evalTurns.length - 1] : null;
  const score =
    typeof lastEval?.meta?.score === 'number'
      ? lastEval.meta.score
      : tutor.session.feynman_score;
  const passed =
    typeof tutor.passed === 'boolean'
      ? tutor.passed
      : Boolean(lastEval?.meta?.passed);

  return {
    status: passed ? 'passed' : 'failed',
    isProblemFirst: false,
    score: typeof score === 'number' ? score : null,
    label: 'feynman',
  };
}

/**
 * V5-01: Preserve student draft text and attached photo whenever a tutor write fails,
 * returns an error/code, or explicitly sets keep_draft=true.
 */
export function shouldPreserveTutorDraft(res: TutorResponse | null | undefined): boolean {
  if (!res) return true;
  if (res.error) return true;
  if (res.code) return true;
  if (res.keep_draft === true) return true;
  return false;
}

/**
 * V5-06: Guard concept requests against stale IDs from another course or unloaded outline.
 */
export function isConceptValidForCourse(
  course: string,
  conceptId: number | null,
  outline: OutlineResponse | null,
): boolean {
  if (!course || conceptId === null || !outline || !Array.isArray(outline.concepts) || outline.concepts.length === 0) {
    return false;
  }
  return outline.concepts.some((c) => c.id === conceptId && (!c.course || c.course === course));
}

function submittedExamsKey(course: string) {
  return `cc_submitted_exams_${course}`;
}

export function readSubmittedExams(course: string): SubmittedExamSummary[] {
  if (!course || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(submittedExamsKey(course));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SubmittedExamSummary =>
        Boolean(item) && typeof item.exam_id === 'number' && item.course === course,
    );
  } catch {
    return [];
  }
}

export function upsertSubmittedExam(exam: MockExam): SubmittedExamSummary[] {
  if (!exam || exam.status !== 'submitted' || !exam.course) return [];
  const summary: SubmittedExamSummary = {
    exam_id: exam.exam_id,
    course: exam.course,
    title: exam.title || `Mock Exam #${exam.exam_id}`,
    mode: exam.mode === 'closed' ? 'closed' : 'open',
    score: exam.score ?? exam.report?.score ?? null,
    total_points: exam.total_points ?? exam.report?.total_points ?? 100,
    submitted_at: exam.submitted_at ?? null,
    dispute_count: exam.report?.dispute_count,
  };
  const prev = readSubmittedExams(exam.course);
  const next = [summary, ...prev.filter((item) => item.exam_id !== summary.exam_id)].slice(0, 10);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(submittedExamsKey(exam.course), JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}

export function removeSubmittedExam(course: string, examId: number): SubmittedExamSummary[] {
  const next = readSubmittedExams(course).filter((item) => item.exam_id !== examId);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(submittedExamsKey(course), JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}

export const ONBOARDING_DONE_KEY = 'cc_onboarding_v5_done';
export const DEMO_COURSES_KEY = 'cc_demo_courses_v5';

export function isOnboardingDone(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    return localStorage.getItem(ONBOARDING_DONE_KEY) === '1';
  } catch {
    return true;
  }
}

export function markOnboardingDone(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(ONBOARDING_DONE_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

export function resetOnboardingDone(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(ONBOARDING_DONE_KEY);
  } catch {
    // ignore storage errors
  }
}

/**
 * Only auto-open onboarding on true first run:
 * no persisted completion/skip flag AND no user-created courses.
 */
export function shouldAutoOpenOnboarding(
  courses: ReadonlyArray<{ is_demo?: boolean }>,
  skipParam = false,
): boolean {
  if (skipParam) return false;
  if (isOnboardingDone()) return false;
  return !courses.some((c) => !c.is_demo);
}

export function readDemoCourses(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(DEMO_COURSES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function markDemoCourse(name: string): string[] {
  const prev = readDemoCourses();
  const next = Array.from(new Set([...prev, name]));
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(DEMO_COURSES_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}

export function unmarkDemoCourse(name: string): string[] {
  const next = readDemoCourses().filter((item) => item !== name);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(DEMO_COURSES_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}
