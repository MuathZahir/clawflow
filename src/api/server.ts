import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { URL } from "node:url";
import { core } from "../core/flowfix-core.js";
import { DAEMON_CAPABILITIES } from "../daemon/capabilities.js";
import type {
  Artifact,
  CheckAppUrlInput,
  CreateExpectationInput,
  FeatureExpectation,
  FlowAction,
  LocatorPlan,
  StartSessionInput
} from "../types.js";

const defaultPort = 4317;
const port = parsePort(process.env.PORT, defaultPort);
const host = process.env.HOST ?? "127.0.0.1";
const retryLimit = parsePort(process.env.PORT_RETRY_LIMIT, 10);

const server = createServer(async (request, response) => {
  try {
    await route(request, response);
  } catch (error) {
    sendJson(response, statusFromError(error), {
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

listenWithPortFallback(port, {
  host,
  retryLimit,
  retryOnAddressInUse: process.env.PORT === undefined
});

function listenWithPortFallback(
  startPort: number,
  options: { host: string; retryLimit: number; retryOnAddressInUse: boolean }
): void {
  let currentPort = startPort;
  let retries = 0;

  server.on("error", (error: NodeJS.ErrnoException) => {
    if (isRetryableListenError(error) && options.retryOnAddressInUse && retries < options.retryLimit) {
      const previousPort = currentPort;
      currentPort += 1;
      retries += 1;
      console.warn(`Port ${previousPort} is unavailable; trying ${currentPort}.`);
      server.listen(currentPort, options.host);
      return;
    }

    console.error(error.message);
    process.exitCode = 1;
  });

  server.listen(currentPort, options.host, () => {
    console.log(`Clawflow Control API listening on http://${options.host}:${currentPort}`);
  });
}

async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const method = request.method ?? "GET";
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
  const path = trimTrailingSlash(url.pathname);

  if (method === "GET" && path === "/health") {
    sendJson(response, 200, {
      status: "ok",
      pid: process.pid,
      capabilities: [...DAEMON_CAPABILITIES]
    });
    return;
  }

  if (method === "GET" && path === "/sessions") {
    const limit = Number(url.searchParams.get("limit") ?? 25);
    sendJson(response, 200, { sessions: core.listSessions().slice(0, clamp(limit, 1, 100)) });
    return;
  }

  if (method === "POST" && path === "/app/check_url") {
    const body = await readJson(request);
    sendJson(response, 200, { result: await core.checkAppUrl(parseCheckAppUrl(body)) });
    return;
  }

  if (method === "POST" && path === "/sessions") {
    const body = await readJson(request);
    const session = await core.startSession(parseStartSession(body));
    sendJson(response, 201, { session });
    return;
  }

  const sessionMatch = path.match(/^\/sessions\/([^/]+)$/);
  if (sessionMatch && method === "GET") {
    const sessionId = sessionMatch[1]!;
    sendJson(response, 200, {
      session: core.getSession(sessionId),
      issues: core.listIssues(sessionId)
    });
    return;
  }

  const stopMatch = path.match(/^\/sessions\/([^/]+)\/stop$/);
  if (stopMatch && method === "POST") {
    const sessionId = stopMatch[1]!;
    sendJson(response, 200, {
      session: await core.stopSession(sessionId),
      issues: core.listIssues(sessionId)
    });
    return;
  }

  const completeMatch = path.match(/^\/sessions\/([^/]+)\/complete$/);
  if (completeMatch && method === "POST") {
    const sessionId = completeMatch[1]!;
    const session = await core.stopSession(sessionId);
    const issues = core.listIssues(sessionId);
    const evaluations = core.listExpectationEvaluations({ sessionId });
    sendJson(response, 200, {
      session,
      issues,
      evaluations,
      completion: sessionCompletionSummary(sessionId, evaluations, issues)
    });
    return;
  }

  const issuesMatch = path.match(/^\/sessions\/([^/]+)\/issues$/);
  if (issuesMatch && method === "GET") {
    sendJson(response, 200, { issues: core.listIssues(issuesMatch[1]!) });
    return;
  }

  const sessionArtifactsMatch = path.match(/^\/sessions\/([^/]+)\/artifacts$/);
  if (sessionArtifactsMatch && method === "GET") {
    sendJson(response, 200, { artifacts: core.listArtifacts("session", sessionArtifactsMatch[1]!) });
    return;
  }

  const sessionActionsMatch = path.match(/^\/sessions\/([^/]+)\/actions\/run$/);
  if (sessionActionsMatch && method === "POST") {
    const body = await readJson(request);
    sendJson(response, 200, {
      result: await core.runFlowActions(sessionActionsMatch[1]!, parseFlowActions(body))
    });
    return;
  }

  const notesMatch = path.match(/^\/sessions\/([^/]+)\/notes$/);
  if (notesMatch && method === "POST") {
    const body = await readJson(request);
    const note = stringBody(body, "note");
    sendJson(response, 201, { issue: core.addUserNote(notesMatch[1]!, note) });
    return;
  }

  const sessionExpectationsMatch = path.match(/^\/sessions\/([^/]+)\/expectations$/);
  if (sessionExpectationsMatch && method === "POST") {
    const body = await readJson(request);
    sendJson(response, 200, {
      expectation: core.attachExpectationToSession(stringBody(body, "expectation_id"), sessionExpectationsMatch[1]!)
    });
    return;
  }

  const sessionExpectationEvaluationMatch = path.match(/^\/sessions\/([^/]+)\/evaluate_expectations$/);
  if (sessionExpectationEvaluationMatch && method === "POST") {
    const sessionId = sessionExpectationEvaluationMatch[1]!;
    sendJson(response, 200, {
      evaluations: core.evaluateSessionExpectations(sessionId),
      issues: core.listIssues(sessionId)
    });
    return;
  }

  const sessionMarkersMatch = path.match(/^\/sessions\/([^/]+)\/markers$/);
  if (sessionMarkersMatch && method === "GET") {
    sendJson(response, 200, { markers: core.listMarkers(sessionMarkersMatch[1]!) });
    return;
  }

  if (method === "POST" && path === "/ingest/marker") {
    const body = await readJson(request);
    const sessionId = stringBody(body, "session_id");
    sendJson(response, 201, {
      marker: core.ingestRuntimeMarker(sessionId, {
        source: optionalStringBody(body, "source"),
        trace_id: optionalStringBody(body, "trace_id"),
        feature: body.feature,
        name: body.name,
        phase: body.phase,
        expectation_id: optionalStringBody(body, "expectation_id"),
        data: optionalObjectBody(body, "data")
      })
    });
    return;
  }

  if (method === "POST" && path === "/expectations") {
    const body = await readJson(request);
    sendJson(response, 201, { expectation: core.createExpectation(parseCreateExpectation(body)) });
    return;
  }

  if (method === "GET" && path === "/expectations") {
    sendJson(response, 200, {
      expectations: core.listExpectations({
        projectId: optionalQuery(url, "project_id"),
        sessionId: optionalQuery(url, "session_id"),
        status: expectationStatusQuery(url)
      })
    });
    return;
  }

  const expectationMatch = path.match(/^\/expectations\/([^/]+)$/);
  if (expectationMatch && method === "GET") {
    sendJson(response, 200, { expectation: core.getExpectation(expectationMatch[1]!) });
    return;
  }

  const bundleMatch = path.match(/^\/issues\/([^/]+)\/bundle$/);
  if (bundleMatch && method === "GET") {
    sendJson(response, 200, core.getIssueBundle(bundleMatch[1]!));
    return;
  }

  const fixAttemptsMatch = path.match(/^\/issues\/([^/]+)\/fix_attempts$/);
  if (fixAttemptsMatch && method === "POST") {
    const body = await readJson(request);
    sendJson(response, 201, {
      attempt: core.startFixAttempt(fixAttemptsMatch[1]!, optionalStringBody(body, "summary"))
    });
    return;
  }

  const fixAttemptMatch = path.match(/^\/fix_attempts\/([^/]+)$/);
  if (fixAttemptMatch && method === "GET") {
    sendJson(response, 200, { attempt: core.getFixAttempt(fixAttemptMatch[1]!) });
    return;
  }

  const applyFixPatchMatch = path.match(/^\/fix_attempts\/([^/]+)\/apply_patch$/);
  if (applyFixPatchMatch && method === "POST") {
    const body = await readJson(request);
    sendJson(response, 200, {
      attempt: await core.recordFixPatch(
        applyFixPatchMatch[1]!,
        stringBody(body, "patch"),
        optionalStringBody(body, "summary")
      )
    });
    return;
  }

  const validateFixAttemptMatch = path.match(/^\/fix_attempts\/([^/]+)\/validate$/);
  if (validateFixAttemptMatch && method === "POST") {
    const body = await readJson(request);
    sendJson(response, 200, {
      attempt: await core.validateFixAttempt(
        validateFixAttemptMatch[1]!,
        optionalStringBody(body, "base_url")
      )
    });
    return;
  }

  const rollbackFixMatch = path.match(/^\/fix_attempts\/([^/]+)\/rollback$/);
  if (rollbackFixMatch && method === "POST") {
    sendJson(response, 200, { attempt: core.rollbackFixAttempt(rollbackFixMatch[1]!) });
    return;
  }

  if (method === "GET" && path === "/artifacts") {
    const ownerType = artifactOwnerType(url.searchParams.get("owner_type"));
    const ownerId = url.searchParams.get("owner_id");
    if (!ownerId) {
      throw new Error("Missing required string field: owner_id");
    }
    sendJson(response, 200, { artifacts: core.listArtifacts(ownerType, ownerId) });
    return;
  }

  if (method === "GET" && path === "/artifacts/console_excerpt") {
    sendJson(response, 200, {
      events: core.getConsoleExcerpt({
        issueId: optionalQuery(url, "issue_id"),
        sessionId: optionalQuery(url, "session_id"),
        limit: numberQuery(url, "limit", 50)
      })
    });
    return;
  }

  if (method === "GET" && path === "/artifacts/network_excerpt") {
    sendJson(response, 200, {
      events: core.getNetworkExcerpt({
        issueId: optionalQuery(url, "issue_id"),
        sessionId: optionalQuery(url, "session_id"),
        limit: numberQuery(url, "limit", 50)
      })
    });
    return;
  }

  const artifactMatch = path.match(/^\/artifacts\/([^/]+)$/);
  if (artifactMatch && method === "GET") {
    sendJson(response, 200, { artifact: core.getArtifact(artifactMatch[1]!) });
    return;
  }

  const artifactContentMatch = path.match(/^\/artifacts\/([^/]+)\/content$/);
  if (artifactContentMatch && method === "GET") {
    sendJson(response, 200, await core.readArtifactContent(artifactContentMatch[1]!));
    return;
  }

  const reproMatch = path.match(/^\/issues\/([^/]+)\/repro$/);
  if (reproMatch && method === "POST") {
    const body = await readJson(request);
    sendJson(response, 201, {
      repro: await core.generateRepro(reproMatch[1]!, numberBody(body, "max_steps", 20))
    });
    return;
  }

  if (method === "POST" && path === "/validation/repro") {
    const body = await readJson(request);
    sendJson(response, 200, {
      validation: await core.runRepro(stringBody(body, "repro_id"), optionalStringBody(body, "base_url"))
    });
    return;
  }

  sendJson(response, 404, { error: `No route for ${method} ${path}` });
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  if (chunks.length === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {};
  }

  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function parseStartSession(body: Record<string, unknown>): StartSessionInput {
  return {
    base_url: stringBody(body, "base_url"),
    project_name: optionalStringBody(body, "project_name"),
    repo_url: optionalStringBody(body, "repo_url"),
    headless: booleanBody(body, "headless", true),
    record_video: booleanBody(body, "record_video", false),
    started_by: "user"
  };
}

function parseCheckAppUrl(body: Record<string, unknown>): CheckAppUrlInput {
  return {
    base_url: stringBody(body, "base_url"),
    timeout_ms: optionalNumberBody(body, "timeout_ms")
  };
}

function parseCreateExpectation(body: Record<string, unknown>): CreateExpectationInput {
  return {
    project_id: optionalStringBody(body, "project_id"),
    session_id: optionalStringBody(body, "session_id"),
    feature_name: stringBody(body, "feature_name"),
    intent_summary: stringBody(body, "intent_summary"),
    source: expectationSourceBody(body),
    scope: optionalObjectBody(body, "scope"),
    triggers: arrayBody(body, "triggers") as CreateExpectationInput["triggers"],
    expected_signals: arrayBody(body, "expected_signals") as CreateExpectationInput["expected_signals"],
    failure_signals: optionalArrayBody(body, "failure_signals") as CreateExpectationInput["failure_signals"]
  };
}

function parseFlowActions(body: Record<string, unknown>): FlowAction[] {
  const actions = arrayBody(body, "actions");
  return actions.map((action, index) => parseFlowAction(action, `actions[${index}]`));
}

function parseFlowAction(value: unknown, path: string): FlowAction {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid flow ${path}: expected an object.`);
  }
  const action = value as Record<string, unknown>;
  const kind = stringBody(action, "action");

  if (kind === "navigate") {
    return { action: "navigate", url: stringBody(action, "url") };
  }
  if (kind === "click") {
    return { action: "click", locator: parseLocatorPlan(action.locator, `${path}.locator`) };
  }
  if (kind === "fill") {
    return { action: "fill", locator: parseLocatorPlan(action.locator, `${path}.locator`), value: stringBody(action, "value") };
  }
  if (kind === "wait") {
    const loadState = optionalStringBody(action, "load_state");
    if (loadState && loadState !== "load" && loadState !== "domcontentloaded" && loadState !== "networkidle") {
      throw new Error(`Invalid flow ${path}.load_state: expected load, domcontentloaded, or networkidle.`);
    }
    return {
      action: "wait",
      ms: optionalNumberBody(action, "ms"),
      load_state: loadState as Extract<FlowAction, { action: "wait" }>["load_state"]
    };
  }

  throw new Error(`Invalid flow ${path}.action: expected navigate, click, fill, or wait.`);
}

function sessionCompletionSummary(
  sessionId: string,
  evaluations: Array<{ status: string }>,
  issues: unknown[]
): Record<string, unknown> {
  const markerCount = core.listMarkers(sessionId).length;
  const unresolvedEvaluations = evaluations.filter((evaluation) => evaluation.status === "pending" || evaluation.status === "inconclusive");
  const inconclusiveReason =
    markerCount === 0 && unresolvedEvaluations.length > 0 && issues.length === 0
      ? "No runtime markers were captured for this completed session, so Clawflow could not prove the marker expectation passed or failed."
      : undefined;

  return stripUndefined({
    marker_count: markerCount,
    issue_count: issues.length,
    evaluation_count: evaluations.length,
    pending_evaluation_count: evaluations.filter((evaluation) => evaluation.status === "pending").length,
    inconclusive_evaluation_count: evaluations.filter((evaluation) => evaluation.status === "inconclusive").length,
    inconclusive_reason: inconclusiveReason
  });
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as T;
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, stripUndefined(item)])
  ) as T;
}

function parseLocatorPlan(value: unknown, path: string): LocatorPlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid flow ${path}: expected a locator object.`);
  }
  const locator = value as Record<string, unknown>;
  const kind = stringBody(locator, "kind");
  if (kind === "role") {
    return { kind, role: stringBody(locator, "role"), name: optionalStringBody(locator, "name") };
  }
  if (kind === "label") {
    return { kind, text: stringBody(locator, "text") };
  }
  if (kind === "text") {
    return { kind, text: stringBody(locator, "text") };
  }
  if (kind === "testId") {
    return { kind, testId: stringBody(locator, "testId") };
  }
  if (kind === "css") {
    return { kind, selector: stringBody(locator, "selector") };
  }
  throw new Error(`Invalid flow ${path}.kind: expected role, label, text, testId, or css.`);
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body, null, 2));
}

function trimTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function stringBody(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Missing required string field: ${key}`);
  }
  return value;
}

function optionalStringBody(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function numberBody(body: Record<string, unknown>, key: string, fallback: number): number {
  const value = body[key];
  return typeof value === "number" ? value : fallback;
}

function booleanBody(body: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = body[key];
  return typeof value === "boolean" ? value : fallback;
}

function optionalNumberBody(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  return typeof value === "number" ? value : undefined;
}

function arrayBody(body: Record<string, unknown>, key: string): unknown[] {
  const value = body[key];
  if (!Array.isArray(value)) {
    throw new Error(`Missing required array field: ${key}`);
  }
  return value;
}

function optionalArrayBody(body: Record<string, unknown>, key: string): unknown[] | undefined {
  const value = body[key];
  return Array.isArray(value) ? value : undefined;
}

function optionalObjectBody(body: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = body[key];
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function expectationSourceBody(body: Record<string, unknown>): FeatureExpectation["source"] | undefined {
  const value = optionalStringBody(body, "source");
  if (!value) {
    return undefined;
  }
  if (value === "agent_declared" || value === "user_declared" || value === "inferred") {
    return value;
  }
  throw new Error(`Invalid expectation source: ${value}`);
}

function optionalQuery(url: URL, key: string): string | undefined {
  const value = url.searchParams.get(key);
  return value && value.trim() !== "" ? value : undefined;
}

function numberQuery(url: URL, key: string, fallback: number): number {
  const value = Number(url.searchParams.get(key) ?? fallback);
  return clamp(value, 1, 250);
}

function expectationStatusQuery(url: URL): FeatureExpectation["status"] | undefined {
  const value = optionalQuery(url, "status");
  if (!value) {
    return undefined;
  }
  if (value === "active" || value === "satisfied" || value === "violated" || value === "dismissed") {
    return value;
  }
  throw new Error(`Invalid expectation status: ${value}`);
}

function artifactOwnerType(value: string | null): Artifact["owner_type"] {
  if (value === "session" || value === "issue" || value === "repro" || value === "fix_attempt") {
    return value;
  }
  throw new Error("Missing required string field: owner_type");
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

function parsePort(value: string | undefined, fallback: number): number {
  const parsed = Number(value ?? fallback);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : fallback;
}

function isRetryableListenError(error: NodeJS.ErrnoException): boolean {
  return error.code === "EADDRINUSE" || error.code === "EACCES";
}

function statusFromError(error: unknown): number {
  if (!(error instanceof Error)) {
    return 500;
  }
  if (error.message.startsWith("Unknown") || error.message.startsWith("No route")) {
    return 404;
  }
  if (error.message.startsWith("Missing") || error.message.startsWith("Invalid expectation") || error.message.includes("JSON")) {
    return 400;
  }
  return 500;
}
