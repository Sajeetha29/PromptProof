export type UserRole = 'admin' | 'candidate' | 'evaluator';

export type SessionPhase = 'generate' | 'iterate' | 'debug' | 'submitted';

export type SupportedLanguage = 'javascript' | 'python';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  org_id?: string | null;
  org_name?: string | null;
  org_code?: string | null;
  /** Platform operators (bootstrapped from env) can see every organization and manage the global challenge bank. */
  is_platform_admin?: boolean;
}

export interface TestCase {
  id: string;
  challenge_id: string;
  name: string;
  category: string;
  input: string; // JSON-encoded args array
  expected_output: string; // JSON-encoded expected return value
  is_hidden: boolean;
}

export type MutationOperator =
  | 'off_by_one'
  | 'boundary_flip'
  | 'swapped_comparison'
  | 'missing_null_empty_check'
  | 'wrong_accumulator_init';

export interface BugMutationSpec {
  id: string;
  challenge_id: string;
  operator: MutationOperator;
  title: string;
  description: string;
  search_pattern: string;
  replace_pattern: string;
  root_cause_keywords: string[];
  validated: boolean;
}

export interface OptimizationConfig {
  l1_cached_context: boolean;
  l2_rolling_summary: boolean;
  l2_turn_threshold: number;
  l3_diff_only_code: boolean;
  l4_trim_test_output: boolean;
  l5_dedup_paste: boolean;
}

export interface RubricWeights {
  prompt_quality: number; // default 40
  prompt_improvement: number; // default 10
  test_cases: number; // default 30
  debug_cases: number; // default 20
}

export interface Challenge {
  id: string;
  slug: string;
  title: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  statement: string;
  function_signature_js: string;
  function_signature_py: string;
  starter_code_js: string;
  starter_code_py: string;
  reference_solution_js: string;
  reference_solution_py: string;
  languages: SupportedLanguage[];
  time_limit_minutes: number;
  token_budget: number;
  hard_token_stop: boolean;
  allow_debug_manual_edit: boolean;
  optimization_config: OptimizationConfig;
  rubric_version: string;
  rubric_weights: RubricWeights;
  gold_path_turns: number;
  gold_path_tokens: number;
  test_cases: TestCase[];
  bug_mutations: BugMutationSpec[];
  created_at: string;
  /** null = global library challenge; otherwise owned by that organization. */
  org_id?: string | null;
  /** Set by the API: whether the current admin may edit/delete it. */
  editable?: boolean;
}

export interface InjectedMutationRecord {
  seed_used: number;
  operator: MutationOperator;
  title: string;
  description: string;
  line_number: number;
  original_line: string;
  mutated_line: string;
  diff: string;
  mutation_lines: number;
  expected_root_cause_keywords: string[];
  failing_test_ids: string[];
}

export interface Session {
  id: string;
  challenge_id: string;
  candidate_id: string;
  candidate_name: string;
  persona_key?: string | null;
  language: SupportedLanguage;
  phase: SessionPhase;
  status: 'active' | 'completed' | 'expired';
  seed: number;
  deadline_at: string;
  current_code: string;
  last_seen_code: string;
  rolling_summary: string;
  summarized_up_to_turn: number;
  injected_mutation: InjectedMutationRecord | null;
  pre_debug_code: string;
  root_cause_statement: string;
  root_cause_submitted_at: string | null;
  resumed_count: number;
  last_autosaved_at: string;
  created_at: string;
  completed_at: string | null;
}

export interface TurnPromptDimensionScore {
  key:
    | 'goal_clarity'
    | 'io_constraints'
    | 'edge_cases_examples'
    | 'context_relevance'
    | 'verification_criteria';
  label: string;
  deterministic: number; // 0-4
  llm: number; // 0-4
  total: number; // 0-8
  matched: string[];
  rationale: string;
}

export interface TurnPromptScore {
  turn_index: number;
  phase: SessionPhase;
  deterministic_total: number; // 0-20
  llm_total: number; // 0-20
  total_40: number; // 0-40
  scored_by: 'hybrid_llm' | 'deterministic_calibrated';
  dimensions: TurnPromptDimensionScore[];
  word_count: number;
  prompt_tokens: number;
  duplicate_of_turn: number | null;
  duplicate_similarity: number;
  injection_flagged: boolean;
  summary_note: string;
}

export interface Turn {
  id: string;
  session_id: string;
  turn_index: number;
  role: 'user' | 'assistant' | 'system';
  phase: SessionPhase;
  content: string;
  code_extracted: string | null;
  tokens_in: number;
  tokens_out: number;
  cache_read: number;
  cache_write: number;
  billable_tokens: number;
  naive_tokens: number;
  optimized_tokens: number;
  model: string;
  fallback_used: boolean;
  latency_ms: number;
  layers_applied: string[];
  prompt_score?: TurnPromptScore | null;
  created_at: string;
}

export interface CodeVersion {
  id: string;
  session_id: string;
  version_num: number;
  phase: SessionPhase;
  code: string;
  diff: string;
  source: 'ai_generate' | 'bug_injection' | 'ai_fix' | 'manual_debug';
  turn_id: string | null;
  public_passed: number;
  public_total: number;
  hidden_passed: number;
  hidden_total: number;
  created_at: string;
}

export interface TestResultItem {
  test_id: string;
  name: string;
  category: string;
  is_hidden: boolean;
  passed: boolean;
  runtime_ms: number;
  // Strictly omitted for hidden tests to prevent hidden-test leakage
  input?: string;
  expected?: string;
  actual?: string;
  error?: string;
}

export interface ExecutionRecord {
  id: string;
  session_id: string;
  phase: SessionPhase;
  language: SupportedLanguage;
  public_passed: number;
  public_total: number;
  hidden_passed: number;
  hidden_total: number;
  results: TestResultItem[];
  console_output: string;
  created_at: string;
}

export interface IntegrityEvent {
  id: string;
  session_id: string;
  event_type: 'paste' | 'tab_blur' | 'typing_anomaly' | 'prompt_injection' | 'code_similarity' | 'guardrail';
  severity: 'low' | 'medium' | 'high';
  details: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface DimensionBreakdown {
  key:
    | 'goal_clarity'
    | 'io_constraints'
    | 'edge_cases_examples'
    | 'context_relevance'
    | 'verification_criteria';
  label: string;
  max_score: number; // 8
  deterministic_score: number; // 0-4
  llm_score: number; // 0-4
  llm_runs: number[]; // 3 runs
  judge_disagreement: boolean; // spread > 1
  total: number; // 0-8
  evidence_quote: string;
  turn_index: number | null;
  rationale: string;
}

export interface RobustnessReplayRun {
  run_index: number;
  seed: number;
  passed_all: boolean;
  public_passed: number;
  public_total: number;
  hidden_passed: number;
  hidden_total: number;
  error?: string;
}

export interface PromptImprovementBreakdown {
  max_score: number; // 10
  quality_delta_score: number; // 0-5
  test_progression_score: number; // 0-5
  duplicate_penalty: number; // 0-3
  duplicate_pairs: Array<{ turn_a: number; turn_b: number; similarity: number }>;
  first_prompt_quality: number;
  final_prompt_quality: number;
  total: number;
  evidence_note: string;
}

export interface TestCasesBreakdown {
  max_score: number; // 30
  public_score: number; // 0-10
  public_passed: number;
  public_total: number;
  hidden_score: number; // 0-14
  hidden_passed: number;
  hidden_total: number;
  robustness_score: number; // 0-6
  robustness_pass_at_3: number; // 0..3
  robustness_runs: RobustnessReplayRun[];
  total: number;
}

export interface DebugBreakdown {
  max_score: number; // 20
  root_cause_score: number; // 0-8
  root_cause_quote: string;
  root_cause_rationale: string;
  post_fix_score: number; // 0-8
  post_fix_passed: number;
  post_fix_total: number;
  fix_minimality_score: number; // 0-4
  diff_lines_changed: number;
  mutation_lines: number;
  total: number;
}

export type CandidateArchetype =
  | 'Precise Engineer'
  | 'Brute-Forcer'
  | 'Over-Explainer'
  | 'Blind Copy-Paster'
  | 'Strategic Debugger';

export interface ScoreOverride {
  override_total: number;
  reason: string;
  evaluator_name: string;
  created_at: string;
}

export interface Scorecard {
  session_id: string;
  challenge_id: string;
  challenge_title: string;
  candidate_name: string;
  rubric_version: string;
  total_score: number; // 0-100 (or overridden)
  computed_total_score: number;
  prompt_quality: {
    max_score: number; // 40
    total: number;
    has_disagreement: boolean;
    dimensions: DimensionBreakdown[];
  };
  per_prompt_scores?: TurnPromptScore[];
  prompt_improvement: PromptImprovementBreakdown;
  test_cases: TestCasesBreakdown;
  debug_cases: DebugBreakdown;
  // Separate from the 100-point score!
  efficiency_index: number | null;
  efficiency_unavailable_reason?: string;
  cohort_percentile: number | null;
  total_billable_tokens: number;
  total_cached_tokens: number;
  total_naive_tokens: number;
  total_optimized_tokens: number;
  token_savings_pct: number;
  archetype: CandidateArchetype;
  archetype_signals: string[];
  integrity_flag: boolean;
  integrity_risk_level: 'Low' | 'Elevated' | 'Review Recommended';
  integrity_signals: string[];
  code_similarity_pct: number;
  override: ScoreOverride | null;
  created_at: string;
}

export interface CohortRow {
  session_id: string;
  candidate_name: string;
  challenge_id: string;
  challenge_title: string;
  persona_key: string | null;
  status: string;
  total_score: number;
  prompt_quality_score: number;
  prompt_improvement_score: number;
  test_cases_score: number;
  debug_cases_score: number;
  efficiency_index: number | null;
  cohort_percentile: number | null;
  total_billable_tokens: number;
  total_naive_tokens: number;
  token_savings_pct: number;
  turns_count: number;
  gold_path_turns: number;
  gold_path_tokens: number;
  integrity_flag: boolean;
  integrity_risk_level: 'Low' | 'Elevated' | 'Review Recommended';
  archetype: CandidateArchetype;
  archetype_signals: string[];
  robustness_pass_at_3: number;
  created_at: string;
}

export interface TokenCoachAnalysis {
  estimated_tokens: number;
  budget_remaining: number;
  impact_pct: number;
  high_consumption_warning: boolean;
  detected_waste: Array<{
    type: 'repeated_context' | 'full_file_paste' | 'redundant_instructions' | 'prompt_injection';
    label: string;
    detail: string;
    savable_tokens: number;
  }>;
  hints: string[];
  duplicate_snippet?: string;
}

export interface CalibrationGoldPrompt {
  id: string;
  title: string;
  challenge_title: string;
  prompt_text: string;
  human_scores: {
    goal_clarity: number;
    io_constraints: number;
    edge_cases_examples: number;
    context_relevance: number;
    verification_criteria: number;
  };
  human_total: number;
  /** Empty until a live judge run has been recorded. */
  judge_scores: Partial<{
    goal_clarity: number;
    io_constraints: number;
    edge_cases_examples: number;
    context_relevance: number;
    verification_criteria: number;
  }>;
  /** null = the live judge has not been run on this prompt yet. */
  judge_total: number | null;
  judge_evaluated_at?: string | null;
  notes: string;
}

export interface AuditLogEntry {
  id: string;
  actor_name: string;
  actor_role: UserRole;
  action: string;
  target_id: string;
  details: string;
  created_at: string;
}

export interface Organization {
  id: string;
  name: string;
  domain: string;
  org_code: string;
  created_at: string;
}

export type DriveInviteStatus = 'pending' | 'invited' | 'started' | 'completed';

export type DriveScheduleState = 'scheduled' | 'active' | 'expired';

export interface PlacementDrive {
  id: string;
  org_id: string;
  org_name: string;
  name: string;
  description: string;
  challenge_ids: string[];
  status: 'active' | 'closed';
  active_from: string | null;
  active_until: string | null;
  schedule_state?: DriveScheduleState;
  created_by: string;
  created_at: string;
  metrics?: DriveMetrics;
}

export interface DriveCandidateRow {
  id: string;
  drive_id: string;
  candidate_name: string;
  candidate_email: string;
  candidate_phone: string;
  candidate_meta?: Record<string, string>;
  assigned_challenge_id: string;
  assigned_challenge_title: string;
  access_code: string;
  qr_data_url?: string;
  access_url: string;
  status: DriveInviteStatus;
  session_id: string | null;
  email_sent_at: string | null;
  sms_sent_at: string | null;
  email_delivery_status: string;
  created_at: string;
  // Performance metrics populated once started/completed (Evaluator/Admin only)
  total_score: number | null;
  prompt_quality_score: number | null;
  prompt_improvement_score: number | null;
  test_cases_score: number | null;
  debug_cases_score: number | null;
  efficiency_index: number | null;
  token_savings_pct: number | null;
  total_billable_tokens: number | null;
  turns_count: number | null;
  integrity_flag: boolean;
  integrity_risk_level: 'Low' | 'Elevated' | 'Review Recommended' | null;
  archetype: CandidateArchetype | null;
  robustness_pass_at_3: number | null;
}

export interface DriveMetrics {
  total_candidates: number;
  invited_count: number;
  started_count: number;
  completed_count: number;
  completion_rate_pct: number;
  avg_total_score: number | null;
  avg_efficiency_index: number | null;
  flagged_integrity_count: number;
  challenge_distribution: Array<{ challenge_id: string; title: string; count: number }>;
}

export interface OutboxMessage {
  id: string;
  drive_id: string | null;
  invite_id: string | null;
  recipient_email: string;
  recipient_phone: string;
  channel: 'resend_email' | 'twilio_sms' | 'smtp_email' | 'outbox_preview' | 'twilio_sendgrid_email';
  subject: string;
  body_text: string;
  qr_data_url: string;
  delivery_status: string;
  provider_message_id: string;
  created_at: string;
  updated_at?: string | null;
}

export interface CommsConfigStatus {
  resend_configured: boolean;
  resend_webhook_configured: boolean;
  twilio_sms_configured: boolean;
  twilio_status_callbacks: boolean;
  smtp_configured: boolean;
  email_from: string;
  /** Which email provider will be used for the next send. */
  active_email_provider: 'resend' | 'smtp' | 'none';
}

/** Real-time payload pushed to evaluator rooms when an invite, message or score changes. */
export interface DriveRealtimeEvent {
  drive_id: string;
  invite_id?: string | null;
  kind: 'invite_status' | 'delivery_status' | 'score' | 'candidates_added' | 'schedule';
  status?: string;
  at: string;
}

export interface CandidateDashboardInvite {
  id: string;
  access_code: string;
  drive_name: string;
  org_name: string;
  challenge_id: string;
  challenge_title: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  time_limit_minutes: number;
  status: 'pending' | 'invited' | 'started' | 'completed';
  session_id: string | null;
}

export interface CandidateDashboardSession {
  id: string;
  challenge_id: string;
  challenge_title: string;
  language: SupportedLanguage;
  phase: SessionPhase;
  status: 'active' | 'completed' | 'expired';
  prompts_count: number;
  avg_prompt_score: number | null;
  public_passed: number | null;
  public_total: number | null;
  total_score: number | null;
  created_at: string;
  completed_at: string | null;
}


