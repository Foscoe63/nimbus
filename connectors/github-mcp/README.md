# GitHub MCP connector (bundled with Nimbus)

Dependency-free Node stdio MCP server for the GitHub REST + GraphQL API. Nimbus ships it inside the app; no install or network download is needed.

## Run by Nimbus

The `GitHub` preset in Settings → Plugins → Connectors uses the command `nimbus:github`. Nimbus resolves that to its own Electron binary and runs this folder's `server.mjs` through Electron's `utilityProcess` (no `ELECTRON_RUN_AS_NODE`; helper modules `common.mjs`, `tools-*.mjs`).

You can also run it manually:

```sh
GITHUB_TOKEN=github_pat_... node server.mjs
```

## Configuration (environment variables)

| Variable | Purpose |
| --- | --- |
| `GITHUB_TOKEN`, `GITHUB_PERSONAL_ACCESS_TOKEN`, `GH_TOKEN`, or `GITHUB_OAUTH_TOKEN` | GitHub token (checked in that order). Fine-grained PATs with the repository permissions you want work; create one at https://github.com/settings/personal-access-tokens/new. |
| `GITHUB_API_BASE` | Optional API base URL (default `https://api.github.com`); useful for GitHub Enterprise Server or tests. |
| `GITHUB_TOOLSETS` | Comma-separated toolsets or `all` (default `all`). Options: `repos`, `issues`, `pull_requests`, `actions`, `releases`, `gists`, `notifications`, `discussions`, `projects`, `security`, `users`. Aliases such as `repositories`, `prs`, `code_security`, `dependabot` are accepted. Core auth tools are always listed. |
| `GITHUB_READ_ONLY` | Set to `1`/`true` to hide mutating tools from `tools/list` and deny direct calls to them. |
| `GITHUB_LOCKDOWN` | `owner/repo` — the server refuses access to any other repository (repo-scoped tools fail before any API request; searches are constrained to the locked repo; creating/forking repos is refused). |
| `GITHUB_OAUTH_CLIENT_ID` | Optional. Enables the OAuth device flow tools `oauth_sign_in_start` / `oauth_sign_in_complete` / `oauth_sign_out`. |
| `GITHUB_OAUTH_BASE` | Optional OAuth base URL (default `https://github.com`). |
| `NIMBUS_GITHUB_TOKEN_PATH` | Optional OAuth token cache path (default `~/.nimbus/connectors/github-token.json`, mode 0600). |
| `GITHUB_DISABLE_GH_CLI` | Set to `1` to skip the `gh auth token` fallback. |

### Token resolution

1. Env token (`GITHUB_TOKEN`, `GITHUB_PERSONAL_ACCESS_TOKEN`, `GH_TOKEN`, `GITHUB_OAUTH_TOKEN`).
2. Cached OAuth token from `oauth_sign_in_complete` (mode 0600).
3. Fallback to `gh auth token` via `execFile('gh', ...)` with a 5 second timeout when no env token is set (no shell is invoked).
4. Optionally sign in with OAuth device flow: set `GITHUB_OAUTH_CLIENT_ID`, call `oauth_sign_in_start`, approve in the browser, then call `oauth_sign_in_complete`.

Tokens are sent only in the `Authorization` header and are redacted from tool output, errors, and shell fallback output. HTTP 401 returns a clear "expired or invalid" message telling you to update `GITHUB_TOKEN`, run `gh auth login`, or reconnect. Use `auth_status` or `get_authenticated_user` to check health/token source.

## Tools (75 total by default; 49 with `GITHUB_READ_ONLY=1`)

- **Core/auth (5, always listed):** `get_authenticated_user`, `auth_status`, `oauth_sign_in_start`, `oauth_sign_in_complete`, `oauth_sign_out`.
- **Repos (14):** `search_repositories`, `search_code`, `search_commits`, `get_file_contents`, `create_or_update_file`, `get_repository`, `list_repositories`, `create_repository`, `fork_repository`, `list_commits`, `get_commit`, `list_branches`, `get_branch`, `create_branch`, plus `list_tags` in releases.
- **Issues (14):** `search_issues`, `get_issue`, `list_issues`, `create_issue`, `update_issue`, `comment_issue`, `list_issue_comments`, `list_issue_fields`, `list_sub_issues`, `add_sub_issue`, `list_labels`, `create_label`, `list_milestones`, `create_milestone`.
- **Pull requests (13):** `list_pull_requests`, `get_pull_request`, `create_pull_request`, `update_pull_request`, `list_pull_request_files`, `list_pull_request_commits`, `list_pull_request_reviews`, `list_pull_request_review_comments`, `create_pull_request_review`, `merge_pull_request`, `request_reviewers`, `list_check_runs`, `get_commit_status`.
- **Actions (8):** `list_workflows`, `list_workflow_runs`, `get_workflow_run`, `list_workflow_run_jobs`, `list_workflow_run_artifacts`, `dispatch_workflow`, `rerun_workflow`, `cancel_workflow_run`.
- **Releases/tags (5):** `list_releases`, `get_release`, `create_release`, `create_tag`, `list_tags`.
- **Gists (4):** `list_gists`, `get_gist`, `create_gist`, `update_gist`.
- **Notifications (3):** `list_notifications`, `mark_notification_read`, `mark_all_notifications_read`.
- **Discussions (4, GraphQL):** `list_discussions`, `get_discussion`, `create_discussion`, `comment_discussion`.
- **Projects (1, read-only GraphQL):** `list_projects` (repository or organization Projects v2).
- **Security (3, read-only):** `list_code_scanning_alerts`, `list_secret_scanning_alerts` (never returns secret values), `list_dependabot_alerts`.
- **Users (1):** `search_users`.

List/search tools accept `per_page` (1-100) and `page`. Mutating tools are marked in their descriptions and accept `confirm: false` as a safety cancel; with `GITHUB_READ_ONLY=1` they are hidden and denied.

## Tests

```sh
node connectors/github-mcp/test.mjs
```

Tests run against a local mock GitHub API (no network) and cover all toolsets, lockdown, read-only mode, gh CLI token fallback, 401/404 errors, and token redaction.

## Protocol

Newline-delimited JSON-RPC 2.0 over stdin/stdout (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`). Logs go to stderr only.
