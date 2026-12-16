# Recovery

- No tools or `unknown_tool` — Check the current client tool list. An empty list is expected with no grants. Tell the user which capability is missing. The host controls grants and restarts the connection after changes.
- `invalid_arguments` — Recheck required fields and permitted ranges. Correct an unambiguous input error. Ask for missing context when necessary. There is no inherited current page.
- `handoff`, `login`, `verification` or `permission_denied` — Stop. Relay `action` and, if supplied, `handoffSpaceId`. Without an ID, do not claim that a browser page was preserved. Never ask for passwords, cookies or verification codes. Resume only after the user confirms the issue is resolved.
- `no_results` — Report the empty result or partial coverage. A timeout or browser failure does not establish that the result set is empty.
- `cancelled` — Stop. For `browser_unavailable`, `timeout` or `execution_failed`, preserve completed work and report the failure. Avoid automatic retry loops.
- `cleanup_failed` or nonempty `residual` — Warn that a task resource may remain open. Do not close unrelated pages or an active handoff.
