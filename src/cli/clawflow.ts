#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type ParsedArgs = {
  flags: Map<string, string | boolean>;
  positionals: string[];
};

const defaultHost = "127.0.0.1";
const defaultPort = 4317;

try {
  const parsed = parseArgs(process.argv.slice(2));
  const command = parsed.positionals[0];
  const subcommand = parsed.positionals[1];

  if (!command || command === "help" || flag(parsed, "help")) {
    printHelp();
    process.exit(0);
  }

  const result = await runCommand(command, subcommand, parsed);
  writeJson(result);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
}

async function runCommand(command: string, subcommand: string | undefined, parsed: ParsedArgs): Promise<unknown> {
  if (command === "daemon") {
    return runDaemonCommand(subcommand, parsed);
  }

  if (command === "session") {
    return runSessionCommand(subcommand, parsed);
  }

  if (command === "expectation") {
    return runExpectationCommand(subcommand, parsed);
  }

  if (command === "marker") {
    return runMarkerCommand(subcommand, parsed);
  }

  if (command === "issue") {
    return runIssueCommand(subcommand, parsed);
  }

  if (command === "fix") {
    return runFixCommand(subcommand, parsed);
  }

  if (command === "artifact") {
    return runArtifactCommand(subcommand, parsed);
  }

  if (command === "validation") {
    return runValidationCommand(subcommand, parsed);
  }

  throw new Error(`Unknown command: ${command}`);
}

async function runDaemonCommand(subcommand: string | undefined, parsed: ParsedArgs): Promise<unknown> {
  if (subcommand === "status") {
    const health = await fetchHealth(false);
    return {
      daemon: {
        running: Boolean(health),
        host: defaultHost,
        port: defaultPort,
        ...(health ?? {})
      }
    };
  }

  if (subcommand === "start" || subcommand === "ensure") {
    await ensureDaemonRunning(parsed);
    const health = await fetchHealth(false);
    return {
      daemon: {
        running: Boolean(health),
        host: defaultHost,
        port: defaultPort,
        ...(health ?? {})
      }
    };
  }

  throw new Error("Usage: clawflow daemon <status|start|ensure>");
}

async function runSessionCommand(subcommand: string | undefined, parsed: ParsedArgs): Promise<unknown> {
  if (subcommand === "check-app-url") {
    return apiRequest("POST", "/app/check_url", {
      base_url: requireFlag(parsed, "base-url"),
      timeout_ms: optionalNumberFlag(parsed, "timeout-ms")
    }, parsed);
  }

  if (subcommand === "start") {
    return apiRequest("POST", "/sessions", {
      base_url: requireFlag(parsed, "base-url"),
      project_name: optionalFlag(parsed, "project-name"),
      repo_url: optionalFlag(parsed, "repo-url"),
      headless: !booleanFlag(parsed, "headed"),
      record_video: booleanFlag(parsed, "record-video")
    }, parsed);
  }

  if (subcommand === "complete") {
    const sessionId = requireFlag(parsed, "session-id");
    return apiRequest("POST", `/sessions/${encodeURIComponent(sessionId)}/complete`, {}, parsed);
  }

  if (subcommand === "stop") {
    const sessionId = requireFlag(parsed, "session-id");
    return apiRequest("POST", `/sessions/${encodeURIComponent(sessionId)}/stop`, {}, parsed);
  }

  if (subcommand === "get") {
    const sessionId = requireFlag(parsed, "session-id");
    return apiRequest("GET", `/sessions/${encodeURIComponent(sessionId)}`, undefined, parsed);
  }

  if (subcommand === "list") {
    return apiRequest("GET", `/sessions?limit=${optionalNumberFlag(parsed, "limit") ?? 25}`, undefined, parsed);
  }

  throw new Error("Usage: clawflow session <check-app-url|start|complete|stop|get|list>");
}

async function runExpectationCommand(subcommand: string | undefined, parsed: ParsedArgs): Promise<unknown> {
  if (subcommand === "create") {
    const body = expectationBody(parsed);
    return apiRequest("POST", "/expectations", body, parsed);
  }

  if (subcommand === "attach-to-session" || subcommand === "attach") {
    const sessionId = requireFlag(parsed, "session-id");
    return apiRequest("POST", `/sessions/${encodeURIComponent(sessionId)}/expectations`, {
      expectation_id: requireFlag(parsed, "expectation-id")
    }, parsed);
  }

  if (subcommand === "evaluate-session" || subcommand === "evaluate") {
    const sessionId = requireFlag(parsed, "session-id");
    return apiRequest("POST", `/sessions/${encodeURIComponent(sessionId)}/evaluate_expectations`, {}, parsed);
  }

  if (subcommand === "get") {
    const expectationId = requireFlag(parsed, "expectation-id");
    return apiRequest("GET", `/expectations/${encodeURIComponent(expectationId)}`, undefined, parsed);
  }

  if (subcommand === "list") {
    const query = new URLSearchParams();
    appendOptionalQuery(query, "project_id", optionalFlag(parsed, "project-id"));
    appendOptionalQuery(query, "session_id", optionalFlag(parsed, "session-id"));
    appendOptionalQuery(query, "status", optionalFlag(parsed, "status"));
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return apiRequest("GET", `/expectations${suffix}`, undefined, parsed);
  }

  throw new Error("Usage: clawflow expectation <create|attach-to-session|evaluate-session|get|list>");
}

async function runMarkerCommand(subcommand: string | undefined, parsed: ParsedArgs): Promise<unknown> {
  if (subcommand === "list") {
    const sessionId = requireFlag(parsed, "session-id");
    return apiRequest("GET", `/sessions/${encodeURIComponent(sessionId)}/markers`, undefined, parsed);
  }

  if (subcommand === "ingest") {
    return apiRequest("POST", "/ingest/marker", {
      session_id: requireFlag(parsed, "session-id"),
      source: optionalFlag(parsed, "source") ?? "backend",
      trace_id: optionalFlag(parsed, "trace-id"),
      feature: requireFlag(parsed, "feature"),
      name: requireFlag(parsed, "name"),
      phase: requireFlag(parsed, "phase"),
      expectation_id: optionalFlag(parsed, "expectation-id"),
      data: optionalJsonFlag<Record<string, unknown>>(parsed, "data-json")
    }, parsed);
  }

  throw new Error("Usage: clawflow marker <list|ingest>");
}

async function runIssueCommand(subcommand: string | undefined, parsed: ParsedArgs): Promise<unknown> {
  if (subcommand === "list") {
    const sessionId = requireFlag(parsed, "session-id");
    return apiRequest("GET", `/sessions/${encodeURIComponent(sessionId)}/issues`, undefined, parsed);
  }

  if (subcommand === "bundle" || subcommand === "get-bundle") {
    const issueId = requireFlag(parsed, "issue-id");
    return apiRequest("GET", `/issues/${encodeURIComponent(issueId)}/bundle`, undefined, parsed);
  }

  if (subcommand === "generate-repro" || subcommand === "repro") {
    const issueId = requireFlag(parsed, "issue-id");
    return apiRequest("POST", `/issues/${encodeURIComponent(issueId)}/repro`, {
      max_steps: optionalNumberFlag(parsed, "max-steps")
    }, parsed);
  }

  if (subcommand === "add-note" || subcommand === "note") {
    const sessionId = requireFlag(parsed, "session-id");
    return apiRequest("POST", `/sessions/${encodeURIComponent(sessionId)}/notes`, {
      note: requireFlag(parsed, "note")
    }, parsed);
  }

  throw new Error("Usage: clawflow issue <list|bundle|generate-repro|add-note>");
}

async function runFixCommand(subcommand: string | undefined, parsed: ParsedArgs): Promise<unknown> {
  if (subcommand === "start") {
    const issueId = requireFlag(parsed, "issue-id");
    return apiRequest("POST", `/issues/${encodeURIComponent(issueId)}/fix_attempts`, {
      summary: optionalFlag(parsed, "summary")
    }, parsed);
  }

  if (subcommand === "get" || subcommand === "get-attempt") {
    const attemptId = requireFlag(parsed, "attempt-id");
    return apiRequest("GET", `/fix_attempts/${encodeURIComponent(attemptId)}`, undefined, parsed);
  }

  if (subcommand === "apply-patch") {
    const attemptId = requireFlag(parsed, "attempt-id");
    return apiRequest("POST", `/fix_attempts/${encodeURIComponent(attemptId)}/apply_patch`, {
      patch: patchText(parsed),
      summary: optionalFlag(parsed, "summary")
    }, parsed);
  }

  if (subcommand === "validate" || subcommand === "validate-attempt") {
    const attemptId = requireFlag(parsed, "attempt-id");
    return apiRequest("POST", `/fix_attempts/${encodeURIComponent(attemptId)}/validate`, {
      base_url: optionalFlag(parsed, "base-url")
    }, parsed);
  }

  if (subcommand === "rollback") {
    const attemptId = requireFlag(parsed, "attempt-id");
    return apiRequest("POST", `/fix_attempts/${encodeURIComponent(attemptId)}/rollback`, {}, parsed);
  }

  throw new Error("Usage: clawflow fix <start|get|apply-patch|validate|rollback>");
}

async function runArtifactCommand(subcommand: string | undefined, parsed: ParsedArgs): Promise<unknown> {
  if (subcommand === "list") {
    const query = new URLSearchParams({
      owner_type: requireFlag(parsed, "owner-type"),
      owner_id: requireFlag(parsed, "owner-id")
    });
    return apiRequest("GET", `/artifacts?${query.toString()}`, undefined, parsed);
  }

  if (subcommand === "get-content") {
    const artifactId = requireFlag(parsed, "artifact-id");
    return apiRequest("GET", `/artifacts/${encodeURIComponent(artifactId)}/content`, undefined, parsed);
  }

  if (subcommand === "get-trace") {
    const sessionId = requireFlag(parsed, "session-id");
    const artifacts = await apiRequest("GET", `/sessions/${encodeURIComponent(sessionId)}/artifacts`, undefined, parsed) as {
      artifacts?: Array<{ artifact_type?: string }>;
    };
    const trace = artifacts.artifacts?.find((artifact) => artifact.artifact_type === "trace");
    return { artifact: trace ?? null };
  }

  if (subcommand === "get-console-excerpt") {
    const query = excerptQuery(parsed);
    return apiRequest("GET", `/artifacts/console_excerpt?${query.toString()}`, undefined, parsed);
  }

  if (subcommand === "get-network-excerpt") {
    const query = excerptQuery(parsed);
    return apiRequest("GET", `/artifacts/network_excerpt?${query.toString()}`, undefined, parsed);
  }

  throw new Error("Usage: clawflow artifact <list|get-content|get-trace|get-console-excerpt|get-network-excerpt>");
}

async function runValidationCommand(subcommand: string | undefined, parsed: ParsedArgs): Promise<unknown> {
  if (subcommand === "run-repro") {
    return apiRequest("POST", "/validation/repro", {
      repro_id: requireFlag(parsed, "repro-id"),
      base_url: optionalFlag(parsed, "base-url")
    }, parsed);
  }

  throw new Error("Usage: clawflow validation <run-repro>");
}

async function apiRequest(method: "GET" | "POST", route: string, body: unknown, parsed: ParsedArgs): Promise<unknown> {
  const noAutoStart = booleanFlag(parsed, "no-auto-start");
  if (!noAutoStart) {
    await ensureDaemonRunning(parsed);
  }

  const response = await fetch(apiUrl(route), {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(stripUndefined(body))
  });

  const text = await response.text();
  const parsedJson = text ? safeParseJson(text) : undefined;
  if (!response.ok) {
    throw new Error(
      parsedJson && typeof parsedJson === "object" && parsedJson && "error" in parsedJson
        ? String((parsedJson as { error?: unknown }).error)
        : `${method} ${route} failed with HTTP ${response.status}`
    );
  }
  return parsedJson ?? {};
}

async function ensureDaemonRunning(parsed: ParsedArgs): Promise<void> {
  const existing = await fetchHealth(false);
  if (existing) {
    return;
  }

  startDaemonProcess(parsed);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    await sleep(250);
    const health = await fetchHealth(false);
    if (health) {
      return;
    }
  }

  throw new Error("Clawflow daemon did not become ready on http://127.0.0.1:4317.");
}

async function fetchHealth(throwOnFailure: boolean): Promise<{ status?: string } | undefined> {
  try {
    const response = await fetch(apiUrl("/health"));
    if (!response.ok) {
      if (throwOnFailure) {
        throw new Error(`Health check failed with HTTP ${response.status}.`);
      }
      return undefined;
    }
    return (await response.json()) as { status?: string };
  } catch (error) {
    if (throwOnFailure) {
      throw error;
    }
    return undefined;
  }
}

function startDaemonProcess(parsed: ParsedArgs): void {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  const env = {
    ...process.env,
    HOST: defaultHost,
    PORT: String(defaultPort)
  };

  if (currentFile.endsWith(".ts")) {
    const tsxPath = path.resolve(currentDir, "../../node_modules/tsx/dist/cli.mjs");
    const serverPath = path.resolve(currentDir, "../api/server.ts");
    if (!existsSync(tsxPath)) {
      throw new Error("Could not find local tsx runtime to auto-start the Clawflow daemon.");
    }
    const child = spawn(process.execPath, [tsxPath, serverPath], {
      cwd: process.cwd(),
      env,
      detached: true,
      stdio: "ignore"
    });
    child.unref();
    return;
  }

  const serverPath = path.resolve(currentDir, "../api/server.js");
  const child = spawn(process.execPath, [serverPath], {
    cwd: process.cwd(),
    env,
    detached: true,
    stdio: "ignore"
  });
  child.unref();
}

function expectationBody(parsed: ParsedArgs): Record<string, unknown> {
  const filePath = optionalFlag(parsed, "file");
  const fromFile = filePath ? readJsonObject(path.resolve(process.cwd(), filePath)) : {};
  const triggers = optionalJsonFlag<unknown[]>(parsed, "triggers-json");
  const expectedSignals = optionalJsonFlag<unknown[]>(parsed, "expected-signals-json");
  const failureSignals = optionalJsonFlag<unknown[]>(parsed, "failure-signals-json");

  const inline = stripUndefined({
    project_id: optionalFlag(parsed, "project-id"),
    session_id: optionalFlag(parsed, "session-id"),
    feature_name: optionalFlag(parsed, "feature-name"),
    intent_summary: optionalFlag(parsed, "intent-summary"),
    source: optionalFlag(parsed, "source"),
    scope: optionalJsonFlag<Record<string, unknown>>(parsed, "scope-json"),
    triggers,
    expected_signals: expectedSignals,
    failure_signals: failureSignals
  });

  const merged = {
    ...fromFile,
    ...inline
  };

  if (!merged.feature_name || !merged.intent_summary || !merged.triggers || !merged.expected_signals) {
    throw new Error(
      "expectation create requires --file <json> or inline --feature-name, --intent-summary, --triggers-json, and --expected-signals-json."
    );
  }

  return merged;
}

function patchText(parsed: ParsedArgs): string {
  const inline = optionalFlag(parsed, "patch");
  if (inline) {
    return inline;
  }

  const patchFile = optionalFlag(parsed, "patch-file");
  if (patchFile) {
    return readFileSync(path.resolve(process.cwd(), patchFile), "utf8");
  }

  throw new Error("fix apply-patch requires --patch or --patch-file.");
}

function excerptQuery(parsed: ParsedArgs): URLSearchParams {
  const query = new URLSearchParams();
  appendOptionalQuery(query, "issue_id", optionalFlag(parsed, "issue-id"));
  appendOptionalQuery(query, "session_id", optionalFlag(parsed, "session-id"));
  appendOptionalQuery(query, "limit", optionalNumberFlag(parsed, "limit")?.toString());
  if (query.size === 0) {
    throw new Error("Provide --issue-id or --session-id.");
  }
  return query;
}

function parseArgs(argv: string[]): ParsedArgs {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]!;
    if (!item.startsWith("--")) {
      positionals.push(item);
      continue;
    }

    const key = item.slice(2);
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      flags.set(key, next);
      index += 1;
    } else {
      flags.set(key, true);
    }
  }

  return { flags, positionals };
}

function flag(parsed: ParsedArgs, key: string): boolean {
  return parsed.flags.get(key) === true;
}

function booleanFlag(parsed: ParsedArgs, key: string): boolean {
  return flag(parsed, key);
}

function optionalFlag(parsed: ParsedArgs, key: string): string | undefined {
  const value = parsed.flags.get(key);
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function requireFlag(parsed: ParsedArgs, key: string): string {
  const value = optionalFlag(parsed, key);
  if (!value) {
    throw new Error(`Missing required flag --${key}.`);
  }
  return value;
}

function optionalNumberFlag(parsed: ParsedArgs, key: string): number | undefined {
  const value = optionalFlag(parsed, key);
  if (!value) {
    return undefined;
  }
  const parsedNumber = Number(value);
  if (!Number.isFinite(parsedNumber)) {
    throw new Error(`Flag --${key} must be a number.`);
  }
  return parsedNumber;
}

function optionalJsonFlag<T>(parsed: ParsedArgs, key: string): T | undefined {
  const value = optionalFlag(parsed, key);
  if (!value) {
    return undefined;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new Error(`Flag --${key} must be valid JSON.`);
  }
}

function readJsonObject(filePath: string): Record<string, unknown> {
  const parsed = safeParseJson(readFileSync(filePath, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expectation file must contain a JSON object: ${filePath}`);
  }
  return parsed as Record<string, unknown>;
}

function safeParseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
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

function appendOptionalQuery(query: URLSearchParams, key: string, value: string | undefined): void {
  if (value !== undefined) {
    query.set(key, value);
  }
}

function apiUrl(route: string): string {
  return `http://${defaultHost}:${defaultPort}${route}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function writeJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function printHelp(): void {
  console.log(`Clawflow CLI

Usage:
  clawflow daemon <status|start|ensure>
  clawflow session <check-app-url|start|complete|stop|get|list> [flags]
  clawflow expectation <create|attach-to-session|evaluate-session|get|list> [flags]
  clawflow marker <list|ingest> [flags]
  clawflow issue <list|bundle|generate-repro|add-note> [flags]
  clawflow fix <start|get|apply-patch|validate|rollback> [flags]
  clawflow artifact <list|get-content|get-trace|get-console-excerpt|get-network-excerpt> [flags]
  clawflow validation run-repro [flags]

Common examples:
  clawflow session check-app-url --base-url http://127.0.0.1:3100
  clawflow session start --base-url http://127.0.0.1:3100 --headed --record-video
  clawflow expectation create --session-id ses_xxx --file expectation.json
  clawflow session complete --session-id ses_xxx
  clawflow issue list --session-id ses_xxx
  clawflow issue bundle --issue-id iss_xxx
  clawflow issue generate-repro --issue-id iss_xxx
  clawflow fix start --issue-id iss_xxx
  clawflow fix validate --attempt-id fix_xxx --base-url http://127.0.0.1:3100

Notes:
  - Commands auto-start the local Clawflow daemon on http://127.0.0.1:4317 when needed.
  - expectation create prefers --file expectation.json for structured trigger/signal payloads.
  - Output is always JSON for agent-friendly parsing.`);
}
