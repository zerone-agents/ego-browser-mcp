# Read-only query workflow

## Search and compare

For a request such as “compare the first two tutorials,” start with the visible search tool. Filter rows without the identifier required by the detail tool and deduplicate by stable ID or canonical URL. Preserve ranking unless the user asked for a different order.

Read details only for fields missing from the listing. If one detail lookup returns `no_results`, keep earlier results. Use another candidate only if the request permits substitution. If a required field is null or absent, label it unknown. Keep units and distinguish a single part from the whole item. Associate each item with its own source from the row or `sources`.

## Continue a list

Each call uses a fresh task page. Continue only when the schema supports pagination and more data is needed. Reuse the same query, filters and sort. For cursor pagination use the returned `nextCursor` verbatim. Never manufacture or decode it. Stop on a repeated cursor, no new records, exhaustion or the requested count.

If `gaps` contains `page_bound_cursor`, the original page was required to continue. Report the available subset. If appropriate, start a fresh query with a larger allowed limit and disclose that rankings can change.
