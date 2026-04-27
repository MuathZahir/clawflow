import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { core } from "../core/flowfix-core.js";
import type {
  Artifact,
  CheckAppUrlInput,
  CreateExpectationInput,
  FeatureExpectation,
  StartSessionInput
} from "../types.js";

const expectationScopeSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    route_contains: { type: "string" },
    url_contains: { type: "string" },
    test_id: { type: "string" }
  }
};

const clickTargetSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    test_id: { type: "string" },
    text: { type: "string" },
    selector: { type: "string" }
  }
};

const signalTimingSchema = {
  within_ms: { type: "number", minimum: 0 },
  required: { type: "boolean" }
};

const expectationTriggerSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "click" },
        target: clickTargetSchema
      },
      required: ["kind"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "navigation" },
        url_contains: { type: "string" }
      },
      required: ["kind"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "marker_seen" },
        name: { type: "string", description: "Marker name, for example invite.submit.started." },
        feature: { type: "string" }
      },
      required: ["kind", "name"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "manual_session_start" }
      },
      required: ["kind"]
    }
  ]
};

const expectedSignalSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "marker_seen" },
        name: { type: "string" },
        feature: { type: "string" },
        ...signalTimingSchema
      },
      required: ["kind", "name"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "marker_sequence" },
        names: { type: "array", items: { type: "string" }, minItems: 1 },
        feature: { type: "string" },
        ...signalTimingSchema
      },
      required: ["kind", "names"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "visible_text" },
        text: { type: "string" },
        ...signalTimingSchema
      },
      required: ["kind", "text"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "url_contains" },
        value: { type: "string" },
        ...signalTimingSchema
      },
      required: ["kind", "value"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "network_success" },
        url_includes: { type: "string" },
        method: { type: "string" },
        ...signalTimingSchema
      },
      required: ["kind"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "element_present" },
        selector: { type: "string" },
        test_id: { type: "string" },
        text: { type: "string" },
        ...signalTimingSchema
      },
      required: ["kind"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "no_frontend_error" },
        ...signalTimingSchema
      },
      required: ["kind"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "no_failed_api_request" },
        url_includes: { type: "string" },
        ...signalTimingSchema
      },
      required: ["kind"]
    }
  ]
};

const failureSignalSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "marker_seen" },
        name: { type: "string" },
        feature: { type: "string" }
      },
      required: ["kind", "name"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "failed_api_request" },
        url_includes: { type: "string" },
        status_at_least: { type: "number", minimum: 0 }
      },
      required: ["kind"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "frontend_error" }
      },
      required: ["kind"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", const: "unexpected_navigation" },
        url_contains: { type: "string" }
      },
      required: ["kind"]
    }
  ]
};

const tools: Tool[] = [
  {
    name: "session.check_app_url",
    description: "Check whether the target app URL is reachable before starting a managed session.",
    inputSchema: {
      type: "object",
      properties: {
        base_url: { type: "string", description: "App URL to probe." },
        timeout_ms: { type: "integer", minimum: 250, maximum: 15000, default: 3000 }
      },
      required: ["base_url"]
    }
  },
  {
    name: "session.start",
    description: "Start a managed Playwright validation session for an app URL.",
    inputSchema: {
      type: "object",
      properties: {
        base_url: { type: "string", description: "App URL to open in the managed browser." },
        project_name: { type: "string" },
        repo_url: { type: "string" },
        headless: { type: "boolean", default: true },
        record_video: { type: "boolean", default: false }
      },
      required: ["base_url"]
    }
  },
  {
    name: "session.list",
    description: "List known validation sessions from local metadata storage.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100, default: 25 }
      }
    }
  },
  {
    name: "session.get",
    description: "Get session metadata and current detected issues.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" }
      },
      required: ["session_id"]
    }
  },
  {
    name: "session.stop",
    description: "Stop a managed validation session, persist its trace artifact, and evaluate attached expectations. Use this after the human/tester finishes the flow.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" }
      },
      required: ["session_id"]
    }
  },
  {
    name: "session.complete",
    description: "Explicit post-test finalization step. Stops the managed session, evaluates expectations, and returns session, evaluations, and issues in one call. Prefer this after a human/tester says they are done.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" }
      },
      required: ["session_id"]
    }
  },
  {
    name: "issue.list",
    description: "List issues already materialized for a session. This does not replace session.complete/session.stop or expectation.evaluate_session after a manual test.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" }
      },
      required: ["session_id"]
    }
  },
  {
    name: "issue.get_bundle",
    description: "Get the issue, related event slice, artifacts, and repro if present.",
    inputSchema: {
      type: "object",
      properties: {
        issue_id: { type: "string" }
      },
      required: ["issue_id"]
    }
  },
  {
    name: "issue.add_note",
    description: "Add a human note to a session and create a subjective issue candidate.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        note: { type: "string" }
      },
      required: ["session_id", "note"]
    }
  },
  {
    name: "issue.generate_repro",
    description: "Generate a minimal Playwright repro for a detected issue.",
    inputSchema: {
      type: "object",
      properties: {
        issue_id: { type: "string" },
        max_steps: { type: "integer", minimum: 1, maximum: 50, default: 20 }
      },
      required: ["issue_id"]
    }
  },
  {
    name: "validation.run_repro",
    description: "Run a generated repro and return pass/fail evidence.",
    inputSchema: {
      type: "object",
      properties: {
        repro_id: { type: "string" },
        base_url: { type: "string", description: "Optional URL override for the repro." }
      },
      required: ["repro_id"]
    }
  },
  {
    name: "artifact.list",
    description: "List artifact metadata for a session, issue, repro, or fix attempt.",
    inputSchema: {
      type: "object",
      properties: {
        owner_type: { type: "string", enum: ["session", "issue", "repro", "fix_attempt"] },
        owner_id: { type: "string" }
      },
      required: ["owner_type", "owner_id"]
    }
  },
  {
    name: "artifact.get_content",
    description: "Read safe text artifact content, such as DOM, aria, console, network, or repro-script artifacts.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" }
      },
      required: ["artifact_id"]
    }
  },
  {
    name: "artifact.get_trace",
    description: "Get trace artifact metadata for a stopped session. Binary trace content is not returned.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" }
      },
      required: ["session_id"]
    }
  },
  {
    name: "artifact.get_console_excerpt",
    description: "Get console warning/error events scoped to an issue or session.",
    inputSchema: {
      type: "object",
      properties: {
        issue_id: { type: "string" },
        session_id: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 250, default: 50 }
      }
    }
  },
  {
    name: "artifact.get_network_excerpt",
    description: "Get network request/response/failure events scoped to an issue or session.",
    inputSchema: {
      type: "object",
      properties: {
        issue_id: { type: "string" },
        session_id: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 250, default: 50 }
      }
    }
  },
  {
    name: "expectation.create",
    description: "Register an agent-authored feature expectation with marker and browser-visible success signals. triggers, expected_signals, and failure_signals must contain structured objects, never bare marker-name strings. Prefer session_id after session.start; otherwise attach the expectation to the session before testing.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        project_id: { type: "string" },
        session_id: { type: "string" },
        feature_name: { type: "string" },
        intent_summary: { type: "string" },
        source: { type: "string", enum: ["agent_declared", "user_declared", "inferred"] },
        scope: expectationScopeSchema,
        triggers: {
          type: "array",
          items: expectationTriggerSchema,
          description: "Structured trigger objects, for example { \"kind\": \"click\", \"target\": { \"test_id\": \"invite-submit\" } }."
        },
        expected_signals: {
          type: "array",
          items: expectedSignalSchema,
          description: "Structured success signal objects, for example { \"kind\": \"marker_seen\", \"name\": \"invite.submit.success_visible\" }."
        },
        failure_signals: {
          type: "array",
          items: failureSignalSchema,
          description: "Structured failure signal objects, for example { \"kind\": \"failed_api_request\", \"url_includes\": \"/api/invites\" }."
        }
      },
      required: ["feature_name", "intent_summary", "triggers", "expected_signals"]
    }
  },
  {
    name: "expectation.list",
    description: "List feature expectations, optionally filtered by project or session.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        session_id: { type: "string" },
        status: { type: "string", enum: ["active", "satisfied", "violated", "dismissed"] }
      }
    }
  },
  {
    name: "expectation.get",
    description: "Get a feature expectation by id.",
    inputSchema: {
      type: "object",
      properties: {
        expectation_id: { type: "string" }
      },
      required: ["expectation_id"]
    }
  },
  {
    name: "expectation.attach_to_session",
    description: "Attach an existing feature expectation to a session.",
    inputSchema: {
      type: "object",
      properties: {
        expectation_id: { type: "string" },
        session_id: { type: "string" }
      },
      required: ["expectation_id", "session_id"]
    }
  },
  {
    name: "expectation.evaluate_session",
    description: "Evaluate active expectations attached to a session or its project. Use this only if session.complete/session.stop is unavailable after a manual test.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" }
      },
      required: ["session_id"]
    }
  },
  {
    name: "marker.list",
    description: "List captured runtime markers for a session.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" }
      },
      required: ["session_id"]
    }
  },
  {
    name: "marker.ingest",
    description: "Ingest a sanitized backend runtime marker into a session timeline.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        session_id: { type: "string" },
        source: { type: "string", enum: ["backend"] },
        trace_id: { type: "string" },
        feature: { type: "string" },
        name: { type: "string" },
        phase: { type: "string", enum: ["start", "checkpoint", "success", "failure"] },
        expectation_id: { type: "string" },
        data: { type: "object", additionalProperties: true }
      },
      required: ["session_id", "feature", "name", "phase"]
    }
  },
  {
    name: "fix.start",
    description: "Create a bounded fix attempt record for an issue.",
    inputSchema: {
      type: "object",
      properties: {
        issue_id: { type: "string" },
        summary: { type: "string" }
      },
      required: ["issue_id"]
    }
  },
  {
    name: "fix.get_attempt",
    description: "Get a fix attempt record.",
    inputSchema: {
      type: "object",
      properties: {
        attempt_id: { type: "string" }
      },
      required: ["attempt_id"]
    }
  },
  {
    name: "fix.apply_patch",
    description: "Record a proposed patch/diff artifact for a fix attempt. This does not mutate the workspace.",
    inputSchema: {
      type: "object",
      properties: {
        attempt_id: { type: "string" },
        patch: { type: "string" },
        summary: { type: "string" }
      },
      required: ["attempt_id", "patch"]
    }
  },
  {
    name: "fix.validate_attempt",
    description: "Rerun the issue repro against a provided app URL and store the validation result on a fix attempt.",
    inputSchema: {
      type: "object",
      properties: {
        attempt_id: { type: "string" },
        base_url: { type: "string", description: "Optional app URL to validate against. Defaults to the original session URL." }
      },
      required: ["attempt_id"]
    }
  },
  {
    name: "fix.rollback",
    description: "Mark a fix attempt as rolled back. This does not mutate the workspace.",
    inputSchema: {
      type: "object",
      properties: {
        attempt_id: { type: "string" }
      },
      required: ["attempt_id"]
    }
  }
];

const server = new Server(
  {
    name: "clawflow",
    version: "0.1.0"
  },
  {
    capabilities: {
      tools: {}
    }
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const args = objectArgs(request.params.arguments);

    switch (request.params.name) {
      case "session.check_app_url": {
        return jsonContent({ result: await core.checkAppUrl(parseCheckAppUrl(args)) });
      }
      case "session.start": {
        const session = await core.startSession(parseStartSession(args));
        return jsonContent({ session });
      }
      case "session.list": {
        return jsonContent({ sessions: core.listSessions().slice(0, numberArg(args, "limit", 25)) });
      }
      case "session.get": {
        const sessionId = stringArg(args, "session_id");
        return jsonContent({
          session: core.getSession(sessionId),
          issues: core.listIssues(sessionId)
        });
      }
      case "session.stop": {
        const sessionId = stringArg(args, "session_id");
        return jsonContent({
          session: await core.stopSession(sessionId),
          issues: core.listIssues(sessionId)
        });
      }
      case "session.complete": {
        const sessionId = stringArg(args, "session_id");
        return jsonContent({
          session: await core.stopSession(sessionId),
          evaluations: core.listExpectationEvaluations({ sessionId }),
          issues: core.listIssues(sessionId)
        });
      }
      case "issue.list": {
        return jsonContent({ issues: core.listIssues(stringArg(args, "session_id")) });
      }
      case "issue.get_bundle": {
        return jsonContent(core.getIssueBundle(stringArg(args, "issue_id")));
      }
      case "issue.add_note": {
        return jsonContent({
          issue: core.addUserNote(stringArg(args, "session_id"), stringArg(args, "note"))
        });
      }
      case "issue.generate_repro": {
        return jsonContent({
          repro: await core.generateRepro(stringArg(args, "issue_id"), numberArg(args, "max_steps", 20))
        });
      }
      case "validation.run_repro": {
        return jsonContent({
          validation: await core.runRepro(stringArg(args, "repro_id"), optionalStringArg(args, "base_url"))
        });
      }
      case "artifact.list": {
        return jsonContent({
          artifacts: core.listArtifacts(artifactOwnerType(stringArg(args, "owner_type")), stringArg(args, "owner_id"))
        });
      }
      case "artifact.get_content": {
        return jsonContent(await core.readArtifactContent(stringArg(args, "artifact_id")));
      }
      case "artifact.get_trace": {
        return jsonContent({ artifact: core.getTraceArtifact(stringArg(args, "session_id")) });
      }
      case "artifact.get_console_excerpt": {
        return jsonContent({
          events: core.getConsoleExcerpt({
            issueId: optionalStringArg(args, "issue_id"),
            sessionId: optionalStringArg(args, "session_id"),
            limit: numberArg(args, "limit", 50)
          })
        });
      }
      case "artifact.get_network_excerpt": {
        return jsonContent({
          events: core.getNetworkExcerpt({
            issueId: optionalStringArg(args, "issue_id"),
            sessionId: optionalStringArg(args, "session_id"),
            limit: numberArg(args, "limit", 50)
          })
        });
      }
      case "expectation.create": {
        return jsonContent({ expectation: core.createExpectation(parseCreateExpectation(args)) });
      }
      case "expectation.list": {
        return jsonContent({
          expectations: core.listExpectations({
            projectId: optionalStringArg(args, "project_id"),
            sessionId: optionalStringArg(args, "session_id"),
            status: optionalExpectationStatus(args)
          })
        });
      }
      case "expectation.get": {
        return jsonContent({ expectation: core.getExpectation(stringArg(args, "expectation_id")) });
      }
      case "expectation.attach_to_session": {
        return jsonContent({
          expectation: core.attachExpectationToSession(
            stringArg(args, "expectation_id"),
            stringArg(args, "session_id")
          )
        });
      }
      case "expectation.evaluate_session": {
        const sessionId = stringArg(args, "session_id");
        return jsonContent({
          evaluations: core.evaluateSessionExpectations(sessionId),
          issues: core.listIssues(sessionId)
        });
      }
      case "marker.list": {
        return jsonContent({ markers: core.listMarkers(stringArg(args, "session_id")) });
      }
      case "marker.ingest": {
        return jsonContent({
          marker: core.ingestRuntimeMarker(stringArg(args, "session_id"), {
            source: optionalStringArg(args, "source"),
            trace_id: optionalStringArg(args, "trace_id"),
            feature: args.feature,
            name: args.name,
            phase: args.phase,
            expectation_id: optionalStringArg(args, "expectation_id"),
            data: optionalObjectArg(args, "data")
          })
        });
      }
      case "fix.start": {
        return jsonContent({
          attempt: core.startFixAttempt(stringArg(args, "issue_id"), optionalStringArg(args, "summary"))
        });
      }
      case "fix.get_attempt": {
        return jsonContent({ attempt: core.getFixAttempt(stringArg(args, "attempt_id")) });
      }
      case "fix.apply_patch": {
        return jsonContent({
          attempt: await core.recordFixPatch(
            stringArg(args, "attempt_id"),
            stringArg(args, "patch"),
            optionalStringArg(args, "summary")
          )
        });
      }
      case "fix.validate_attempt": {
        return jsonContent({
          attempt: await core.validateFixAttempt(
            stringArg(args, "attempt_id"),
            optionalStringArg(args, "base_url")
          )
        });
      }
      case "fix.rollback": {
        return jsonContent({ attempt: core.rollbackFixAttempt(stringArg(args, "attempt_id")) });
      }
      default:
        throw new Error(`Unknown tool ${request.params.name}`);
    }
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: error instanceof Error ? error.message : String(error)
        }
      ]
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);

function parseStartSession(args: Record<string, unknown>): StartSessionInput {
  return {
    base_url: stringArg(args, "base_url"),
    project_name: optionalStringArg(args, "project_name"),
    repo_url: optionalStringArg(args, "repo_url"),
    headless: optionalBooleanArg(args, "headless", true),
    record_video: optionalBooleanArg(args, "record_video", false),
    started_by: "agent"
  };
}

function parseCheckAppUrl(args: Record<string, unknown>): CheckAppUrlInput {
  return {
    base_url: stringArg(args, "base_url"),
    timeout_ms: optionalNumberArg(args, "timeout_ms")
  };
}

function parseCreateExpectation(args: Record<string, unknown>): CreateExpectationInput {
  return {
    project_id: optionalStringArg(args, "project_id"),
    session_id: optionalStringArg(args, "session_id"),
    feature_name: stringArg(args, "feature_name"),
    intent_summary: stringArg(args, "intent_summary"),
    source: optionalExpectationSource(args),
    scope: optionalObjectArg(args, "scope"),
    triggers: arrayArg(args, "triggers") as CreateExpectationInput["triggers"],
    expected_signals: arrayArg(args, "expected_signals") as CreateExpectationInput["expected_signals"],
    failure_signals: optionalArrayArg(args, "failure_signals") as CreateExpectationInput["failure_signals"]
  };
}

function objectArgs(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Missing required string argument: ${key}`);
  }
  return value;
}

function optionalStringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function numberArg(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = args[key];
  return typeof value === "number" ? value : fallback;
}

function optionalNumberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" ? value : undefined;
}

function optionalBooleanArg(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = args[key];
  return typeof value === "boolean" ? value : fallback;
}

function arrayArg(args: Record<string, unknown>, key: string): unknown[] {
  const value = args[key];
  if (!Array.isArray(value)) {
    throw new Error(`Missing required array argument: ${key}`);
  }
  return value;
}

function optionalArrayArg(args: Record<string, unknown>, key: string): unknown[] | undefined {
  const value = args[key];
  return Array.isArray(value) ? value : undefined;
}

function optionalObjectArg(args: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = args[key];
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function optionalExpectationStatus(args: Record<string, unknown>): FeatureExpectation["status"] | undefined {
  const value = optionalStringArg(args, "status");
  if (!value) {
    return undefined;
  }
  if (value === "active" || value === "satisfied" || value === "violated" || value === "dismissed") {
    return value;
  }
  throw new Error(`Invalid expectation status: ${value}`);
}

function optionalExpectationSource(args: Record<string, unknown>): FeatureExpectation["source"] | undefined {
  const value = optionalStringArg(args, "source");
  if (!value) {
    return undefined;
  }
  if (value === "agent_declared" || value === "user_declared" || value === "inferred") {
    return value;
  }
  throw new Error(`Invalid expectation source: ${value}`);
}

function artifactOwnerType(value: string): Artifact["owner_type"] {
  if (value === "session" || value === "issue" || value === "repro" || value === "fix_attempt") {
    return value;
  }
  throw new Error(`Invalid artifact owner_type: ${value}`);
}

function jsonContent(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2)
      }
    ]
  };
}
