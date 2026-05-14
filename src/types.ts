export type Severity = "info" | "warning" | "error" | "critical";

export type IssueType =
  | "uncaught_frontend_error"
  | "failed_api_request"
  | "feature_expectation_failed"
  | "stalled_loading"
  | "dead_click"
  | "unexpected_navigation"
  | "missing_success_state"
  | "basic_visual_regression"
  | "user_reported_subjective_issue";

export type SessionStatus = "starting" | "running" | "stopped" | "failed";

export interface Project {
  id: string;
  owner_id?: string;
  name: string;
  repo_url?: string;
  default_branch?: string;
  framework_hint: "nextjs" | "react-spa" | "vite" | "unknown";
  created_at: string;
}

export interface Environment {
  id: string;
  project_id: string;
  kind: "local_tunnel" | "preview_url" | "sandbox_devserver";
  base_url: string;
  auth_strategy: "none" | "cookie_seed" | "credential_vault" | "scripted_login";
  created_at: string;
}

export interface Session {
  id: string;
  project_id: string;
  environment_id: string;
  started_by: "agent" | "user" | "system";
  browser_endpoint?: string;
  browser_cdp_url?: string;
  browser_cdp_port?: number;
  status: SessionStatus;
  started_at: string;
  ended_at?: string;
}

export interface SessionEvent<TPayload extends object = Record<string, unknown>> {
  id: string;
  session_id: string;
  seq: number;
  ts: string;
  type:
    | "runtime_marker"
    | "nav"
    | "click"
    | "input"
    | "console_error"
    | "console_warning"
    | "network_request"
    | "network_response"
    | "network_failure"
    | "uncaught_exception"
    | "dom_snapshot_ref"
    | "aria_snapshot_ref"
    | "screenshot_ref"
    | "trace_ref"
    | "video_ref"
    | "user_note"
    | "rage_click_signal"
    | "layout_shift_signal";
  page_id: string;
  frame_id: string;
  severity: Severity;
  payload: TPayload;
}

export type RuntimeMarkerPhase = "start" | "checkpoint" | "success" | "failure";

export interface RuntimeMarker {
  [key: string]: unknown;
  feature: string;
  name: string;
  phase: RuntimeMarkerPhase;
  source?: "frontend" | "backend";
  trace_id?: string;
  expectation_id?: string;
  data?: Record<string, string | number | boolean | null>;
}

export interface ExpectationScope {
  route_contains?: string;
  url_contains?: string;
  test_id?: string;
}

export type ExpectationTrigger =
  | { kind: "click"; target?: { test_id?: string; text?: string; selector?: string } }
  | { kind: "navigation"; url_contains?: string }
  | { kind: "marker_seen"; name: string; feature?: string }
  | { kind: "manual_session_start" };

export type ExpectedSignal =
  | { kind: "marker_seen"; name: string; feature?: string; within_ms?: number; required?: boolean }
  | { kind: "marker_sequence"; names: string[]; feature?: string; within_ms?: number; required?: boolean }
  | { kind: "visible_text"; text: string; within_ms?: number; required?: boolean }
  | { kind: "url_contains"; value: string; within_ms?: number; required?: boolean }
  | { kind: "network_success"; url_includes?: string; method?: string; within_ms?: number; required?: boolean }
  | { kind: "element_present"; selector?: string; test_id?: string; text?: string; within_ms?: number; required?: boolean }
  | { kind: "no_frontend_error"; within_ms?: number; required?: boolean }
  | { kind: "no_failed_api_request"; url_includes?: string; within_ms?: number; required?: boolean };

export type FailureSignal =
  | { kind: "marker_seen"; name: string; feature?: string }
  | { kind: "failed_api_request"; url_includes?: string; status_at_least?: number }
  | { kind: "frontend_error" }
  | { kind: "unexpected_navigation"; url_contains?: string };

export interface EvaluatedSignal {
  kind: ExpectedSignal["kind"] | FailureSignal["kind"];
  name?: string;
  detail?: string;
  event_seq?: number;
  matched: boolean;
}

export interface FeatureExpectation {
  id: string;
  project_id?: string;
  session_id?: string;
  feature_name: string;
  intent_summary: string;
  source: "agent_declared" | "user_declared" | "inferred";
  status: "active" | "satisfied" | "violated" | "dismissed";
  scope?: ExpectationScope;
  triggers: ExpectationTrigger[];
  expected_signals: ExpectedSignal[];
  failure_signals: FailureSignal[];
  created_at: string;
}

export interface CreateExpectationInput {
  project_id?: string;
  session_id?: string;
  feature_name: string;
  intent_summary: string;
  source?: FeatureExpectation["source"];
  status?: FeatureExpectation["status"];
  scope?: ExpectationScope;
  triggers: ExpectationTrigger[];
  expected_signals: ExpectedSignal[];
  failure_signals?: FailureSignal[];
}

export interface ExpectationEvaluation {
  id: string;
  expectation_id: string;
  session_id: string;
  status: "pending" | "satisfied" | "violated" | "inconclusive";
  matched_trigger_seq?: number;
  satisfied_signals: EvaluatedSignal[];
  missing_signals: EvaluatedSignal[];
  failure_signals: EvaluatedSignal[];
  issue_id?: string;
  created_at: string;
}

export interface Issue {
  id: string;
  session_id: string;
  type: IssueType;
  severity: Severity;
  confidence: number;
  title: string;
  actual_outcome: string;
  expected_outcome: string;
  first_event_seq: number;
  last_event_seq: number;
  status: "open" | "acknowledged" | "repro_generated" | "validated" | "dismissed";
  fingerprint: string;
  created_at: string;
}

export type LocatorPlan =
  | { kind: "role"; role: string; name?: string }
  | { kind: "label"; text: string }
  | { kind: "text"; text: string }
  | { kind: "testId"; testId: string }
  | { kind: "css"; selector: string };

export type ReproStep =
  | { action: "goto"; url: string }
  | { action: "click"; locator: LocatorPlan; source_event_seq?: number }
  | { action: "fill"; locator: LocatorPlan; value: string; source_event_seq?: number };

export type FlowAction =
  | { action: "navigate"; url: string }
  | { action: "click"; locator: LocatorPlan }
  | { action: "fill"; locator: LocatorPlan; value: string }
  | { action: "wait"; ms?: number; load_state?: "load" | "domcontentloaded" | "networkidle" };

export interface FlowRunResult {
  session_id: string;
  actions_run: number;
}

export type ReproAssertion =
  | { kind: "no_page_errors" }
  | { kind: "no_failed_response"; urlIncludes: string; statusAtLeast: number }
  | { kind: "network_success"; urlIncludes: string }
  | { kind: "marker_seen"; name: string }
  | { kind: "marker_sequence"; names: string[] }
  | { kind: "visible_text"; text: string }
  | { kind: "url_contains"; value: string };

export interface Repro {
  id: string;
  issue_id: string;
  language: "ts";
  playwright_version: string;
  script_text: string;
  assertion_strategy: string;
  flake_score: number;
  steps: ReproStep[];
  assertions: ReproAssertion[];
  minimization?: {
    original_step_count: number;
    minimized_step_count: number;
    removed_step_count: number;
    attempted_removals: number;
    accepted_removals: number;
  };
  created_at: string;
}

export interface FixAttempt {
  id: string;
  issue_id: string;
  attempt_no: number;
  status: "started" | "patch_recorded" | "validated" | "validation_failed" | "rolled_back";
  patch_artifact_id?: string;
  validation?: ValidationResult;
  summary?: string;
  created_at: string;
  updated_at: string;
}

export interface ValidationAttempt {
  status: "passed" | "failed";
  started_at: string;
  ended_at: string;
  errors: string[];
}

export interface Artifact {
  id: string;
  owner_type: "session" | "issue" | "repro" | "fix_attempt";
  owner_id: string;
  artifact_type:
    | "trace"
    | "video"
    | "screenshot"
    | "dom_snapshot"
    | "aria_snapshot"
    | "patch"
    | "console_excerpt"
    | "network_excerpt"
    | "repro_script";
  storage_url: string;
  sha256?: string;
  size_bytes?: number;
  created_at: string;
}

export interface ArtifactContent {
  artifact: Artifact;
  encoding: "utf8" | "base64";
  content: string;
}

export interface IssueBundle {
  issue: Issue;
  summary: IssueBundleSummary;
  events: SessionEvent[];
  artifacts: Artifact[];
  repro?: Repro;
  expectation?: FeatureExpectation;
  evaluation?: ExpectationEvaluation;
}

export interface IssueBundleSummary {
  diagnosis: string;
  expected: string;
  actual: string;
  observed_markers: string[];
  missing_signals: string[];
  failure_signals: string[];
  likely_fix_area?: string;
  repro_id?: string;
  next_actions: string[];
  artifact_counts: Partial<Record<Artifact["artifact_type"], number>>;
}

export interface StartSessionInput {
  project_name?: string;
  base_url: string;
  repo_url?: string;
  started_by?: "agent" | "user" | "system";
  headless?: boolean;
  record_video?: boolean;
}

export interface CheckAppUrlInput {
  base_url: string;
  timeout_ms?: number;
}

export interface AppUrlCheckResult {
  reachable: boolean;
  status?: number;
  final_url?: string;
  error?: string;
}

export interface ValidationResult {
  repro_id: string;
  status: "passed" | "failed";
  started_at: string;
  ended_at: string;
  errors: string[];
  attempts?: ValidationAttempt[];
  flake_score?: number;
}
