# Codex Setup For Clawflow

This machine is configured so future Codex sessions can use Clawflow through MCP.

## What Was Configured

Codex user config:

```text
C:\Users\user\.codex\config.toml
```

contains:

```toml
[mcp_servers.clawflow]
command = "powershell"
args = [ "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:\\Users\\user\\Projects\\_Active_\\clawflow\\scripts\\clawflow-mcp.ps1" ]
startup_timeout_sec = 20
```

The MCP launcher is:

```text
scripts/clawflow-mcp.ps1
```

It changes into the Clawflow repo and starts:

```text
src/mcp/server.ts
```

through the local `tsx` dependency.

The Clawflow agent skill is installed in two places:

```text
skills/clawflow-mvp/SKILL.md
C:\Users\user\.codex\skills\clawflow-mvp\SKILL.md
```

The user-level copy lets future Codex sessions discover the skill automatically.

## Required Restart

After editing `C:\Users\user\.codex\config.toml`, restart Codex. Already-running Codex sessions do not automatically gain newly configured MCP servers or newly installed skills.

## Expected Agent Behavior

When using Clawflow, the agent should not rely on a user saying "I tested it" unless it first started a Clawflow managed session.

The correct flow is:

1. Create or confirm feature markers.
2. Call `session.start` with `headless: false`.
3. Create a Clawflow expectation with the returned `session_id`.
4. Tell the user to test in the managed browser window.
5. Wait for the user to say they are done.
6. Call `session.stop`.
7. Call `issue.list`.
8. Call `issue.get_bundle`.
9. Generate a repro if needed.
10. Fix the app.
11. Call `fix.validate_attempt`.

If an expectation was created before the session, call `expectation.attach_to_session` with the actual session id before the user tests. Expectation arrays must contain structured objects, not bare marker-name strings.

If the Clawflow MCP tools are not available, the skill instructs the agent to stop and say Clawflow is not connected.

## Quick Manual Check

From the Clawflow repo:

```bash
npm run build
npm run smoke:mvp
```

To test against the standalone demo app:

```bash
npm run demo:invite
```

Then use Clawflow against:

```text
http://127.0.0.1:3000
```
