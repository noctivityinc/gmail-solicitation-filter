# Interactive terminal setup

Run `npm run setup` in the checkout over a **private, unrecorded SSH terminal** after your installation agent prepares the Linux VM (Node.js ≥22 and `npm ci`). For an existing external config use `npm run setup -- --config /absolute/private/config.json`; use that same path on subsequent runs. The default is `$XDG_CONFIG_HOME/gmail-solicitation-filter/config.json` or `~/.config/gmail-solicitation-filter/config.json`.

The installer drives setup and pauses only for decisions, credentials or work that needs an authorized browser/infrastructure operator:

- **Cloud:** The installer verifies the exact topic and that the subscription is a pull subscription for that topic. It uses a confirmed authenticated [Google Cloud CLI](https://docs.cloud.google.com/sdk/docs/install) account without authentication, impersonation or endpoint overrides. On every resume, setup reads the exact remote topic and subscription again before checking the worker’s consume permission. Neither the saved checkpoint nor consume access proves the subscription still points to that topic or uses pull. For a fresh install, accept the generated distinct IDs or enter your own; existing resources found under those IDs require explicit ownership confirmation. A new project, optional billing link, and API/Pub/Sub/IAM changes each require the named scope to be approved. A project administrator may have to enable the two APIs or grant temporary scoped IAM through the Console. If a private `gcloud auth login --no-launch-browser` is needed, enter any Google verification code only into that live Google CLI prompt; never transmit it through chat or an agent.
- **Runtime credentials:** Prefer the VM's existing service account/ADC and use the worker's real environment. Cloud CLI login is not ADC. The installer grants IAM only when Google proves the worker credential matches the intended principal; typing an email or providing a JSON file with a claimed email is not proof. If ADC identity cannot be proven, have a Cloud administrator separately provision the selected topic, pull subscription, Gmail publisher access and worker subscriber access, then rerun for read-only metadata and consume checks. An already-issued private Google service-account key JSON can be supplied by absolute path; the installer does not issue keys, grant organization roles, attach VM service accounts or configure external identity federation. Files must be outside the checkout and mode `0600`; the external config directory must be mode `0700`.
- **Gmail:** A verified grant to the expected mailbox needs no callback or consent. For fresh consent only, choose an approved public TLS origin already serving this VM. The installer derives `/filter-auth/callback`, checks the dedicated loopback proxy with a random synthetic probe, and prints any project-specific Google Console instructions for the Web client, test user, and exact redirect. Use secure file transfer to put downloaded OAuth client JSON on the VM; enter only the private absolute path, not JSON. A failed/stale/mismatched token is never replaced by the installer. See [Web OAuth](web-oauth.md) for route/proxy requirements. An authorized host operator may need to mount the generated scoped nginx location snippet or implement the equivalent route, without repointing any shared tunnel. If no approved ingress can pass verification, the installer stops without emitting a consent link. The final browser link is short-lived and private; no Gmail OAuth codes are copied into SSH, chat, or any terminal prompt.
- **Jev:** A working configured key is reused. If missing, the installer links to the official TypeSafe key console and accepts the key with terminal echo disabled. It saves a separate private file only after a fictional email scores successfully and model processing is approved. Do not start under a terminal recorder/session logger. A configured key rejected by TypeSafe is not overwritten; fix or rotate that worker credential deliberately, then rerun.
- **Readiness:** The installer verifies the Gmail profile and exact scope on a freshly renewed saved grant without changing the token, checks the Pub/Sub metadata and worker consume permission, and confirms a fictional Jev score and the saved model configuration. This does not verify delivery, Gmail watch ownership, worker persistence or real email classification. Setup never starts a worker, registers a watch, reads message bodies, or enables `apply`. An existing `apply` flag is not changed; explicitly use `--dry-run` when testing.

## Slack review alerts

The terminal installer offers Slack after Jev. Use an approved [Slack app](https://api.slack.com/apps), add the bot scope `chat:write`, install it in the workspace, and invite it to the chosen channel. The installer asks for the exact `C…` or `G…` channel ID and a private mode-`0600` token file or a hidden bot-token prompt. It saves the destination only after you approve a synthetic test post and Slack confirms the exact channel. No mailbox data is included in the test. Skip if you don't want alerts. To revisit a skipped setup, run `npm run setup -- --slack` (with the same `--config` argument if applicable).

Once enabled, only Jev review scores **at least 70% and below 85%** post during apply. Dry-run, high-confidence moves and below-threshold messages do not post. Alerts disclose the score and Gmail message ID only. Keep the channel limited to authorized reviewers. See [operations](operations.md#what-a-decision-does) for delivery behavior.

**Already authorized Gmail, Pub/Sub, and Jev?** Run `npm run setup -- --slack-only --config /absolute/private/config.json` in a private terminal, omitting `--config` if using the default file. This saves only the Slack destination and private token-file path. It does not run any Google or Jev setup or start/restart the worker. Reload the upgraded worker only when authorized; it reads the new destination from the same existing config at startup.

## Resume and recovery

Rerun the same command using the same private config. The installer keeps its mode-`0600` selection checkpoint in `CONFIG.json.setup/resume.json`, not in Git. It also keeps any isolated CLI profile, verified/staged ingress selection, and installer-owned private credential files under that directory. Do not delete or share it. Completed local config is retained and verified rather than rebuilt. Ctrl-C at a terminal input cancels without exposing a hidden key. If the process was forcibly terminated and a lock remains, verify there is no installer or authorizer active and then have the operator remove only its stale `installer.lock` or `TOKENFILE.authorize.lock`; do not reset worker state.

For revoked/expired grants or a different OAuth client/mailbox, stop only this installation's worker if necessary, preserve the previous token and client, and follow the existing [reauthorization/rollback procedure](web-oauth.md). For a different mailbox/project, use a distinct private config **directory** and explicitly coordinate watch ownership. Never swap a token or edit a `project_id` in downloaded credentials to satisfy setup.

If another authorizer stores a token first, the installer leaves it intact; rerun to verify that grant. Resume is read-only for configured or previously provisioned Cloud resources. If metadata cannot be read, ask a Cloud administrator to grant the selected Cloud CLI account `pubsub.topics.get` and `pubsub.subscriptions.get` on the exact resources, then rerun. If a resource is missing or incompatible, have the administrator restore the intended resources separately or use a distinct config. Do not reset the checkpoint to force reprovisioning.

Verification here is performed by the installer on your VM, not by the repository's synthetic tests. No automated approval is assumed.

## Manual installation and dry-run alternatives

For agent-led, non-interactive administration, `npm run setup:guided -- --project PROJECT_ID --mailbox EMAIL` prints the existing per-action plan; inspect `npm run setup:guided -- --help` for its option contract. It can use [browser-only Cloud administrator handoffs](google-setup.md#cloud-access-handoff-no-ssh-required), independently provision or verify with the intended identities, and use the documented OAuth and Jev paths. Use the interactive `npm run setup` for the one-command SSH flow above.

The [command contract](../COMMANDS.md) and current CLI help are authoritative for supported syntax. Follow [Google setup](google-setup.md) for cloud/OAuth details and [privacy](privacy.md) before using real mail.

### 1. Discover existing ownership and agree scope

Before changing Gmail watches, ask about other push integrations and inspect local workers, supervisors, and state. Local discovery alone cannot rule out another machine. Coordinate one watch owner for the mailbox; a new watch or `users.stop` can disrupt an existing integration. Do not overwrite it without approval.

Agree the intended mailbox, project, host, dry-run scope, and model choice. Installation is not permission to send mail, sweep history, or enable apply mode. Retain a private nonsecret resume note outside the checkout: revision, selected resource names, private config path, ownership coordination, approvals, verified checkpoints, and next action. Never put tokens or message content in that note.

### 2. Install and verify locally

```sh
git clone https://github.com/noctivityinc/gmail-solicitation-filter.git
cd gmail-solicitation-filter
npm ci
npm test
node bin/gmail-filter.js help
node bin/gmail-filter.js setup
```

`setup` creates private external configuration/state/whitelist locations; it makes no network requests. Default configuration is `$XDG_CONFIG_HOME/gmail-solicitation-filter/config.json`, or `~/.config/gmail-solicitation-filter/config.json`. To select another external absolute path, supply `--config /absolute/private/config.json` consistently to application commands.

Inspect the generated configuration, `config.example.json`, and the [configuration reference](configuration.md) for actual field names. Keep `apply` false. Runtime configuration, OAuth client/token, state, whitelist, and Pub/Sub credential paths must stay **outside this Git checkout**. Never commit real user configuration. Keep directories owner-only and private files owner-readable/writable only.

### 3. Set up your Google project

Follow [docs/google-setup.md](google-setup.md):

1. Enable Gmail and Pub/Sub APIs.
2. Reuse a compatible mailbox grant and matching client when available. Only if a grant is missing, choose Desktop loopback or remote Web HTTPS **before client creation**, prepare the callback and client, then give the mailbox owner the generated sign-in link.
3. Create a topic in the OAuth client's **same project**, grant Google's Gmail publisher topic-level publish permission, and create a pull subscription.
4. Configure separate subscriber ADC credentials with narrow subscription access.
5. Populate the private config using implemented fields and local file paths.

**Important:** External / Testing OAuth refresh tokens with Gmail scopes normally expire after seven days. Production status is not OAuth verification. Personal/internal exceptions may apply, but public source code does not make this a verified multi-user OAuth service. Workspace administrator restrictions still apply. See the guide before planning unattended operation.

### 4. Authorize and establish a dry-run baseline

```sh
node bin/gmail-filter.js doctor
node bin/gmail-filter.js authorize  # Only if a new Gmail grant is needed.
node bin/gmail-filter.js run --dry-run
node bin/gmail-filter.js watch --dry-run
```

`doctor` is a **local** check, not a live IAM, Gmail or proxy test. Before authorization it can report `ready: false` normally; inspect that field, not just the exit status. Without `oauth`, Desktop remains unchanged: printed Google URL and ephemeral `127.0.0.1` callback (local browser or approved SSH forwarding). Optional `oauth.mode: "web"` instead prints a secret, single-use HTTPS start link for the mailbox owner, sets a browser-bound secure cookie, and uses a fixed loopback port behind an approved HTTPS proxy/ngrok endpoint. Follow [Web setup](web-oauth.md) for exact config, prefix-preserving nginx routing, separate temporary-tunnel alternative and inspection/logging safeguards; never repoint an existing production tunnel. Do not paste codes/tokens into chat or log the start link. After consent the command reports the actual Gmail profile email; compare it to the intended mailbox. Authorization alone does not start filtering, watch registration, label changes or a model.

Before `run` or `watch`, complete the guided Jev step. `run` performs one history synchronization. `watch` runs continuously using StreamingPull, daily watch renewal, and periodic reconciliation. Its first baseline does not sweep old Inbox mail. Dry-run avoids Gmail label mutations, **not Gmail reads, watch registration, or Jev requests and costs**. Use `preview` on a local `.eml` for an offline rules-only preview, not a live setup check.

On resume, use the same private config/state, recheck existing processes and the explicit mode, and continue from the first unverified checkpoint. Do not reset state, reauthorize unnecessarily, or create duplicate resources to guess around an interruption.

### 5. Verify before applying

Check the actual authorized mailbox, publisher/subscriber IAM, private persisted baseline, worker mode, watch expiration, and connectivity. Use synthetic tests first. With permission, observe a controlled eligible arrival and confirm no labels change during dry-run. A successful watch's immediate notification or an active service is not evidence that real mail was classified correctly.

There is no claim that your fresh account's OAuth or live routing was already tested by the maintainers. Record exactly what your installation verified; daily renewal must be observed before calling it live-proven.

After explicit approval, stop the dry-run worker and start one apply worker:

```sh
node bin/gmail-filter.js watch --apply
```

Apply adds `Solicitations` and removes `INBOX` on qualifying mail, preserving read/unread state. Dry-run and apply use separate checkpoints: **apply can process mail received since the installation baseline, including mail seen during dry-run**. Approve that pending window before switching. Persistent `apply: true` also enables mutation; prefer leaving it false and using an explicit flag. `--dry-run` overrides both.

For an approved live test, verify exact message labels after routing; do not infer success from the process status. Do not send a test email without permission.

### 6. Continuous hosting and handoff

Only after foreground acceptance, configure an approved host supervisor with the actual absolute executable/config paths, unprivileged identity, ADC/provider environment, explicit mode, restricted logs, and restart policy. There is no assumed built-in service installer. Verify one worker, saved service configuration, restart behavior, and renewal/reconciliation. The host must stay awake and online.

Handoff should state the revision, actual mode/provider, passed tests, unverified live checks, how to inspect private logs, and how to stop the actual installed supervisor. See [operations](operations.md) for failure recovery and uninstall; do not invent service names.
