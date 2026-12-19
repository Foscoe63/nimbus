# Office 365 MCP connector (bundled with Nimbus)

Dependency-free Node stdio MCP server for Microsoft Graph (mail, calendar, contacts, Teams, SharePoint/OneDrive, Excel, Word/PowerPoint/OneNote, Planner). Nimbus ships it inside the app; no install or network download is needed.

## Run by Nimbus

The `Office 365` preset in Settings → Plugins → Connectors uses the command `nimbus:office365`. Nimbus resolves that to its own Electron binary and runs this folder's `server.mjs` through Electron's `utilityProcess` (no `ELECTRON_RUN_AS_NODE`; helper modules `core.mjs`, `tools-*.mjs`).

## Configuration (environment variables)

| Variable | Purpose |
| --- | --- |
| `OFFICE365_CLIENT_ID` | Microsoft Entra ID (Azure AD) application (client) ID. Required. |
| `OFFICE365_TENANT_ID` | Tenant id or domain (default `common`; use `organizations` or a specific tenant id for work/school accounts). |
| `OFFICE365_CLIENT_SECRET` | Optional client secret for a confidential app registration. Public client apps with "Allow public client flows" enabled do not need one. |
| `OFFICE365_GRAPH_BASE` | Optional Graph base URL (default `https://graph.microsoft.com/v1.0`); for tests/sovereign clouds. |
| `OFFICE365_AUTH_BASE` | Optional Microsoft identity base URL (default `https://login.microsoftonline.com`); for tests/sovereign clouds. |
| `NIMBUS_OFFICE365_TOKEN_PATH` | Optional token cache path (default `~/.nimbus/connectors/office365-token.json`, mode 0600). |

Delegated permissions requested: `offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite Contacts.Read Files.Read Files.ReadWrite Files.ReadWrite.All Sites.Read.All Chat.ReadWrite Chat.ReadBasic Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Send Notes.Read.All Tasks.ReadWrite`. Add them to the app registration (admin consent may be required for some) and enable "Allow public client flows" for device code sign-in.

## Sign-in flow

1. Ask the assistant to call `auth_status` to confirm configuration and cached sign-in state.
2. Call `sign_in_start` — it returns `verification_uri`, `user_code` and `expires_in` without blocking.
3. Open the URL in a browser and enter the code.
4. Call `sign_in_complete`; it polls the token endpoint once. It returns `pending_sign_in` until you approve, then saves tokens (mode 0600).
5. Access tokens are refreshed automatically with the stored refresh token; expiry is read from the JWT `exp` claim client-side.

If a Graph call returns **401**, the message tells you the session expired or the token is invalid — call `sign_in_start` then `sign_in_complete` to reconnect. If Graph returns **403**, check delegated permissions and admin consent in Entra ID, then reconnect. `sign_out` deletes the local token cache.

## Tools (53)

- **Auth (4):** `auth_status` (includes `health` + `reconnect_steps`), `sign_in_start`, `sign_in_complete`, `sign_out`.
- **Mail (14):** `list_mail_folders`, `list_mail`, `search_mail`, `read_mail` (body text, raw `bodyHtml`, attachment metadata), `list_attachments`, `download_attachment`, `create_draft`, `send_mail`, `reply_mail`, `reply_all_mail`, `forward_mail`, `move_mail`, `delete_mail`, `mark_mail_read`.
- **Calendar (7):** `list_calendars`, `list_events`, `get_event`, `find_meeting_times`, `create_event`, `update_event`, `delete_event`.
- **Contacts (2):** `list_contacts`, `search_contacts`.
- **Teams (7):** `list_chats`, `list_teams`, `list_channels`, `list_channel_messages`, `send_channel_message`, `list_chat_messages`, `send_chat_message`.
- **SharePoint/OneDrive (7):** `list_sites`, `list_drives`, `list_drive_items`, `search_drive_items`, `read_drive_text`, `upload_drive_text`, `read_office_document_text`.
- **Excel (4):** `list_excel_worksheets`, `read_excel_range`, `update_excel_range`, `add_excel_table`.
- **OneNote (3):** `list_onenote_notebooks`, `list_onenote_pages`, `read_onenote_page`.
- **Planner (5):** `list_planner_plans`, `list_planner_buckets`, `list_planner_tasks`, `create_planner_task`, `update_planner_task`.

Sending/replying/forwarding, creating/updating/deleting, uploading and posting to Teams all have real side effects; every mutating tool accepts `confirm: false` to cancel without calling Graph. `read_drive_text` downloads only text-like files and enforces a size cap (default 200 KB, max 1 MB). `read_office_document_text` downloads .docx/.pptx files and extracts their text locally (legacy .doc/.ppt unsupported). `download_attachment` decodes text attachments as UTF-8 and returns binary attachments base64-encoded within a size cap.

## Tests

```sh
node connectors/office365-mcp/test.mjs
```

Tests run against a local mock OAuth + Graph server (no network) covering sign-in/refresh/sign-out, all domains, `confirm:false` cancellation, 401/403 guidance, token cache 0600 permissions, and token redaction.

## Protocol

Newline-delimited JSON-RPC 2.0 over stdin/stdout (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`). Logs go to stderr only.
