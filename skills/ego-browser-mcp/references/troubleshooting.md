# Recovery

## When the user takes control

Stop related calls. Preserve partial results and relay the returned `action`, `spaceName` and `handoffSpaceId` when present. Without a Space ID, do not claim that a page was preserved. Never ask the user to paste credentials.

- **Site query** — After the user confirms login or verification is complete, repeat only the unfinished read if still needed. Each query starts on a fresh page. A task ID or Space ID cannot be used as a browser session ID.
- **Browser session** — Wait until the user returns control in Ego Lite. Call `browser.resume` on the original connection with its `sessionId`. If still paused, wait for the user. After resuming, inspect the new view and check what the user already completed. Discard earlier refs and never replay a pending action automatically.

## Other outcomes

- `handoffError` — Control transfer failed. Report the original reason in `code` and the transfer error separately. Check `cleanupFailed` and `residual`. Do not claim the page was handed off, call `browser.resume`, or replay the gesture.
- No tools or `unknown_tool` — Refresh discovery. Check deferred tools, the server version and the active client connection. A server with this change lists browser tools even without site configuration.
- `permission_denied` — Stop and ask the user to check website access in Ego Lite. Do not retry automatically or switch tools to get around the restriction.
- `invalid_arguments` — Check required fields and ranges against the current schema. Correct clear input errors. Ask for missing context when needed.
- `stale_ref` — Refresh the view, locate the target again and recheck the intended effect before acting.
- `post_dispatch_unverified` or `gesture_interrupted` — The gesture may already have changed the page. Inspect the current page before continuing. Never replay it automatically.
- `inputRelease: "failed"` — Stop and warn the user that a key or mouse button may still be held. Ask them to check and release it before returning control, even if the primary reason was login or verification.
- `invalid_session` — The old session cannot be resumed. Check for any completed changes before starting over.
- `no_results` — Report the empty result or partial coverage. A timeout or browser failure does not establish that the result set is empty.
- `cancelled` — Stop. For `browser_unavailable`, `timeout` or `execution_failed`, preserve completed work and report the failure. Avoid automatic retry loops.
- `cleanup_failed` or nonempty `residual` — Warn that a task resource may remain open. Do not close unrelated pages or an active handoff.
