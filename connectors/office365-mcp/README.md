# Office 365 MCP connector (bundled with Nimbus)

Dependency-free Node stdio MCP server for Microsoft Graph (mail, calendar, OneDrive). Nimbus ships it inside the app; no install or network download is needed.

## Run by Nimbus

The `Office 365` preset in Settings → Plugins → Connectors uses the command `nimbus:office365`. Nimbus resolves that to its own Electron binary with `ELECTRON_RUN_AS_NODE=1` and runs this folder's `server.mjs`.

## Configuration (environment variables)

| Variable | Purpose |
| --- | --- |
| `OFFICE365_CLIENT_ID` | Microsoft Entra ID (Azure AD) application (client) ID. Required. |
| `OFFICE365_TENANT_ID` | Tenant id or domain (default `common`; use `organizations` or a specific tenant id for work/school accounts). |
| `OFFICE365_CLIENT_SECRET` | Optional client secret for a confidential app registration. Public client apps with "Allow public client flows" enabled do not need one. |
| `OFFICE365_GRAPH_BASE` | Optional Graph base URL (default `https://graph.microsoft.com/v1.0`); for tests/sovereign clouds. |
| `OFFICE365_AUTH_BASE` | Optional Microsoft identity base URL (default `https://login.microsoftonline.com`); for tests/sovereign clouds. |
| `NIMBUS_OFFICE365_TOKEN_PATH` | Optional token cache path (default `~/.nimbus/connectors/office365-token.json`, mode 0600). |

Delegated permissions requested: `offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite Files.Read`. Add them to the app registration and enable "Allow public client flows" for device code sign-in.

## Sign-in flow

1. Ask the assistant to call `sign_in_start` — it returns `verification_uri`, `user_code` and `expires_in` without blocking.
2. Open the URL in a browser and enter the code.
3. Call `sign_in_complete`; it polls the token endpoint once. It returns `pending_sign_in` until you approve, then saves tokens (mode 0600).
4. Access tokens are refreshed automatically with the stored refresh token; expiry is read from the JWT `exp` claim client-side.

## Tools

`auth_status`, `sign_in_start`, `sign_in_complete`, `sign_out`, `list_mail`, `read_mail`, `send_mail`, `list_events`, `create_event`, `list_drive_items`, `read_drive_text`.

`send_mail` and `create_event` have real side effects (mail is sent / an event is added). `read_drive_text` only downloads text-like files and enforces a size cap (default 200 KB, max 1 MB).

## Protocol

Newline-delimited JSON-RPC 2.0 over stdin/stdout (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`). Logs go to stderr only.
