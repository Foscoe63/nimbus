# GitHub MCP connector (bundled with Nimbus)

Dependency-free Node stdio MCP server for the GitHub REST API. Nimbus ships it inside the app; no install or network download is needed.

## Run by Nimbus

The `GitHub` preset in Settings → Plugins → Connectors uses the command `nimbus:github`. Nimbus resolves that to its own Electron binary with `ELECTRON_RUN_AS_NODE=1` and runs this folder's `server.mjs`.

You can also run it manually:

```sh
GITHUB_TOKEN=github_pat_... node server.mjs
```

## Configuration (environment variables)

| Variable | Purpose |
| --- | --- |
| `GITHUB_TOKEN`, `GITHUB_PERSONAL_ACCESS_TOKEN`, or `GH_TOKEN` | GitHub token (checked in that order). A fine-grained PAT with the repository read/write permissions you want works; create one at https://github.com/settings/personal-access-tokens/new. |
| `GITHUB_API_BASE` | Optional API base URL (default `https://api.github.com`); useful for GitHub Enterprise Server or tests. |

## Tools

`search_repositories`, `search_code`, `search_issues`, `get_issue`, `list_issues`, `create_issue`, `comment_issue`, `list_pull_requests`, `get_pull_request`, `list_commits`, `get_file_contents`, `list_branches`, `get_authenticated_user`.

List/search tools accept `per_page` (1-100) and `page`. `create_issue` and `comment_issue` write to GitHub. The token is sent only in the `Authorization` header and is redacted from tool output and errors.

## Protocol

Newline-delimited JSON-RPC 2.0 over stdin/stdout (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`). Logs go to stderr only.
