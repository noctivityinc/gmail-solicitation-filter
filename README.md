# Gmail Solicitation Filter

**Self-hosted, agent-installable Gmail triage. Your project, your credentials, your mailbox.**

Uses **Jev (TypeSafe SystemOne)** to score mail that isn't resolved by local protections or deterministic rules. Moves high-confidence pitches to `Solicitations` when explicitly enabled, preserving read/unread state. Starts in **dry-run**; setup is not complete until Jev can score and the owner has approved sending the documented fields to it.

This is source you run, **not a hosted service**. There are no shared OAuth clients or model keys. Gmail delivers the message first; this filter cannot guarantee suppression of phone or desktop notifications.

## Quick start for installing agents

**Run this on the installation host** (substitute the actual project ID and mailbox):

```sh
npm ci
npm run setup:guided -- --project PROJECT_ID --mailbox owner@example.com
```

The command creates missing private local config and prints the next commands and links as a numbered plan. Rerun it to resume. For a non-default private config or existing topic/subscription IDs, pass `--config`, `--topic`, and `--subscription` consistently. Do not pass the sample values literally.

For provisioning from the VM, **Google Cloud CLI (`gcloud`) is a setup dependency**. Step 1 checks that it runs, that a provisioning identity is signed in, and whether the selected project is readable. If it is missing, install the [official Google Cloud CLI](https://docs.cloud.google.com/sdk/docs/install) on the VM and rerun. The script does not silently install system software. The Gmail worker does not need `gcloud` if Cloud resources and runtime credentials are already configured.

**The mailbox owner's job: confirm the mailbox, approve any needed Google Cloud changes, and open a private Google sign-in link if a new grant is needed.** The agent owns the setup and verification. Do not make the mailbox owner relay questions between agents or run commands you can run yourself.

1. **Check what's already set up.** Inspect the current checkout, private config, authorized Google integration, and any existing Gmail watch. If this installation has a usable grant for this mailbox and the matching client, reuse it. Don't redo consent or set up ngrok just to add Pub/Sub. Resume from the first missing step; don't ask the user to recreate resources or supply credentials you already have authorized access to.
2. **Set up Google Cloud using existing access.** In the OAuth client's project, enable Gmail and Pub/Sub as needed. Reuse or provision the topic, pull subscription, and narrowly scoped IAM using the [Google setup commands](docs/google-setup.md#3-create-a-topic-and-a-pull-subscription). Request approval for the scoped changes, then do the work yourself. If you're missing permission, name the exact blocked action and who can approve it. A pull subscription doesn't need a public callback or webhook.
3. **If Gmail needs a new grant, give the owner one private sign-in link.** The agent prepares the OAuth client and callback **before** handing off the link. Use Desktop if the browser can reach the loopback listener; otherwise use Web OAuth on an [approved HTTPS route](docs/web-oauth.md). Don't lead with ngrok. If no safe route is available, state the one specific blocker and the shortest supported alternative. Never ask for OAuth codes, tokens, or passwords in chat.
4. **Connect Jev and verify in dry-run.** Use the installation's approved private credential intake if a Jev key is missing. Record permission for Jev to score mail and exercise the synthetic scoring check. Coordinate any existing watch before registering one. Don't enable continuous operation, email moves, historical cleanup, or test sends without separate approval.

For the commands, start at [Installation](#installation). Use [Google setup](docs/google-setup.md) for project and IAM details. Open the HTTPS guide only if you actually need Web OAuth.

**No Cloud login on the agent host?** Use the [browser-first Cloud access handoff](docs/google-setup.md#cloud-access-handoff-no-ssh-required). Cloud project access and Gmail consent are different. Do not default to SSH, tmux, or a `gcloud` verification-code relay for a user who asked for browser-only setup.

**When the agent needs project access, run the plan's `cloudAccessCommand`.** Supply the identity the agent can actually use as `--provisioner` (not the mailbox owner's email). Send the administrator the generated **Gmail API**, **Pub/Sub API**, and **Project IAM** Console links and instructions. They click **Enable** where needed and **Grant access** to that identity. The agent then runs the printed `afterConsoleGrantCommand` to provision resources. No Cloud Shell, SSH, or pasted codes are needed for this route. Cloud Shell is optional and does not grant access to the agent.

**Run the action printed for each step:**

1. **Cloud:** `--provision --subscriber TYPE:EMAIL` uses an already authorized `gcloud` identity to enable the APIs, create or reuse the topic and pull subscription, grant narrow IAM, and save the resource IDs. It makes real Google Cloud changes: run only after approval. The subscriber must already exist and match the worker's ADC/key. If provisioning was done in the Console or Cloud Shell, use the printed `--use-existing` command on the worker host instead; it saves the IDs without making Cloud changes.
2. **Gmail:** Skip fresh consent if a compatible grant exists. Otherwise the guided default is `--browser remote`: a click-only Web OAuth link. Even if a Desktop client is already present, the wizard will not print or launch Desktop authorization in this mode. Use the OAuth Clients Console link to create a **Web application** client, with the exact callback from an approved HTTPS route, then follow the [Web OAuth setup guide](docs/web-oauth.md). Verify the callback and launch the printed `--authorize` only when the owner is ready. Send only the private start link, not a command. Use `--browser local` only when the owner's browser runs on the installation host; use `--browser ssh` only if they explicitly choose forwarding. Do not bypass the guided check using the lower-level CLI. If no approved HTTPS route is available, report that blocker rather than substituting an SSH task.
3. **Jev and verification:** Use `--enable-jev` after model-processing approval. It uses the worker's `JEV_API_KEY` or a mode-`0600` external file (`--jev-key-file`) and checks Jev with fictional mail before saving activation. On an existing install, keep the Google and Pub/Sub settings and resume here. `--verify` checks Jev, Gmail mailbox identity and Pub/Sub consume permission. It does not create a watch or prove watch delivery. Then use the printed dry-run commands after watch-owner coordination and approval. Setup never starts filtering or enables email moves.

**Prompt to give your agent:** “Pull the latest `main`, reread the README’s Quick start, and resume from the first missing step. Do the setup with your existing authorized access. Bring me in only for a specific permission, a Google sign-in link, or an approval.”

## How it works

```text
Gmail delivery → Google Pub/Sub topic → pull subscription → your worker
                                                         ↓
                                   Gmail history + local protections
                                                         ↓
                             Jev scoring for unresolved mail
                                                         ↓
                                dry-run decision OR Gmail label route
```

A pull subscription requires outbound connectivity only: **no webhook, MX change, public domain, or SMTP gateway**. Optional remote Web OAuth uses a temporary HTTPS authorization route, not a push webhook. Notifications carry mailbox/history metadata; the worker then retrieves mail through your own OAuth grant.

- Exact sender-domain whitelist, reloaded per message.
- Conservative operational/customer/automated-message and verified-relationship protections; a `Re:` subject or forged reply header alone is not a trusted relationship.
- Deterministic safety and pitch checks, with required Jev scoring for unresolved mail.
- Route at confidence `>= 0.85`; review output at `>= 0.70` and `< 0.85`.
- Review events appear as JSON on stdout. [Optional Slack alerts](docs/operations.md#slack-review-alerts) can be added to an existing install without repeating Gmail, Pub/Sub, or Jev setup.
- Daily watch renewal, periodic history reconciliation, persistent state, and retry behavior in the worker.
- No general historical backfill command; first synchronization records a baseline.

False positives and missed pitches are possible. This is not a spam/malware scanner or sender-authentication system.

## Installation

The [command contract](COMMANDS.md) and current CLI help are authoritative for supported syntax. Follow [Google setup](docs/google-setup.md) for cloud/OAuth details and [privacy](docs/privacy.md) before using real mail.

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

Inspect the generated configuration, `config.example.json`, and the [configuration reference](docs/configuration.md) for actual field names. Keep `apply` false. Runtime configuration, OAuth client/token, state, whitelist, and Pub/Sub credential paths must stay **outside this Git checkout**. Never commit real user configuration. Keep directories owner-only and private files owner-readable/writable only.

### 3. Set up your Google project

Follow [docs/google-setup.md](docs/google-setup.md):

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

`doctor` is a **local** check, not a live IAM, Gmail or proxy test. Before authorization it can report `ready: false` normally; inspect that field, not just the exit status. Without `oauth`, Desktop remains unchanged: printed Google URL and ephemeral `127.0.0.1` callback (local browser or approved SSH forwarding). Optional `oauth.mode: "web"` instead prints a secret, single-use HTTPS start link for the mailbox owner, sets a browser-bound secure cookie, and uses a fixed loopback port behind an approved HTTPS proxy/ngrok endpoint. Follow [Web setup](docs/web-oauth.md) for exact config, prefix-preserving nginx routing, separate temporary-tunnel alternative and inspection/logging safeguards; never repoint an existing production tunnel. Do not paste codes/tokens into chat or log the start link. After consent the command reports the actual Gmail profile email; compare it to the intended mailbox. Authorization alone does not start filtering, watch registration, label changes or a model.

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

Handoff should state the revision, actual mode/provider, passed tests, unverified live checks, how to inspect private logs, and how to stop the actual installed supervisor. See [operations](docs/operations.md) for failure recovery and uninstall; do not invent service names.

## Whitelist management

```sh
node bin/gmail-filter.js whitelist list
node bin/gmail-filter.js whitelist add example.com
node bin/gmail-filter.js whitelist remove example.com
```

Use only user-approved domains, not the placeholder. Matching uses the parsed From domain, not display name or Reply-To; subdomains are separate. This is not SPF/DKIM verification.

Exemptions affect classification going forward. They **do not restore old mail**. There is no supported bulk whitelist-cleanup command in this portable interface; any historical cleanup/restoration needs a separate reviewed, approved operation. Removing a solicitation label is not the same as restoring Inbox.

## Jev and costs

Jev (TypeSafe SystemOne) is required for live mailbox filtering. A fresh install selects `jev` with consent still pending. Earlier `none` or `openai` configurations load for migration, but cannot run a worker. The guided Jev step upgrades only the model settings. See [configuration](docs/configuration.md#connect-jev-after-approval).

Model requests disclose sender, subject, and a truncated body; attachments are not intentionally sent, but quoted text and secrets can still be in the body. Review the exact configured endpoint/model and current provider data terms. There are no shared keys, free inference promises, fixed cost estimates, or default third-party alert delivery. Google Cloud, hosting, and provider usage can incur separate charges. See [privacy](docs/privacy.md).

## Limits and recovery

- Post-delivery, best-effort classification; no guarantee of instant routing or notification suppression.
- Google push can be delayed/dropped; Pub/Sub can redeliver. History reconciliation and retries matter.
- Expired-history recovery is limited to Inbox mail delivered after the persisted initial start time. It is not complete historical synchronization and cannot recover everything after a long outage.
- Stop only this worker; do not stop another integration's Gmail watch or delete shared cloud/ADC resources.
- Stopping or uninstalling does not undo labels already applied. Review exact IDs before restoration; never bulk-add Inbox by assumption.
- This repository's tests use synthetic data/fake transports; they do not establish live Gmail authorization, provider accuracy, or your environment's service persistence.

## Further reading

- [Application commands](COMMANDS.md)
- [Google Cloud, OAuth, and Pub/Sub setup](docs/google-setup.md)
- [Remote HTTPS/ngrok Web OAuth](docs/web-oauth.md)
- [Operations, recovery, rollback, and uninstall](docs/operations.md)
- [Privacy and model consent](docs/privacy.md)
- [Security reporting](SECURITY.md)

## License

MIT. Review the repository's `LICENSE` for terms. The software license does not replace Google's API policies, OAuth verification requirements, organization approvals, or a model provider's data-processing terms.
