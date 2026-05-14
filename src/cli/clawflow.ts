#!/usr/bin/env node

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BASIC_DAEMON_CAPABILITIES,
  DAEMON_CAPABILITIES,
  ISSUE_REPRO_DAEMON_CAPABILITIES,
  type DaemonCapability,
  VERIFY_AGENT_BROWSER_DAEMON_CAPABILITIES,
  VERIFY_DAEMON_CAPABILITIES,
  VERIFY_WITH_REPRO_DAEMON_CAPABILITIES
} from "../daemon/capabilities.js";

type ParsedArgs = {
  flags: Map<string, string | boolean>;
  positionals: string[];
};

type HealthResponse = {
  status?: string;
  pid?: number;
  capabilities?: string[];
};

type DaemonStatusPayload = {
  running: boolean;
  host: string;
  port: number;
  pid?: number;
  capabilities: string[];
  compatible: boolean;
  missing_capabilities?: string[];
};

type ListenerProcessInfo = {
  pid: number;
  commandLine?: string;
};

type AppIdentity = {
  url: string;
  final_url?: string;
  status?: number;
  title?: string;
  cwd: string;
  cwd_name: string;
  expected_title?: string;
  title_matched?: boolean;
  warning?: string;
};

const defaultHost = "127.0.0.1";
const defaultPort = parsePort(process.env.CLAWFLOW_PORT ?? process.env.PORT, 4317);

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

  if (command === "verify") {
    return runVerifyCommand(parsed);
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

async function runVerifyCommand(parsed: ParsedArgs): Promise<unknown> {
  await ensureDaemonRunning(
    parsed,
    booleanFlag(parsed, "agent-browser")
      ? VERIFY_AGENT_BROWSER_DAEMON_CAPABILITIES
      : booleanFlag(parsed, "generate-repro")
      ? VERIFY_WITH_REPRO_DAEMON_CAPABILITIES
      : VERIFY_DAEMON_CAPABILITIES
  );

  const baseUrl = requireFlag(parsed, "base-url");
  const expectationFile = optionalFlag(parsed, "expectation-file");
  const markerExpectationFile = optionalFlag(parsed, "expect-markers");
  if (expectationFile && markerExpectationFile) {
    throw new Error("Use either --expectation-file or --expect-markers, not both.");
  }
  const flowFile = optionalFlag(parsed, "flow-file");
  if (booleanFlag(parsed, "agent-browser") && flowFile) {
    throw new Error("Use either --agent-browser or --flow-file, not both.");
  }

  const appCheck = await apiRequest("POST", "/app/check_url", {
    base_url: baseUrl,
    timeout_ms: optionalNumberFlag(parsed, "timeout-ms")
  }, parsed) as { result?: { reachable?: boolean } };
  if (!appCheck.result?.reachable) {
    return {
      verdict: "failed",
      stage: "preflight",
      app_check: appCheck.result ?? appCheck
    };
  }
  const appIdentity = await fetchAppIdentity(baseUrl, optionalFlag(parsed, "expect-title"));
  if (appIdentity.expected_title && !appIdentity.title_matched) {
    return {
      verdict: "failed",
      stage: "app_identity",
      app_check: appCheck.result ?? appCheck,
      app_identity: appIdentity,
      next_action: `The served page title did not include "${appIdentity.expected_title}". Check --base-url or update --expect-title.`
    };
  }

  const sessionResponse = await apiRequest("POST", "/sessions", {
    base_url: baseUrl,
    project_name: optionalFlag(parsed, "project-name"),
    repo_url: optionalFlag(parsed, "repo-url"),
    headless: !booleanFlag(parsed, "headed"),
    record_video: booleanFlag(parsed, "record-video")
  }, parsed) as { session: { id: string; project_id?: string; browser_cdp_url?: string; browser_cdp_port?: number } };
  const session = sessionResponse.session;
  const cdpCheck = await checkCdpTarget(session, baseUrl);
  if (cdpCheck.status !== "matched") {
    return {
      verdict: "inconclusive",
      stage: "browser_handoff",
      session,
      cdp_check: cdpCheck
    };
  }

  let expectation: unknown;
  if (expectationFile) {
    const expectationInput = readJsonObject(path.resolve(process.cwd(), expectationFile));
    expectation = (await apiRequest("POST", "/expectations", {
      ...expectationInput,
      project_id: expectationInput.project_id ?? session.project_id,
      session_id: session.id
    }, parsed) as { expectation?: unknown }).expectation;
  }
  if (markerExpectationFile) {
    const markerExpectationInput = readJsonObject(path.resolve(process.cwd(), markerExpectationFile));
    expectation = (await apiRequest("POST", "/expectations", {
      ...markerExpectationBody(markerExpectationInput),
      project_id: session.project_id,
      session_id: session.id
    }, parsed) as { expectation?: unknown }).expectation;
  }

  if (booleanFlag(parsed, "agent-browser")) {
    return {
      verdict: "inconclusive",
      stage: "agent_browser_handoff",
      session,
      cdp_check: cdpCheck,
      app_identity: appIdentity,
      expectation,
      agent_browser: agentBrowserHandoff(session),
      next_action: "Drive this session with agent-browser, then run `clawflow session complete --session-id <id>` and inspect issues."
    };
  }

  if (flowFile) {
    const actions = readFlowActions(path.resolve(process.cwd(), flowFile));
    await apiRequest("POST", `/sessions/${encodeURIComponent(session.id)}/actions/run`, { actions }, parsed);
  } else if (booleanFlag(parsed, "headed")) {
    const readline = createInterface({ input, output });
    await readline.question("Use the Clawflow managed browser, then press Enter to complete verification.");
    readline.close();
  } else {
    await sleep(optionalNumberFlag(parsed, "wait-ms") ?? 1000);
  }

  const completed = await apiRequest("POST", `/sessions/${encodeURIComponent(session.id)}/complete`, {}, parsed) as {
    session?: unknown;
    issues?: Array<{ id: string; type: string; title: string; severity: string }>;
    evaluations?: Array<{ status: string; missing_signals?: unknown[]; failure_signals?: unknown[] }>;
  };

  const issues = completed.issues ?? [];
  const evaluations = completed.evaluations ?? [];
  const bundles = [];
  const repros = [];
  for (const issue of issues) {
    const bundle = await apiRequest("GET", `/issues/${encodeURIComponent(issue.id)}/bundle`, undefined, parsed);
    bundles.push(bundle);
    if (booleanFlag(parsed, "generate-repro")) {
      try {
        repros.push(await apiRequest("POST", `/issues/${encodeURIComponent(issue.id)}/repro`, {
          max_steps: optionalNumberFlag(parsed, "max-steps")
        }, parsed));
      } catch (error) {
        repros.push({
          issue_id: issue.id,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }

  return {
    verdict: verifyVerdict({ issues, evaluations, expectationCreated: Boolean(expectation), bundles }),
    session: completed.session,
    cdp_check: cdpCheck,
    app_identity: appIdentity,
    expectation,
    evaluations,
    issues,
    summaries: bundles.map((bundle) => (bundle as { summary?: unknown }).summary).filter(Boolean),
    repros
  };
}

async function checkCdpTarget(
  session: { browser_cdp_url?: string },
  baseUrl: string
): Promise<{
  status: "matched" | "missing_cdp" | "no_page_target" | "ambiguous_page_targets" | "url_mismatch";
  expected_url: string;
  observed_urls: string[];
  next_action?: string;
}> {
  if (!session.browser_cdp_url) {
    return {
      status: "missing_cdp",
      expected_url: baseUrl,
      observed_urls: [],
      next_action: "Restart the Clawflow daemon and start a new session so the managed browser exposes a CDP endpoint."
    };
  }

  try {
    const response = await fetch(`${session.browser_cdp_url}/json/list`);
    const targets = (await response.json()) as Array<{ type?: string; url?: string }>;
    const observedUrls = targets
      .filter((target) => target.type === "page")
      .map((target) => target.url)
      .filter((url): url is string => typeof url === "string");
    if (observedUrls.length === 0) {
      return {
        status: "no_page_target",
        expected_url: baseUrl,
        observed_urls: [],
        next_action: "Start a fresh Clawflow session before driving the browser."
      };
    }
    const matchingUrls = observedUrls.filter((url) => urlsReferToSamePage(url, baseUrl));
    if (matchingUrls.length === 1 && observedUrls.length === 1) {
      return { status: "matched", expected_url: baseUrl, observed_urls: observedUrls };
    }
    if (matchingUrls.length > 0) {
      return {
        status: "ambiguous_page_targets",
        expected_url: baseUrl,
        observed_urls: observedUrls,
        next_action: "Clawflow found the app page plus other page targets. Start a fresh session before handing CDP to agent-browser."
      };
    }
    return {
      status: "url_mismatch",
      expected_url: baseUrl,
      observed_urls: observedUrls,
      next_action: "Do not drive this browser for validation; start a fresh Clawflow session and verify the CDP target URL first."
    };
  } catch (error) {
    return {
      status: "no_page_target",
      expected_url: baseUrl,
      observed_urls: [],
      next_action: `Could not inspect CDP targets: ${error instanceof Error ? error.message : String(error)}`
    };
  }
}

async function fetchAppIdentity(baseUrl: string, expectedTitle: string | undefined): Promise<AppIdentity> {
  const identity: AppIdentity = {
    url: baseUrl,
    cwd: process.cwd(),
    cwd_name: path.basename(process.cwd()),
    expected_title: expectedTitle
  };

  try {
    const response = await fetch(baseUrl, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(5000)
    });
    const contentType = response.headers.get("content-type") ?? "";
    const text = contentType.includes("text/html") ? await response.text() : "";
    const title = htmlTitle(text);
    const titleMatched = expectedTitle ? Boolean(title?.toLowerCase().includes(expectedTitle.toLowerCase())) : undefined;
    return stripUndefined({
      ...identity,
      final_url: response.url,
      status: response.status,
      title,
      title_matched: titleMatched,
      warning: identityWarning(identity.cwd_name, title, response.url)
    });
  } catch (error) {
    return stripUndefined({
      ...identity,
      warning: `Could not inspect app identity: ${error instanceof Error ? error.message : String(error)}`
    });
  }
}

function htmlTitle(html: string): string | undefined {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? decodeHtmlText(match[1]!).trim().replace(/\s+/g, " ") || undefined : undefined;
}

function decodeHtmlText(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function identityWarning(cwdName: string, title: string | undefined, finalUrl: string): string | undefined {
  if (!title) {
    return "The served app did not expose an HTML title; consider using --expect-title for stronger app identity checks.";
  }
  const normalizedTitle = title.toLowerCase();
  const meaningfulCwdTokens = cwdName
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4 && token !== "clawflow");
  if (meaningfulCwdTokens.length > 0 && !meaningfulCwdTokens.some((token) => normalizedTitle.includes(token))) {
    return `Page title "${title}" does not include a recognizable token from cwd "${cwdName}". Verify that ${finalUrl} is the intended app.`;
  }
  return undefined;
}

function agentBrowserHandoff(session: { browser_cdp_port?: number; browser_cdp_url?: string }): {
  cdp_port?: number;
  cdp_url?: string;
  commands: string[];
} {
  const cdpPort = session.browser_cdp_port ?? cdpPortFromUrl(session.browser_cdp_url);
  const cdpArg = cdpPort ? String(cdpPort) : "<browser_cdp_port>";
  return {
    cdp_port: cdpPort,
    cdp_url: session.browser_cdp_url,
    commands: [
      `agent-browser --cdp ${cdpArg} snapshot -i`,
      `agent-browser --cdp ${cdpArg} find testid "<target-testid>" click`,
      `agent-browser --cdp ${cdpArg} wait --load networkidle`,
      `agent-browser --cdp ${cdpArg} snapshot -i`
    ]
  };
}

async function runDaemonCommand(subcommand: string | undefined, parsed: ParsedArgs): Promise<unknown> {
  if (subcommand === "status") {
    const health = await fetchHealth(false);
    return {
      daemon: daemonStatusPayload(health)
    };
  }

  if (subcommand === "start" || subcommand === "ensure") {
    await ensureDaemonRunning(parsed, DAEMON_CAPABILITIES);
    const health = await fetchHealth(true);
    return {
      daemon: daemonStatusPayload(health)
    };
  }

  if (subcommand === "restart") {
    await restartDaemon(parsed, DAEMON_CAPABILITIES, "manual_restart");
    const health = await fetchHealth(false);
    return {
      daemon: daemonStatusPayload(health)
    };
  }

  throw new Error("Usage: clawflow daemon <status|start|ensure|restart>");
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
    await ensureDaemonRunning(parsed, ISSUE_REPRO_DAEMON_CAPABILITIES);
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
    const ownerType = optionalFlag(parsed, "owner-type");
    const ownerId = optionalFlag(parsed, "owner-id");
    if (!ownerType || !ownerId) {
      throw new Error("Usage: clawflow artifact list --owner-type <session|issue|repro|fix_attempt> --owner-id <id>");
    }
    const query = new URLSearchParams({
      owner_type: ownerType,
      owner_id: ownerId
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

async function apiRequest(
  method: "GET" | "POST",
  route: string,
  body: unknown,
  parsed: ParsedArgs,
  options?: { requiredCapabilities?: readonly DaemonCapability[] }
): Promise<unknown> {
  const noAutoStart = booleanFlag(parsed, "no-auto-start");
  if (!noAutoStart) {
    await ensureDaemonRunning(parsed, options?.requiredCapabilities ?? BASIC_DAEMON_CAPABILITIES);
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

async function ensureDaemonRunning(parsed: ParsedArgs, requiredCapabilities: readonly DaemonCapability[]): Promise<void> {
  const existing = await fetchHealth(false);
  if (existing) {
    const missing = missingCapabilities(existing.capabilities, requiredCapabilities);
    if (missing.length === 0) {
      return;
    }

    if (booleanFlag(parsed, "no-auto-start")) {
      throw new Error(formatStaleDaemonError(missing, await getListeningProcessInfo(defaultPort), true));
    }

    await restartDaemon(parsed, requiredCapabilities, "missing_capabilities", existing);
    return;
  }

  if (booleanFlag(parsed, "no-auto-start")) {
    throw new Error(`Clawflow daemon is not running on ${apiUrl("")}.`);
  }

  startDaemonProcess(parsed);
  await waitForDaemonCapabilities(requiredCapabilities);
}

async function fetchHealth(throwOnFailure: boolean): Promise<HealthResponse | undefined> {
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

async function restartDaemon(
  parsed: ParsedArgs,
  requiredCapabilities: readonly DaemonCapability[],
  reason: "manual_restart" | "missing_capabilities",
  health?: HealthResponse
): Promise<void> {
  const observedHealth = health ?? await fetchHealth(false);
  const listener = await getListeningProcessInfo(defaultPort);
  const verified = verifyDaemonOwnership(observedHealth, listener);

  if (listener && !verified) {
    if (reason === "manual_restart") {
      throw new Error(
        `I could not verify that the process on ${defaultHost}:${defaultPort} is owned by Clawflow, so I did not stop it.\n` +
        `Close that process or set CLAWFLOW_PORT to a free port, then run \`clawflow daemon restart\` again.`
      );
    }
    throw new Error(formatStaleDaemonError(missingCapabilities(observedHealth?.capabilities, requiredCapabilities), listener, false));
  }

  if (verified) {
    stopDaemonProcess(verified.pid);
    await waitForDaemonToStop(verified.pid);
  }

  startDaemonProcess(parsed);
  await waitForDaemonCapabilities(requiredCapabilities);
}

async function waitForDaemonCapabilities(requiredCapabilities: readonly DaemonCapability[]): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    await sleep(250);
    const health = await fetchHealth(false);
    if (!health) {
      continue;
    }
    const missing = missingCapabilities(health.capabilities, requiredCapabilities);
    if (missing.length === 0) {
      return;
    }
  }

  const health = await fetchHealth(false);
  if (!health) {
    throw new Error(`Clawflow daemon did not become ready on ${apiUrl("")}.`);
  }

  throw new Error(
    `Clawflow daemon became reachable on ${apiUrl("")} but is still missing required capabilities: ` +
    `${missingCapabilities(health.capabilities, requiredCapabilities).join(", ")}.`
  );
}

async function waitForDaemonToStop(pid: number): Promise<void> {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    await sleep(200);
    const listener = await getListeningProcessInfo(defaultPort);
    if (!listener || listener.pid !== pid) {
      return;
    }
  }

  throw new Error(`Timed out waiting for the existing Clawflow daemon process (${pid}) to stop.`);
}

function daemonStatusPayload(health: HealthResponse | undefined): DaemonStatusPayload {
  const capabilities = normalizeCapabilities(health?.capabilities);
  const missing = missingCapabilities(capabilities, DAEMON_CAPABILITIES);
  return stripUndefined({
    running: Boolean(health),
    host: defaultHost,
    port: defaultPort,
    pid: health?.pid,
    capabilities,
    compatible: Boolean(health) && missing.length === 0,
    missing_capabilities: missing.length > 0 ? missing : undefined
  });
}

function normalizeCapabilities(capabilities: string[] | undefined): string[] {
  if (!Array.isArray(capabilities)) {
    return [];
  }
  return capabilities.filter((capability): capability is string => typeof capability === "string" && capability.trim() !== "");
}

function missingCapabilities(
  actualCapabilities: string[] | undefined,
  requiredCapabilities: readonly DaemonCapability[]
): string[] {
  const actual = new Set(normalizeCapabilities(actualCapabilities));
  return requiredCapabilities.filter((capability) => !actual.has(capability));
}

function formatStaleDaemonError(
  missing: string[],
  listener: ListenerProcessInfo | undefined,
  allowManualRestartHint: boolean
): string {
  const location = `${defaultHost}:${defaultPort}`;
  const lines = [
    `The running Clawflow daemon does not support required capabilities: ${missing.join(", ")}.`
  ];

  if (listener) {
    lines.push(`I could not verify that the process on ${location} is owned by Clawflow, so I did not stop it.`);
  } else {
    lines.push(`I could not identify the process listening on ${location}, so I did not stop it.`);
  }

  lines.push(
    allowManualRestartHint
      ? "Start or restart the daemon manually after freeing the port, or set CLAWFLOW_PORT to a free port."
      : "Run `clawflow daemon restart` after closing any unrelated process on that port, or set CLAWFLOW_PORT to a free port."
  );

  return lines.join("\n");
}

function verifyDaemonOwnership(
  health: HealthResponse | undefined,
  listener: ListenerProcessInfo | undefined
): ListenerProcessInfo | undefined {
  if (typeof health?.pid === "number" && Number.isInteger(health.pid) && health.pid > 0) {
    return { pid: health.pid, commandLine: listener?.commandLine };
  }

  if (!listener?.commandLine) {
    return undefined;
  }

  return isClawflowCommandLine(listener.commandLine) ? listener : undefined;
}

function isClawflowCommandLine(commandLine: string): boolean {
  const normalized = commandLine.replace(/\\/g, "/").toLowerCase();
  return normalized.includes("@muathzaher/clawflow")
    || normalized.includes("/src/api/server.ts")
    || normalized.includes("/dist/api/server.js")
    || normalized.includes("/src/api/server.js");
}

function stopDaemonProcess(pid: number): void {
  if (os.platform() === "win32") {
    const result = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true
    });
    if (result.status !== 0) {
      throw new Error(`Could not stop the existing Clawflow daemon process (${pid}).`);
    }
    return;
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    throw new Error(
      `Could not stop the existing Clawflow daemon process (${pid}): ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function getListeningProcessInfo(port: number): Promise<ListenerProcessInfo | undefined> {
  if (os.platform() === "win32") {
    return getWindowsListeningProcessInfo(port);
  }
  return getUnixListeningProcessInfo(port);
}

function getWindowsListeningProcessInfo(port: number): ListenerProcessInfo | undefined {
  const netstat = spawnSync("netstat", ["-ano", "-p", "tcp"], {
    encoding: "utf8",
    windowsHide: true
  });
  if (netstat.status !== 0 || !netstat.stdout) {
    return undefined;
  }

  const pid = netstat.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.includes("LISTENING"))
    .map((line) => line.split(/\s+/))
    .find((parts) => parts[1]?.endsWith(`:${port}`))
    ?.at(-1);

  if (!pid || !/^\d+$/.test(pid)) {
    return undefined;
  }

  const processInfo = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`
    ],
    { encoding: "utf8", windowsHide: true }
  );

  return {
    pid: Number(pid),
    commandLine: processInfo.status === 0 ? processInfo.stdout.trim() || undefined : undefined
  };
}

function getUnixListeningProcessInfo(port: number): ListenerProcessInfo | undefined {
  const lsof = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
    encoding: "utf8"
  });
  const pidText = lsof.status === 0 ? lsof.stdout.trim().split(/\r?\n/)[0] : undefined;
  const pid = pidText && /^\d+$/.test(pidText) ? Number(pidText) : undefined;
  if (!pid) {
    return getUnixListeningProcessInfoFromSs(port);
  }

  return {
    pid,
    commandLine: readUnixCommandLine(pid)
  };
}

function getUnixListeningProcessInfoFromSs(port: number): ListenerProcessInfo | undefined {
  const ss = spawnSync("ss", ["-ltnp"], { encoding: "utf8" });
  if (ss.status !== 0 || !ss.stdout) {
    return undefined;
  }

  const line = ss.stdout
    .split(/\r?\n/)
    .find((entry) => entry.includes(`:${port}`) && entry.includes("LISTEN"));
  const pidMatch = line?.match(/pid=(\d+)/);
  if (!pidMatch) {
    return undefined;
  }

  const pid = Number(pidMatch[1]);
  return { pid, commandLine: readUnixCommandLine(pid) };
}

function readUnixCommandLine(pid: number): string | undefined {
  const ps = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  return ps.status === 0 ? ps.stdout.trim() || undefined : undefined;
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

function markerExpectationBody(input: Record<string, unknown>): Record<string, unknown> {
  const feature = stringField(input, "feature");
  const expectedMarkers = stringArrayField(input, "expect");
  const failureMarkers = optionalStringArrayField(input, "fail_on");
  const intent = optionalStringField(input, "intent") ?? `The ${feature} flow emits its expected runtime markers.`;

  if (expectedMarkers.length === 0) {
    throw new Error("Marker expectation field expect must contain at least one marker name.");
  }

  return {
    feature_name: feature,
    intent_summary: intent,
    triggers: [{ kind: "marker_seen", feature, name: expectedMarkers[0] }],
    expected_signals: [{ kind: "marker_sequence", feature, names: expectedMarkers }],
    failure_signals: failureMarkers.map((name) => ({ kind: "marker_seen", feature, name }))
  };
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

function readFlowActions(filePath: string): unknown[] {
  const parsed = safeParseJson(readFileSync(filePath, "utf8"));
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (parsed && typeof parsed === "object" && Array.isArray((parsed as { actions?: unknown }).actions)) {
    return (parsed as { actions: unknown[] }).actions;
  }
  throw new Error(`Flow file must contain an actions array or be an array: ${filePath}`);
}

function stringField(input: Record<string, unknown>, key: string): string {
  const value = optionalStringField(input, key);
  if (!value) {
    throw new Error(`Marker expectation requires non-empty string field ${key}.`);
  }
  return value;
}

function optionalStringField(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function stringArrayField(input: Record<string, unknown>, key: string): string[] {
  const value = input[key];
  if (!Array.isArray(value)) {
    throw new Error(`Marker expectation requires array field ${key}.`);
  }
  const strings = value.map((item, index) => {
    if (typeof item !== "string" || item.trim() === "") {
      throw new Error(`Marker expectation field ${key}[${index}] must be a non-empty string.`);
    }
    return item.trim();
  });
  return strings;
}

function optionalStringArrayField(input: Record<string, unknown>, key: string): string[] {
  return input[key] === undefined ? [] : stringArrayField(input, key);
}

function urlsReferToSamePage(actual: string, expected: string): boolean {
  try {
    const actualUrl = new URL(actual);
    const expectedUrl = new URL(expected);
    const normalizePath = (value: string) => value.replace(/\/+$/, "") || "/";
    return (
      actualUrl.origin === expectedUrl.origin &&
      normalizePath(actualUrl.pathname) === normalizePath(expectedUrl.pathname)
    );
  } catch {
    return actual === expected;
  }
}

function verifyVerdict(input: {
  issues: Array<{ id: string }>;
  evaluations: Array<{ status: string }>;
  expectationCreated: boolean;
  bundles: unknown[];
}): "passed" | "failed" | "inconclusive" {
  if (input.issues.length > 0 || input.evaluations.some((evaluation) => evaluation.status === "violated")) {
    return "failed";
  }
  if (input.evaluations.some((evaluation) => evaluation.status === "satisfied")) {
    return "passed";
  }
  if (input.expectationCreated) {
    return "inconclusive";
  }
  return input.bundles.length > 0 ? "failed" : "inconclusive";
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

function cdpPortFromUrl(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const parsed = new URL(value);
    const port = Number(parsed.port);
    return Number.isInteger(port) && port > 0 ? port : undefined;
  } catch {
    return undefined;
  }
}

function parsePort(value: string | undefined, fallback: number): number {
  const parsed = Number(value ?? fallback);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : fallback;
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
  clawflow daemon <status|start|ensure|restart>
  clawflow verify --base-url <url> [--expect-title title] [--expect-markers markers.json | --expectation-file expectation.json] [--agent-browser | --flow-file flow.json | --headed] [--generate-repro]
  clawflow session <check-app-url|start|complete|stop|get|list> [flags]
  clawflow expectation <create|attach-to-session|evaluate-session|get|list> [flags]
  clawflow marker <list|ingest> [flags]
  clawflow issue <list|bundle|generate-repro|add-note> [flags]
  clawflow fix <start|get|apply-patch|validate|rollback> [flags]
  clawflow artifact <list|get-content|get-trace|get-console-excerpt|get-network-excerpt> [flags]
  clawflow validation run-repro [flags]

Common examples:
  clawflow session check-app-url --base-url http://127.0.0.1:3100
  clawflow verify --base-url http://127.0.0.1:3100 --expect-markers markers.json --agent-browser
  clawflow verify --base-url http://127.0.0.1:3100 --expect-markers markers.json --flow-file flow.json --generate-repro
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
  - verify --agent-browser starts an observed browser and returns the CDP handoff for agent-browser.
  - verify prefers --expect-markers for simple marker-sequence contracts.
  - expectation create remains available for richer structured trigger/signal payloads.
  - Output is always JSON for agent-friendly parsing.`);
}
