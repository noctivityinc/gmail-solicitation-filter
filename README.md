# Gmail Solicitation Filter

**Self-hosted, agent-installable Gmail triage. Your project, your credentials, your mailbox.**

Moves high-confidence cold pitches out of the Inbox into `Solicitations`, while preserving read/unread state and applying conservative protections for useful correspondence. Starts in **dry-run**. Optional model classification is off until you choose a provider and consent to sharing message content.

This is source you run, **not a hosted service**. There are no shared OAuth clients or model keys. Gmail delivers the message first; this filter cannot guarantee suppression of phone or desktop notifications.

## Hand this to your agent

Copy this prompt to an agent that can inspect a local checkout and run commands on your chosen host:

```text
Install https://github.com/noctivityinc/gmail-solicitation-filter for me.
Read README.md, COMMANDS.md, SECURITY.md, and docs/ before acting. Inspect
current CLI help and generated configuration; use only commands actually
supported.

For HTTPS/ngrok, follow the preflight in docs/web-oauth.md. Check available
settings yourself or accept a current confirmation from the tunnel operator.
Do not send the mailbox owner to the ngrok dashboard or block on ordinary
metadata retention. Hold real sign-in only for unresolved secret-capture
checks, not synthetic route tests.

Check for an existing compatible Gmail grant for this installation before
setting up a callback. Adding Pub/Sub alone does not require fresh Google consent.
Use my own Google Cloud project, mode-matched OAuth client, mailbox authorization,
and Pub/Sub subscriber identity. If a new grant is needed, choose local Desktop
or remote Web HTTPS mode before client creation; see docs/web-oauth.md for safeguards.
First discover and coordinate any existing
Gmail watch/worker so you do not disrupt another integration. Keep credentials
and runtime files outside the checkout. Ask me for private local file paths,
never passwords, authorization codes, token JSON, or API keys in chat.

Start with provider none and explicit --dry-run. Obtain separate approval for
cloud changes, mailbox reads/watch creation, any external model processing,
continuous hosting, and --apply. Do not send test emails, backfill old mail,
clean up old labels, or replace an existing integration without approval.

Run the synthetic tests and local checks. Distinguish those from real OAuth,
watch renewal, and incoming-mail tests. Before apply, explain the pending
post-installation window and show what was actually verified. Give me a
resume note, how to stop the actual worker, and a scoped rollback/uninstall
plan. Stop and report any missing implementation instead of inventing flags.
```

### What you will need to do personally

- Choose an **always-on Linux host** with Node.js 22 or later. A sleeping laptop will not continuously process mail.
- Create or select your own Google Cloud project and approve its resources, billing requirements, and administrator policies.
- **Before client creation**, choose local **Desktop app** (default loopback) or remote **Web application** (HTTPS/ngrok). A Desktop client cannot be reused for Web; download your own matching JSON privately. See [remote HTTPS setup](docs/web-oauth.md).
- Select the intended Google account in a browser and approve the restricted `gmail.modify` permission. No Gmail password or app password goes to the agent.
- Decide whether to keep classification local (`none`) or approve an optional paid model and its data terms.
- Review dry-run results, then explicitly authorize routing if you want it enabled.

The agent can guide setup, but cannot honestly skip Google consent, organization restrictions, your privacy choices, or a host/browser limitation.

## How it works

```text
Gmail delivery → Google Pub/Sub topic → pull subscription → your worker
                                                         ↓
                                   Gmail history + local protections
                                                         ↓
                             optional consented model classification
                                                         ↓
                                dry-run decision OR Gmail label route
```

A pull subscription requires outbound connectivity only: **no webhook, MX change, public domain, or SMTP gateway**. Optional remote Web OAuth uses a temporary HTTPS authorization route, not a push webhook. Notifications carry mailbox/history metadata; the worker then retrieves mail through your own OAuth grant.

- Exact sender-domain whitelist, reloaded per message.
- Conservative operational/customer/automated-message and verified-relationship protections; a `Re:` subject or forged reply header alone is not a trusted relationship.
- Deterministic pitch classification, with optional model fallback.
- Route at confidence `>= 0.85`; review output at `>= 0.70` and `< 0.85`.
- Review events are **JSON on stdout**, not built-in Slack/email/webhook alerts.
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
2. Choose Desktop loopback or remote Web HTTPS **before client creation**, then configure consent and create the matching OAuth client. Web needs a separate installation-owned Web client in the same project, exact registered HTTPS redirect and a trusted prefix-only route; see [Web setup](docs/web-oauth.md).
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

`run` performs one history synchronization. `watch` runs continuously using StreamingPull, daily watch renewal, and periodic reconciliation. Its first baseline does not sweep old Inbox mail. Dry-run avoids Gmail label mutations, **not Gmail reads, watch registration, or optional model costs**.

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

## Optional models and costs

Default: `model.provider: none`. Optional providers are `jev` (TypeSafe SystemOne, `JEV_API_KEY`) and `openai` (OpenAI chat completions, `OPENAI_API_KEY`). Enabling either requires explicit configuration and `model.consent: true`.

For OpenAI, explicitly change `model.keyEnv` to `OPENAI_API_KEY` and choose a compatible chat model; the generated config otherwise retains Jev defaults. See the [configuration reference](docs/configuration.md) for exact fields and fixed provider endpoints.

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
