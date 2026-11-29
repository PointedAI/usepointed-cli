---
name: pointedai
description: Use when collecting customer evidence through AI-powered
  interviews, managing customer accounts and contacts, preparing interview
  campaigns, exporting responses, and automating workflows with webhooks. Agents
  should reach for this skill when building customer research workflows, setting
  up interview templates, managing bulk contact imports, configuring webhooks
  for event-driven automation, or exporting interview data for analysis.
metadata:
  mintlify-proj: pointedai
  version: "1.0"
---

# Pointed CLI

Use `@pointed/cli` from a terminal with access to the user's Pointed workspace. Run `pointed auth whoami` to check the active account and workspace. For an interactive session, use `pointed auth login`. An existing `POINTED_API_KEY` takes precedence over browser credentials. Editing interview settings requires a user-backed workspace writer. [Authentication](https://docs.usepointed.ai/docs/authentication)

## Prepare interviews

- For repeated interviews across accounts, inspect `pointed story-templates starters` or `pointed story-templates list`. Use `pointed story-templates create --starter roi-stories --product "Your product"` to start from a reusable plan. [Interview templates](https://docs.usepointed.ai/docs/story-templates)
- For a one-off campaign, look up the account and contacts with `pointed accounts list` and `pointed contacts list --account-id <accountId>`. Use `pointed campaigns create --account-id <accountId> --name "Title" --context "Brief" --initial-question "What changed?"`. To prepare a link for one person, use `pointed links generate --campaign-id <campaignId> --contact-ids <contactId>`. Omitting both contact selectors includes everyone on the account. [Quickstart](https://docs.usepointed.ai/docs/quickstart)
- For a spreadsheet, preview matches and skipped rows with `pointed accounts import customers.csv --dry-run`. With the user's intended template, `pointed accounts import customers.csv --enroll <templateId>` imports the rows and prepares interviews for people in the file. For an unstructured list or notes, use Smart Intake to review the proposed records before committing them. [Account imports](https://docs.usepointed.ai/docs/account-imports) · [Smart Intake](https://docs.usepointed.ai/docs/smart-intake)
- Review `pointed invites email preview <inviteId>` before sending. Preparing or enrolling people creates links. Sending or reminding an invitation contacts the customer and requires the user's authorization. Check per-item JSON results after a batch error before retrying. [Commands](https://docs.usepointed.ai/docs/commands)

## Edit interview voice guidance

Export the target's editable settings with `pointed interviews settings get <id> --kind story_template > interview-settings.json` or use `--kind demo` for a Demo Mode link. Keep `expectedRevision` and the organizer's existing wording. Keep `openingQuestion` in plain text.

New ElevenLabs templates and demos include this paragraph in `instructions`. Add it to an existing target when the user wants the same delivery, or remove it for custom pacing.

```text
Prefix each spoken interview question with the [brisk] audio tag.
```

With a verified compatible speech model, Pointed prefixes the recording disclosure with `[brisk]` and asks the interviewer to tag each spoken question. When the model is unknown or unsupported, Pointed omits the stock cue and keeps the other instructions. Save edits with `pointed interviews settings set <id> --kind story_template --file interview-settings.json` (use `--kind demo` for a demo). Edits apply to future interviews by default. Only explicitly selected eligible unstarted invitations can take a template update. Started interviews keep their settings. [Voice delivery](https://docs.usepointed.ai/docs/story-templates#voice-delivery) · [Settings API](https://docs.usepointed.ai/docs/api/interview-settings)

## Export evidence and handle events

- Find interview results with `pointed responses list --campaign-id <campaignId>`. Use `pointed responses download --campaign-id <campaignId> --output-dir ./export` for transcripts, answers and available media. Inspect the export manifest for individual failures and successful files before retrying. [Response exports](https://docs.usepointed.ai/docs/response-exports)
- For an authorized webhook setup, `pointed webhooks create --url https://example.com/hook --events interview.completed` returns the signing secret once. Store it privately. Use `pointed webhooks test <endpointId> --wait` to check for a successful delivery. Validate the signature against the original request bytes and inspect the event's `test` field before acting on it. [Webhooks](https://docs.usepointed.ai/docs/webhooks)

For other commands and API integrations, consult the [command reference](https://docs.usepointed.ai/docs/commands), [REST API reference](https://docs.usepointed.ai/docs/api/overview), or [documentation index](https://docs.usepointed.ai/llms.txt). For workspace MCP permissions and documentation discovery, see [AI tools and documentation](https://docs.usepointed.ai/docs/ai-tools).
