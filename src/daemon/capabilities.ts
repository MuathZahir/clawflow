export const DAEMON_CAPABILITIES = [
  "control_api",
  "session_actions_run",
  "browser_cdp_target",
  "repro_minimization_trigger_guard",
  "agent_browser_single_target_handoff",
  "session_completion_inconclusive_summary"
] as const;

export type DaemonCapability = (typeof DAEMON_CAPABILITIES)[number];

export const BASIC_DAEMON_CAPABILITIES: readonly DaemonCapability[] = ["control_api"];

export const VERIFY_DAEMON_CAPABILITIES: readonly DaemonCapability[] = [
  "control_api",
  "session_actions_run",
  "browser_cdp_target"
];

export const VERIFY_WITH_REPRO_DAEMON_CAPABILITIES: readonly DaemonCapability[] = [
  ...VERIFY_DAEMON_CAPABILITIES,
  "repro_minimization_trigger_guard"
];

export const VERIFY_AGENT_BROWSER_DAEMON_CAPABILITIES: readonly DaemonCapability[] = [
  ...VERIFY_DAEMON_CAPABILITIES,
  "agent_browser_single_target_handoff",
  "session_completion_inconclusive_summary"
];

export const ISSUE_REPRO_DAEMON_CAPABILITIES: readonly DaemonCapability[] = [
  "control_api",
  "repro_minimization_trigger_guard"
];
