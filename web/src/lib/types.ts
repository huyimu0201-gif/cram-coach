export type ThemeName = 'crystal' | 'alabaster' | 'obsidian' | 'warm';
export type Lang = 'zh' | 'en';
export type MainView = 'tutor' | 'practice' | 'graph' | 'mock';
export type MasteryLevel = 0 | 1 | 2 | 3 | 4 | 5;
export type MistakeTag =
  | 'no_idea'
  | 'forgot_formula'
  | 'wrong_method'
  | 'calc_error'
  | 'misread'
  | 'too_slow'
  | 'guessed';

export interface CourseInfo {
  name: string;
  mode: 'open' | 'closed';
  exam: string | null;
  template: 'stem_formula' | 'domain_anchor';
  weights: string;
  daily_hours: number;
}

export interface SettingsConfig {
  light: string;
  core: string;
  light_model: string;
  core_model: string;
  base_url: string;
  local_url: string;
  timeout: number;
  context_limit: number;
  has_api_key: boolean;
}

export interface DoctorEntry {
  available: boolean;
  flags: string[];
  security: string;
  verified?: boolean;
}

export type DoctorResult = Record<string, DoctorEntry>;

export interface ConceptSummary {
  id: number;
  course: string;
  chapter: string;
  title: string;
  stars: number;
  prereqs: number[];
  assessment: number;
  mastery: number;
  active: number;
  origin: string;
  mastery_level: number | null;
  question_count: number;
  has_card: number;
  core: boolean;
}

export interface DayPlan {
  date: string;
  learn: number;
  reinforce: number;
  sprint: number;
}

export interface OutlineResponse {
  concepts: ConceptSummary[];
  daily_hours: number;
  days: number | null;
  emergency: boolean;
  plan: DayPlan[];
  plan_more: boolean;
}

export interface PageRecord {
  id: number;
  course?: string;
  file_id?: number;
  filename: string;
  num: number;
  title: string;
  body: string;
  ocr?: number;
  anchor: string;
  partial?: boolean;
}

export interface ConceptCardCheck {
  question: string;
  hint: string;
  answer: string;
}

export interface ConceptCard {
  intuition: string;
  definition: string;
  reasoning: string;
  example: string;
  mistakes: string;
  checks: ConceptCardCheck[];
}

export interface ConceptDetail {
  concept: Omit<ConceptSummary, 'question_count' | 'has_card' | 'core'>;
  pages: PageRecord[];
  truncated: boolean;
  card: ConceptCard | null;
  note: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  questions: Array<{ id: number; stem: string; label: string }>;
}

export interface CourseInfoSummary {
  anchors: Array<{ id: number; anchor: string; filename: string; num: number }>;
  issues: Record<string, number>;
}

export interface CourseIssueItem {
  path: string;
  reason: string;
}

export interface SearchHit {
  id: number;
  title: string;
  anchor: string;
  filename: string;
  num: number;
  ocr: number;
  excerpt: string;
  cite: string;
}

export interface TutorSession {
  id: number;
  course: string;
  concept_id: number;
  mode: 'interactive' | 'quick_card';
  current_step: number;
  hint_tier: number;
  feynman_score: number | null;
  status: 'active' | 'completed';
  created_at: string;
  updated_at: string;
}

export interface TutorTurn {
  id: number;
  session_id: number;
  step: number;
  role: 'user' | 'assistant';
  kind:
    | 'teach'
    | 'check_prompt'
    | 'student_reply'
    | 'hint'
    | 'reveal'
    | 'followup'
    | 'feynman_submit'
    | 'feynman_eval';
  content: string;
  created_at: string;
  meta: {
    correct?: boolean;
    mastery_level?: number;
    tier?: number;
    score?: number;
    passed?: boolean;
    gaps?: string[];
    reteach?: string;
    card?: ConceptCard;
    [key: string]: unknown;
  };
}

export interface TutorResponse {
  session: TutorSession;
  turns: TutorTurn[];
  step_name: string;
  pages: number[];
  truncated: boolean;
  practice_unlocked: boolean;
  provider?: string;
  warning?: string;
  prompt?: string;
  error?: string;
}

export interface PracticeSrsMeta {
  mastery_level: number;
  mistake_tag: string;
  note: string;
  card_id: number;
}

export interface PracticeState {
  step: number;
  id: number | null;
  page_id: number | null;
  stem: string;
  options: string;
  label: string;
  cite: string;
  keywords: string[];
  intuition: string;
  anchor: string;
  derivation: string[];
  answer: string;
  feedback: string[];
  exam_sentence: string;
  days: number | null;
  sprint: boolean;
  score: number;
  mistakes: number;
  status: string;
  heat: Record<string, number>;
  chapter: string;
  total_count: number;
  graded_score: number | null;
  rubric_label: string;
  review: string;
  mistake_tag: string;
  uncertain: boolean;
  practice_concept: number | null;
  practice_remaining: number;
  content?: string;
  srs?: PracticeSrsMeta | null;
}

export interface SrsCard {
  id: number;
  course: string;
  concept_id: number | null;
  question_id: number | null;
  card_type: 'reasoning' | 'transfer' | 'question' | 'check' | string;
  front: string;
  back: string;
  source_ref: string;
  fsrs_state_json: string;
  due_at: string;
  stability: number | null;
  difficulty: number | null;
  reps: number;
  lapses: number;
  created_at: string;
  session_id: number | null;
}

export interface MistakeRadarResponse {
  by_chapter: Record<string, number>;
  by_tag: Record<string, number>;
  weak_points: Array<{
    concept_id: number | null;
    title: string | null;
    chapter: string;
    count: number;
    by_tag: Record<string, number>;
  }>;
  recent_notes: Array<{
    concept_id: number | null;
    card_id: number | null;
    review_time_ms: number;
    mistake_tag: string;
    note: string;
  }>;
}

export interface GraphNodeData {
  id: number;
  chapter: string;
  title: string;
  stars: number;
  mastery_level: number;
  tutor_step: number;
  tutor_completed: boolean;
  fsrs_due_count: number;
  status: 'unstarted' | 'learning' | 'weak' | 'mastered';
}

export interface GraphResponse {
  nodes: GraphNodeData[];
  edges: Array<{ source: number; target: number }>;
  mermaid: string;
  markmap_md: string;
}

export interface MockRubricItem {
  hit: boolean;
  feedback: string;
  points: number;
  earned_points: number;
}

export interface MockExamItem {
  position: number;
  question_id: number;
  concept_id: number | null;
  chapter: string;
  points: number;
  stem: string;
  options: string;
  student_answer: string;
  mistake_tag: string;
  item_id: number;
  label: string;
  flagged: boolean;
  guessed: boolean;
  answer?: string;
  analysis?: string;
  cite?: string;
  page_id?: number;
  earned_points?: number;
  rubric?: MockRubricItem[];
}

export interface MockExamReport {
  score: number;
  total_points: number;
  chapters: Record<string, { score: number; total_points: number; rate: number }>;
  mistake_counts: Record<string, number>;
  review_count: number;
  model_items: number;
}

export interface MockExam {
  course: string;
  title: string;
  duration_min: number;
  total_points: number;
  status: 'active' | 'submitted';
  started_at: string;
  submitted_at: string | null;
  score: number | null;
  revision: number;
  exam_id: number;
  report: MockExamReport | null;
  items: MockExamItem[];
  deadline: string;
  remaining_seconds: number;
  error?: string;
}

export interface ModelJobResult {
  provider?: string;
  text?: string;
  prompt?: string;
  warning?: string;
  error?: string;
  data?: unknown;
  [key: string]: unknown;
}

export interface ActiveJobState {
  jobId: string;
  task: string;
  label: string;
  phase: 'thinking' | 'streaming' | 'done' | 'error' | 'cancelled';
  startedAt: number;
  deltaText: string;
  onOfflineBridge?: () => void;
}
