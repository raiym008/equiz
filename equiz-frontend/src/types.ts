export interface McqPayload {
  question: string;
  images?: string[];
  options: Record<string, string>;
  correct_keys: string[];
  is_multi?: boolean;
  explanation?: string;
}

export interface FlashcardPayload {
  front: string;
  back: string;
}

export interface McqDraft {
  id?: string;
  order_index?: number;
  points?: number;
  item_type: 'mcq';
  payload: McqPayload;
}

export interface FlashcardDraft {
  id?: string;
  order_index?: number;
  points?: number;
  item_type: 'flashcard';
  payload: FlashcardPayload;
}

export type StudyItemDraft = McqDraft | FlashcardDraft;

export type ScoringMode = 'strict' | 'partial';

export type QuizAttemptStatus =
  | 'in_progress'
  | 'completed'
  | 'abandoned'
  | 'expired'
  | 'stopped';

export type DeckMode = 'quiz' | 'ticket';

export interface DeckSettings {
  time_limit_sec: number | null;
  instant_feedback?: boolean;
  scoring_mode?: ScoringMode;
}

export interface DeckCreatePayload {
  title: string;
  description?: string | null;
  source_file_url?: string | null;
  source_file_name?: string | null;
  is_active?: boolean;
  settings?: DeckSettings;
  items: StudyItemDraft[];
}

export interface DeckOut {
  id: string;
  share_code: string;
  title: string;
  description: string | null;
  source_file_url?: string | null;
  source_file_name?: string | null;
  mode?: DeckMode;
  is_active: boolean;
  settings?: DeckSettings;
  items: StudyItemDraft[];
  created_at: string;
}

export interface DeckSummary {
  id: string;
  share_code: string;
  title: string;
  description: string | null;
  mode?: DeckMode;
  is_active: boolean;
  item_count: number;
  mcq_count: number;
  flashcard_count: number;
  ticket_count?: number;
  attempt_count: number;
  created_at: string;
}

export interface TicketItem {
  id: string;
  ticket_number: number | null;
  question_text: string;
  image_url: string | null;
}

export interface TicketUploadResponse {
  deck_id: string;
  mode: 'ticket';
  count: number;
}

export interface SharedQuizInfo {
  share_code: string;
  title: string;
  description: string | null;
  question_count: number;
  time_limit_sec: number | null;
  is_active: boolean;
  instant_feedback?: boolean;
}

export interface McqPublicPayload {
  question: string;
  images?: string[];
  options: Record<string, string>;
  option_order?: string[];
  is_multi: boolean;
}

export interface QuizItemPublic {
  id: string;
  order_index: number;
  points: number;
  payload: McqPublicPayload;
}

export interface QuizSessionOut {
  attempt_id: string;
  session_token?: string | null;
  participant_name: string;
  status: QuizAttemptStatus;
  deck_id: string;
  title: string;
  settings: {
    time_limit_sec: number | null;
    instant_feedback?: boolean;
    scoring_mode?: ScoringMode;
  };
  started_at: string;
  remaining_seconds: number | null;
  items: QuizItemPublic[];
  answered_item_ids?: string[];
  current_score?: number;
  streak?: number;
  best_streak?: number;
}

export interface FlashcardStudyItem {
  id: string;
  front: string;
  back: string;
  status: 'new' | 'known' | 'review';
}

export interface PublicFlashcardItem {
  id: string;
  question: string;
  answer: string;
}

export interface AnswerCheckResponse {
  item_id?: string;
  is_correct?: boolean;
  is_partial?: boolean;
  correct_keys: string[];
  selected_keys?: string[];
}

export interface QuizSingleAnswerResponse {
  item_id: string;
  is_correct: boolean;
  is_partial: boolean;
  selected_keys: string[];
  correct_keys: string[];
  points_earned: number;
  max_points: number;
  current_score: number;
  max_score: number;
  streak: number;
  best_streak: number;
  answered_count: number;
  total_questions: number;
  is_finished: boolean;
  final_result?: QuizAttemptOut | null;
}

export interface HeartbeatResponse {
  attempt_id: string;
  status: QuizAttemptStatus;
  remaining_seconds: number | null;
}

export interface QuizAnswerItem {
  item_id: string;
  selected_keys: string[];
}

export interface QuizSubmitPayload {
  attempt_id?: string;
  answers: QuizAnswerItem[];
}

export interface QuizQuestionResult {
  item_id: string;
  question: string;
  images?: string[];
  options: Record<string, string>;
  selected_keys: string[];
  correct_keys: string[];
  points_earned: number;
  max_points: number;
  is_correct: boolean;
  is_partial?: boolean;
}

export interface QuizAttemptOut {
  id?: string;
  attempt_id: string;
  participant_name: string;
  status: QuizAttemptStatus;
  is_late: boolean;
  deck_id: string;
  deck_title: string;
  score: number | null;
  max_score: number | null;
  created_at?: string;
  started_at: string;
  last_active_at?: string | null;
  finished_at: string | null;
  duration_seconds: number | null;
  details: QuizQuestionResult[];
}