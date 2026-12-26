# Pointed CLI

Pointed. Software that listens. An AI moderator interviews your B2B customers by phone or on the web and turns what they say into customer intelligence.

Pointed CLI manages accounts, contacts, campaigns, story templates, survey links, invite email operations, smart intake, and response exports from the terminal.

## Install

Install the public npm package:

```bash
npm install -g @pointed/cli
```

Use macOS or Linux and Node.js 20 or newer. Node.js 22 is recommended for repository development. Native Windows is not currently supported because the CLI's private-file checks require POSIX ownership and permissions.

You need an existing Pointed account with workspace access. New users can [request access](https://usepointed.ai/contact?reason=general); installing the CLI does not create an account. Start with the [quickstart](https://docs.usepointed.ai/docs/quickstart) for a complete first run.

**Version 0.5.0:** spreadsheet imports, account/context fields, contact phones, template shortcuts and participant recording downloads are available in the npm package. Update an older installation with `npm install -g @pointed/cli@latest`.

During development from this repository:

```bash
npm ci
npm run build
npm link
```

Verify the binary:

```bash
pointed --help
```

## Authenticate

The CLI points at the hosted Pointed app by default:

```bash
pointed config get apiBaseUrl
```

Log in with browser-based OAuth. The CLI discovers the sign-in provider for the configured Pointed API:

```bash
pointed auth login
pointed auth whoami
```

Select your workspace and approve the requested Pointed permissions. After the
OAuth authorization update, run `pointed auth login` again; existing tokens do not
gain the new permissions through refresh. Platform administrators can request
additional consent with `pointed auth login --admin`.

Complete login in a browser on the same computer; the CLI listens for a callback on `127.0.0.1:3100`. For automation, set an existing Pointed-compatible Clerk API key authorized for your workspace:

```bash
export POINTED_API_KEY=your_api_key
pointed auth whoami
```

The CLI does not issue API keys. [Contact Pointed](https://usepointed.ai/contact?reason=general) to confirm provisioning if you need one. API keys take precedence over stored browser credentials; see [Authentication](https://docs.usepointed.ai/docs/authentication) for refresh, logout, and configuration details.

## Common Commands

```bash
pointed accounts list
pointed accounts create --name "Acme Corp" --industry "Technology"
pointed accounts update <accountId> --name "Acme Inc" --contract-value 120000

pointed contacts list --account-id <accountId>
pointed contacts create --account-id <accountId> --name "Jane Doe" --email jane@example.com
pointed contacts create-batch --account-id <accountId> --input-file contacts.json

pointed campaigns list --account-id <accountId>
pointed campaigns create \
  --account-id <accountId> \
  --name "Renewal proof" \
  --context "Collect customer ROI stories" \
  --initial-question "What outcome did this work unlock?"
pointed campaigns update <campaignId> --name "Updated title" --max-rounds 5

pointed links generate --campaign-id <campaignId>
pointed responses list --campaign-id <campaignId>
pointed responses download --campaign-id <campaignId> --output-dir ./pointed-export
```

## Spreadsheet to interviews (0.5.0+)

```bash
pointed story-templates starters
pointed story-templates create --starter roi-stories --product "Your product" --interview-length quick
pointed accounts import customers.csv --dry-run
pointed accounts import customers.csv --enroll <templateId>
pointed story-templates get <templateId>
```

CSV/TSV headers can identify Company, Domain, Industry, Name (or First/Last name), Email, Job title and Phone. Imports are limited to 2 MB of UTF-8 CSV, 1,000 accounts and 1,000 contacts per request; split larger files. Dry runs create nothing. Enrollment prepares links and sends no email. Review skipped rows and partial results before retrying.

```bash
pointed accounts create --name "Acme" --domain acme.example --revenue 120000 --renewal-date 2027-03-31
pointed accounts update <accountId> --field "Open opportunities=2" --context-file briefing.txt
pointed accounts update <accountId> --remove-field "Open opportunities" --clear renewal-date
pointed accounts context <accountId>
pointed contacts update <contactId> --phone "+1 415 555 0134"
pointed story-templates enroll <templateId> --account-ids accountA,accountB
```

Use either `--account-ids` or `--all-accounts`; these whole-account modes cannot be combined with single-account/contact selectors or JSON selections. `--contract-value` remains a strict numeric alias for `--revenue` on create and update. Context replaces the saved briefing. If its write fails after account creation, retry with `accounts update` using the returned account ID.

See the [account import guide](https://docs.usepointed.ai/docs/account-imports) and [template guide](https://docs.usepointed.ai/docs/story-templates).

## Webhooks

Tell your own server when an interview starts, finishes or ends early. Managing endpoints needs a credential that belongs to a workspace admin.

```bash
pointed webhooks create --url https://example.com/pointed --events interview.completed,interview.incomplete
pointed webhooks test <endpointId> --wait
pointed webhooks deliveries <endpointId>
pointed contacts update <contactId> --external-id crm_8231
pointed links generate --campaign-id <campaignId> --contact-ids <contactId> --reference user_8231
```

`create` prints the signing secret once. Your own IDs (`--external-id`, `--reference`) are sent back in every event. See the [webhooks guide](https://docs.usepointed.ai/docs/webhooks) for events, signature verification and retries, and the [API reference](https://docs.usepointed.ai/docs/api/overview) to call the API directly.

## Smart Intake

Bulk-import accounts and contacts with AI-powered parsing:

```bash
pointed smart-intake preview --raw-input "Acme Corp, Jane Doe, jane@acme.com"
pointed smart-intake commit --session-id <sessionId> \
  --resolutions '[{"rowIndex":0,"action":"commit"}]'
```

## Story Templates

Story templates orchestrate account-level customer story collection. Enrollment prepares links when an interview channel is available; customer email is sent only when you call the invite email commands.

```bash
pointed story-templates create \
  --title "Renewal proof" \
  --customer-facing-name "ROI story" \
  --role "Economic buyer" \
  --goal "Capture ROI stories before renewal" \
  --initial-question "What changed after adopting the product?"

pointed story-templates list
pointed story-templates enrollment-options <templateId>
pointed story-templates enroll <templateId> --account-id <accountId> --auto-include-new-contacts
pointed story-templates account <templateId> <accountId>
pointed story-templates set-auto-include <templateId> <accountId> --enabled false
```

Preview and send invite email:

```bash
pointed invites email preview <inviteId>
pointed invites email send-test <inviteId> --email you@example.com
pointed invites email send <inviteId>
pointed invites email remind <inviteId>
```

## Configuration

The CLI stores local configuration in `~/.pointed/config.json` and OAuth credentials in `~/.pointed/credentials.json`.

Useful environment overrides:

- `POINTED_API_URL` selects the API origin. Use HTTPS with no path, credentials, or query. Loopback HTTP also works for local development. When using `POINTED_API_KEY` with a custom origin, explicitly set both variables for that command. A saved custom URL alone cannot select the destination for an environment key.
- `POINTED_OUTPUT_FORMAT`: set `json` or `table`
- `POINTED_API_KEY`: authenticate without stored OAuth credentials
- `POINTED_OAUTH_ISSUER` and `POINTED_CLI_OAUTH_CLIENT_ID`: explicitly select an OAuth issuer and its public client for development
- `CLERK_FRONTEND_API_URL`: explicitly select a legacy Clerk issuer
- `CLERK_OAUTH_CLIENT_ID`: override the public OAuth client ID for development

## Local file safety

Local file security checks require POSIX ownership and permissions (macOS/Linux); Windows ACL validation is not implemented. Unsupported ownership checks fail closed for local state and exports.

OAuth state uses an owned, private `~/.pointed` directory (0700) and regular JSON files (0600). Reads, saves, and logout refuse unsafe permissions, symlinks, hard links, or files owned by another user. Fix unsafe existing state before retrying; the CLI does not follow or overwrite those objects.

Response downloads create a fresh private directory for each export, with owner-only files. Repeated downloads preserve earlier exports. The selected output directory must be owned by you and not writable by other users. Exported filenames cannot escape that directory.

## Automation results

Account imports print complete results and exit with status 1 for failed account/contact writes or enrollment. Account create/update also exits with status 1 when the separate context write fails, retaining the saved account and `contextError` in JSON.

Contact batches and link generation print their complete results and exit with status 1 if any item fails. Response downloads also exit with status 1 when a response or ready recording cannot be exported, while preserving completed files. Export manifests record the outcome for each file. The CLI waits up to one minute per response for participant camera recordings and downloads every part. If a part is still preparing, the command exits with status 1 and keeps the other files. Retry that response with `--response-id` when it is ready. Preparing round videos and absent optional recordings remain warnings.

Recording downloads require public HTTPS destinations. Each file is limited to 2 GiB, five redirects, and 30 minutes. One command can transfer up to 16 GiB including partial files. For larger exports, download individual responses separately.

Explicitly empty contact selectors are rejected. Omit both selectors only when you intend to include all account contacts. Contract values accept finite nonnegative numbers without thousands separators; maximum rounds must be a positive integer.

## Documentation

Read the live [Pointed CLI documentation](https://docs.usepointed.ai/docs/quickstart). The source lives in this repository under `docs/`, with navigation and branding in `docs.json`. Mintlify deploys the `main` branch automatically. Preview changes locally before opening a pull request, and check the Mintlify deployment result on GitHub after changes merge.

The public [documentation MCP server](https://docs.usepointed.ai/mcp) searches the guides and accepts documentation feedback. It cannot access or change your Pointed workspace. See [AI tools and documentation](https://docs.usepointed.ai/docs/ai-tools) for the distinction between documentation lookup and using the CLI from an agent.

Preview and validate documentation changes locally with the [Mintlify CLI](https://www.mintlify.com/docs/cli/commands):

```bash
npx mint dev
npx mint validate
npx mint broken-links --check-anchors
```

## Development

```bash
npm ci
npm run lint
npm test
npm run build
node dist/index.js --help
npm pack --dry-run
```

The npm package publishes only the built `dist/` output plus `README.md` and `LICENSE`.

## ElevenLabs interview settings

Configure reusable Demo Mode links or interview templates without starting a call:

```bash
pointed interviews settings list --kind demo
pointed interviews settings list --kind story_template
pointed interviews settings get <targetId> --kind demo > interview-settings.json
pointed interviews settings provider --kind demo --id <targetId> --channel browser_audio
pointed interviews settings set <targetId> --kind demo --file interview-settings.json
```

`settings get` exports `expectedRevision`, `openingQuestion`, `context`, `instructions`, and `elevenLabsSettingsJson`. Advanced JSON uses native ElevenLabs `conversation_config` names. `{}` uses Pointed's standard connection defaults. Use `settings provider` to inspect the base voice and turn settings. Its `tts.model_id` alone cannot confirm English audio-tag or numeric-speed support. Use `--channel phone` for phone defaults. Web voice and web video share the `browser_audio` provider settings. Provider credentials, tools, consent and security remain managed by Pointed.

New templates and demos include `Prefix each spoken interview question with the [brisk] audio tag.` as a paragraph in `instructions`. Keep `openingQuestion` in plain text. Pointed applies the cue when it has verified a compatible English speech model for the channel. An older custom configuration without that verification needs a provider settings change that creates a freshly inspected configuration. Editing the paragraph alone preserves the existing configuration. Remove it for custom pacing. See [Voice delivery](https://docs.usepointed.ai/docs/story-templates#voice-delivery).

With CLI version 0.5.0 or later, template settings files also include `interviewChannel`. Use `browser` for a web interview with an optional camera, `browser_video` to require camera consent, or `browser_audio` for voice only. Choose `phone` for phone only or `participant_choice` to offer phone and web with an optional camera. A saved `null` preserves the older phone and web voice choices.

Keep `expectedRevision` while editing. A conflict exits with status 1, prints the current revision as JSON, and leaves your file intact. Read the latest settings and reconcile your edits before another save. The CLI does not automatically retry conflicting writes. List results are paginated; continue with `--cursor` until `nextCursor` is null. `--limit` accepts 1–25.

Saving requires a user-backed workspace writer with `pointed:write`. It may provision an isolated provider configuration, but does not send invitations or start calls or recordings. By default, edits apply to future interviews. In the next CLI release, `pointed interviews settings pending TEMPLATE_ID --limit 25` lists eligible unstarted interviews. Follow `nextCursor` with `--cursor` to see more. To update a selection, add `"pendingUpdates": [{"inviteId": "INVITE_ID", "expectedRevision": 2}]` to the template settings file using the exact reviewed IDs and revisions. Save with `--kind story_template`. The server skips interviews that started or changed after review. The limit is 100 selections per save.

### Founder voice settings

Platform administrators can inspect founder demos and configure their browser voice or phone channels after `pointed auth login --admin`:

```bash
pointed admin demos list
pointed admin demos get <definitionId>
pointed admin demos voice-settings get <definitionId> --channel phone > phone-settings.json
pointed admin demos voice-settings set <definitionId> --file phone-settings.json
```

Use `--channel browser_audio` for browser voice. The editable envelope contains `channel`, `expectedRevision`, and `configuration`, including `elevenLabsSettingsJson`. Blank connection identifiers resolve to the standard Pointed connection on the server. The server rechecks current platform-admin authority before committing a save. These commands configure voice channels independently of the founder text-interview engine and do not initiate a call.


When enrolling accounts, omit auto-include flags to inherit the template default for new enrollments (existing enrollments keep their choice). Use `--auto-include-new-contacts` or `--no-auto-include-new-contacts` for an explicit choice. The opt-out flag requires CLI version 0.5.0 or later. A template-wide auto-add change in the app replaces all enrolled accounts' choices; auto-add prepares interviews without sending them. See the [template guide](https://docs.usepointed.ai/docs/story-templates).
