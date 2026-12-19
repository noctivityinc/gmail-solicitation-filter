# Private configuration reference

Run `node bin/gmail-filter.js setup` first. Use the path it prints, not a config file inside the repository. `config.example.json` documents the schema; its placeholder paths are not ready to run. Edit your private config with a local editor. Configuration and model changes require restarting the runner; whitelist entries reload per message.

## Fields

- `version`: configuration schema version; keep the generated value.
- `apply`: defaults to `false`. `true` enables routing for `run`/`watch` without an apply flag; prefer explicit `--apply` and leave this false. `--dry-run` overrides both.
- `oauthClientFile`: absolute external path to your own downloaded mode-matched Google OAuth JSON, mode `0600`: Desktop `installed` by default, or Web `web` for explicit HTTPS mode. Never edit Desktop JSON into Web JSON.
- `oauth`: optional, strictly validated. Absent or `{"mode":"desktop"}` keeps ephemeral Desktop loopback. Web requires exactly `{"mode":"web","redirectUri":"https://auth.example.com/filter-auth/callback","listenPort":8765}`. The canonical HTTPS URI must exactly occur in the downloaded Web JSON; no URL credentials/query/fragment. The fixed port (1024–65535) binds only 127.0.0.1. See [migration, prefix proxy and temporary-tunnel setup](web-oauth.md). No host/listen-address override or auto-detection is supported.
- `tokenFile`: absolute external path for the user's mailbox authorization token. `authorize` creates it; never copy another account's token here.
- `expectedMailbox`: optional Gmail address, saved by terminal setup after it verifies the approved mailbox. `run` and `watch` check the freshly renewed Gmail profile against it before using or creating a baseline. Manual configs may omit it; an existing baseline still cannot be reused across mailboxes.
- `stateDir`: private external directory for the installation baseline, distinct dry/apply checkpoints, watch expiration, and runner lock. Do not share across mailboxes, delete to force replay, or commit it.
- `whitelistFile`: external private exact-domain whitelist JSON maintained with the CLI; do not replace unreadable config with an empty list.
- `reconcileSeconds`: periodic history/Inbox reconciliation interval; default `60`. Review quotas and supported validation before changing it.
- `pubsub.topic`: full same-project topic name, such as `projects/your-project-id/topics/gmail-solicitations`.
- `pubsub.subscription`: preferably the full subscription name, such as `projects/your-project-id/subscriptions/gmail-solicitations-worker`.
- `pubsub.keyFile`: optional absolute external path to a private mode-`0600` subscriber service-account credential file. When set, the app supplies it explicitly to the Pub/Sub client. When empty, the client uses Google's ADC lookup. This is not the Gmail OAuth client or token file.
- `model.provider`: `jev` for mailbox filtering. Legacy values `none` and `openai` are read only to let the guided command migrate existing settings.
- `model.consent`: must be `true` before an enabled model can receive email data. Obtain specific approval first; this is not a generic terms checkbox.
- `model.keyEnv`: the **name** of the environment variable holding your own model key, not the key value.
- `model.model`: Jev model identifier; defaults to `jev-latest`.
- `model.keyFile`: optional private absolute path outside the repo to a mode-`0600` file containing only the Jev key. Takes precedence over `model.keyEnv`. Never store the key itself in config.
- Optional `slack.channelId`: the exact Slack review channel. By default, sending uses `hermes send` and the agent’s existing Slack profile from `HERMES_HOME`; the filter stores and reads no Slack token. An explicit legacy `slack.tokenFile` still selects standalone delivery. Use [Slack-only setup](operations.md#slack-review-alerts) without redoing Gmail or Jev.

Runtime paths must be external absolute paths. Keep parent directories private, files mode `0600`, and state/config directories mode `0700`. The app has path/permission checks; do not weaken them to use a repository-contained file or symlink. Its local `doctor` checks are not a remote credential validation.

## Connect Jev after approval

For Jev, use the private config's model section:

```json
{"provider":"jev","consent":true,"keyEnv":"JEV_API_KEY","model":"jev-latest"}
```

The implemented endpoint is `https://api.typesafe.ai/v1/systemone`. Jev uses its `noul` solicitation score contract. This is not a generic OpenAI-compatible endpoint.

Use the guided `--enable-jev` action after approval instead of setting consent by hand: it first verifies scoring on fictional email and saves the model section only on success. For a previous install, use the same config so the OAuth client, token and Pub/Sub settings are retained. Supply the key via an approved private intake to the worker environment or an external file using `--jev-key-file` (pass the path, never the secret). Do not assume the worker inherits a key set in another shell. Run guided `--verify` from the worker environment. Before approval, `preview` supports offline rule testing on a local `.eml`, but `run` and `watch` won't start.

The model receives the parsed sender, up to the first **2,000 subject characters** and **12,000 body characters**, and the classification instructions. It does not intentionally receive attachments or prior correspondence, but the current body can contain quoted correspondence. Requests use a 15-second timeout; provider errors fail the work for retry rather than silently treating it as clean or solicitation. Review [privacy](privacy.md) before enabling.

## Inspect readiness without network calls

```sh
node bin/gmail-filter.js doctor
```

Read the returned fields, not only the process exit status:

- `ready` checks local prerequisites for a Gmail run: client/token presence, Jev consent and key presence. This is not proof that the key works; use the guided Jev verification for that.
- `watchReady` also checks topic/subscription configuration and an explicit Pub/Sub key file if selected.
- `oauthMode` reports `desktop` or `web`; `checks.oauthClient` checks the selected client type, pinned Google endpoints and exact Web JSON redirect match. It does not query the Google console or validate HTTPS/ngrok routing.
- Before authorization, missing token and `ready: false` are expected. A successful diagnostic command does not mean the installation is ready.
- ADC availability, live cloud IAM, Gmail grants, API activation, model account access, and actual topic/subscription existence are **not** validated by doctor.

The application writes JSON decision output with message ID/action/reason/score rather than message content. Treat it as sensitive mailbox metadata and retain it privately if it is your review ledger. There is no built-in review dashboard or outbound alert delivery.
