# Recovery

## When the user takes control

Stop related calls. Preserve partial results and relay the returned `action`, `spaceName` and `handoffSpaceId` when present. Without a Space ID, do not claim that a page was preserved. Never ask the user to paste credentials.

- **Site query** — After the user confirms login or verification is complete, check the current grants and repeat only the unfinished read if still needed. Each query starts on a fresh page. A task ID or Space ID cannot be used as a browser session ID.
- **Browser session** — Wait until the user returns control in Ego Lite. Call `browser.resume` on the original connection with its `sessionId` and let the client request confirmation. If still paused, wait for the user. After resuming, inspect the new view and check what the user already completed. Discard earlier refs and never replay a pending action automatically.

## Other outcomes

- No tools or `unknown_tool` — Refresh discovery. An empty list is expected with no grants. Explain the missing capability.
- `permission_denied` — Stop and ask the user to check client grants or site access. Do not retry automatically or switch tools to get around the restriction.
- `invalid_arguments` — Check required fields and ranges against the current schema. Correct clear input errors. Ask for missing context when needed.
- `stale_ref` — Refresh the view, locate the target again and obtain fresh confirmation before acting.
- `invalid_session` — The old session cannot be resumed. Check for any completed changes before starting over.
- `no_results` — Report the empty result or partial coverage. A timeout or browser failure does not establish that the result set is empty.
- `cancelled` — Stop. For `browser_unavailable`, `timeout` or `execution_failed`, preserve completed work and report the failure. Avoid automatic retry loops.
- `cleanup_failed` or nonempty `residual` — Warn that a task resource may remain open. Do not close unrelated pages or an active handoff.
