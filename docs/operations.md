# Operating the filter

Application syntax is defined in [COMMANDS.md](../COMMANDS.md). The commands below run from the repository root on Linux with Node.js 22 or later. Substitute the private absolute configuration path used by `setup` when it differs from the default; append `--config /absolute/private/config.json` consistently.

## Dry-run and apply are separate operating modes

```sh
# Local checks; no Gmail or model requests.
node bin/gmail-filter.js doctor

# One live Gmail history synchronization, no label mutations.
node bin/gmail-filter.js run --dry-run

# Continuous listener, with live Gmail reads but no label mutations.
node bin/gmail-filter.js watch --dry-run
```

Dry-run may still use paid model inference if a provider and consent have been configured. It is not an offline test. A first synchronization establishes a baseline instead of scanning old mail.

After reviewing results and obtaining explicit permission for routing:

```sh
node bin/gmail-filter.js watch --apply
```

`--apply` or persistent configuration `apply: true` enables label changes. `--dry-run` overrides either. Prefer the explicit flag and leave persistent `apply` false so an ordinary restart cannot silently enable mutations. Stop the dry-run worker before starting apply; do not run parallel workers over one mailbox/state directory.

Dry-run and apply have separate checkpoints, so previewing does not consume apply work. Consequently, switching to apply can process eligible messages received since the installation baseline, including ones seen during dry-run. Review that pending window with the user before enabling apply; do not describe apply as affecting only messages arriving after the flag change.

## What a decision does

- An exact sender-domain exemption bypasses solicitation routing.
- Conservative operational/customer/automated and verified-relationship protections can keep useful mail in the Inbox.
- High-confidence solicitation decisions (score at least `0.85`, including qualifying deterministic matches) can add `Solicitations` and remove `INBOX` in apply mode.
- Scores at least `0.70` and below `0.85` are review decisions written as JSON to stdout; they do not remove mail from the Inbox.
- The app preserves read/unread state. It is not intended to send or delete email or to change Gmail Spam rules.

Optional [Slack review alerts](terminal-setup.md#slack-review-alerts) post the score and Gmail message ID during apply only. A bounded ledger retains up to 10,000 confirmed posts to suppress ordinary replays; it is not exactly-once if Slack accepts a request before the local write. Slack errors emit a sanitized failure notice and do not hold up Gmail; failed posts are not queued for retry. Stdout is not proof of Slack delivery. Email, SMS, webhook and digest delivery are not built in.

### Slack review alerts

An existing install can use `npm run setup -- --slack-only` in a private terminal, or keep using the `npm run slack:setup` command:

```sh
npm run slack:setup -- --config /absolute/private/config.json --channel CHANNEL_ID --send-test
```

Run only after approval for a synthetic test in that channel. `--config` is optional for the default path. Run from the worker's environment with `HERMES_HOME` set to the same agent profile already connected to Slack; this invokes `hermes send` using that profile. No separate Slack app, token, or token file is needed. The existing Slack connection must have permission to post to the exact channel. If a previous version set a token file for the same channel, this command replaces that config reference after a successful test, without deleting the old file. Both commands leave Gmail, Pub/Sub and Jev config unchanged; neither starts or restarts a worker. An explicitly supplied `--token-file` remains supported for non-agent deployments only.

## Sender-domain whitelist

```sh
node bin/gmail-filter.js whitelist list
node bin/gmail-filter.js whitelist add example.com
node bin/gmail-filter.js whitelist remove example.com
```

`example.com` is a placeholder: add only a user-approved real domain. The persistent file is updated atomically with a lock and reloaded per message. Whitelist entries are exact parsed From domains, case-insensitive; they do not implicitly cover subdomains, display names, Reply-To addresses, or lookalike suffixes. Do not use wildcard exemptions. An exemption is not sender authentication.

Adding a domain changes future classification; it does **not** undo previous labels. This portable CLI does not document or expose a bulk whitelist cleanup command. Do not copy an unrelated deployment's cleanup script or invent `cleanup`/`backfill` flags. If the user wants historical cleanup, stop and scope a separate reviewed operation: inspect exact targets, preview, obtain approval, remove only the intended label, preserve all other labels/read state, and verify each target. Removing `Solicitations` does not itself restore `INBOX`.

## Watch, history, retries, and gaps

Gmail push notifications are change signals, not an authoritative per-message queue. Pub/Sub can redeliver; notifications can arrive out of order, be delayed, or be dropped. The worker must reconcile from its persisted Gmail history cursor, paginate results, deduplicate message work, and acknowledge only successfully handled work. Transient Gmail, model, configuration, or storage failures must not silently advance the checkpoint.

The `watch` process combines StreamingPull, daily Gmail watch renewal, and periodic history reconciliation. Keep the host awake and continuously connected to Google's APIs and, if enabled, the model provider. Watch renewal needs a valid mailbox token, not merely functioning Pub/Sub credentials. Monitor reported errors and the saved watch expiration. Google requires renewal at least every seven days and recommends daily renewal. A notification immediately after watch registration proves neither correct classification nor correct label mutation.

The app does not offer a general historical backfill mode. On an expired Gmail history cursor (HTTP 404), its bounded recovery considers Inbox messages delivered after the persisted initial installation start time rather than old Inbox mail. This is not a complete historical full sync and cannot recover messages that no longer match that bounded Inbox query. Tell the user about the gap; do not silently expand it into a mailbox-wide scan. Reinitializing state changes the baseline and can create a coverage gap; do not delete state as a routine fix.

**Known capacity/cost limitation:** each mode retains only the latest **10,000 processed IDs**, while reconciliation lists all Inbox messages received since the unchanged installation baseline. If more than 10,000 eligible post-baseline messages remain in the Inbox (including keep/review decisions and dry-run would-route decisions), older IDs fall out of deduplication and can be classified again on later reconciliation passes. This can produce repeated output, extra Gmail relationship lookups, and repeated paid model calls; at sustained volume it can repeatedly churn through the retained Inbox. Idempotent label mutations do not prevent these read/inference costs. Monitor retained post-baseline Inbox volume and provider usage before unattended deployment. This is a documented nonblocking limitation, not a redesigned queue or a recommendation to reset the baseline.

Keep private backups of configuration and state before upgrades. Do not casually edit history IDs, clear deduplication records, reuse one mailbox's state for another, or reset the initial start time. After an outage, check whether Pub/Sub retention and Gmail history still cover the outage before claiming all mail was handled. This is a best-effort filter, not a zero-loss delivery guarantee.

## Unattended startup

The supported foreground worker is `node bin/gmail-filter.js watch` with an explicit mode and absolute configuration path. No service installation is implied by running `setup`. Do not invent `install-service`, Docker, launchd, Windows, or hosted-worker commands.

After the foreground dry run passes, use the host's supported process supervisor if the user approves continuous operation. A Linux systemd deployment must specify the real unprivileged user, absolute Node executable and repository/config paths, selected mode, working directory, secure provider credential injection if used, ADC environment/home, restart-on-failure policy, and restrictive file/log access. A user service requires the host's supported persistence/linger setup if it must survive logout. Do not copy a service file containing another installation's paths or enable a privileged system service without approval.

Before declaring service deployment complete, read back its exact definition and effective mode, check startup logs without secrets, verify a single worker, test restart, and observe renewal/reconciliation behavior. Avoid setting a service active before confirming model consent and apply mode. The host must stay on; a sleeping laptop is not an unattended mail server.

## Authorization and reauthorization

Choose [Desktop loopback or remote HTTPS Web mode](google-setup.md#2-choose-authorization-mode-then-configure-google-auth-platform) before creating the client. Existing configs default to Desktop. [Web setup](web-oauth.md) documents the exact HTTPS redirect, fixed loopback port, prefix-preserving nginx route and separate temporary ngrok alternative. Never repoint an existing production tunnel. Disable inspection/capture and access/query logs before sharing the secret start capability privately. The start link must be opened in the same browser that completes consent.

`authorize` changes only the private mailbox token, after a Gmail profile read reports the actual email; it does not start a worker, register a watch, send email, mutate labels or call a model. Check the reported mailbox. Stop only this installation's worker during credential migration/reauthorization, preserve its private state, and restart only in its approved mode. Do not reuse tokens across Desktop/Web clients. Per-token `.authorize.lock` excludes other authorizers, not already running refreshers. Ordinary timeout/failure tears down the listener and releases the lock. A crash/forced exit can leave a stale lock: verify no process owns that exact token target before removal. Do not reset state or broaden scopes to solve an OAuth error.

Both `run` and `watch` renew the exact saved refresh token with the configured OAuth client at startup. They check the renewed bearer's scope (`gmail.modify` only), including a Google token-info lookup if the refresh response omits scope, and use that bearer for the Gmail profile check. A missing `scope` field in the saved file is not an error. If configured, `expectedMailbox` must match before a baseline can be created or reused. Setup verification is read-only on existing token files. During an active worker session, later scope-checked renewals may update the private bearer cache without replacing the selected refresh token or a grant saved by another authorizer.

## Troubleshooting

- **Local doctor passes, live operation fails:** doctor checks local configuration, permissions, and credential presence, not the actual Gmail grant, cloud IAM, or provider account.
- **OAuth unverified / test-user error:** check the selected project/client, consent audience, test-user list, and organization restrictions. Do not blindly bypass a warning.
- **`invalid_grant` after about a week:** External / Testing refresh-token expiry is a likely cause. Review [Google setup](google-setup.md) and reauthorize in the configured mode; do not loop authorization or log the token.
- **Web start/callback fails:** check the exact registered URI in freshly downloaded Web JSON, configured port, literal upstream Host, preserved prefix, same browser cookie and three-minute deadline. Review logging privately; never enable request dumps. A consumed link, denial or timeout needs a fresh `authorize` attempt. Doctor does not test the proxy. If a safe prefix route is impossible, use a separate temporary tunnel rather than moving production.
- **Gmail watch fails:** verify the topic belongs to the OAuth client's project and Google's publisher has topic-level Publisher. Check domain-restricted sharing with an administrator.
- **Pub/Sub permission denied:** check ADC for the service's actual OS user and worker identity. The Gmail publisher permission does not grant subscriber access.
- **No messages processed:** confirm a single owner, correct mailbox/topic/subscription, nonexpired watch, and real eligible arrivals after baseline. No historical sweep on first run is intentional. Do not send a test email without permission.
- **Repeated failures or backlog:** stop apply if misrouting is possible, preserve state, inspect sanitized errors, and fix the underlying failure. Do not acknowledge/drop work or broaden recovery to silence an error.
- **Whitelist config/lock error:** preserve the file; confirm no writer is active before investigating a stale lock. Do not replace a malformed or unreadable whitelist with an empty one.
- **Unexpected classification:** inspect the exact message privately, identify the exemption/protection/deterministic/model branch, and review the configured policy. Do not lower thresholds across the mailbox to fix a single missed pitch.

## Stop, rollback, and uninstall

1. Stop only this installation's foreground process or approved supervisor. Verify its process is gone and no supervisor restarts it.
2. Preserve private state and a minimal routing audit before changing versions. Roll back to a reviewed revision using the same private configuration, then test dry-run before re-enabling apply. Inspect state compatibility; do not run an older writer against incompatible state.
3. Stopping the worker does not reverse label changes. For a false positive, use Gmail to remove `Solicitations` and restore Inbox only if that exact message should be there. Bulk restoration is separate, explicitly approved work based on verified IDs and original labels, not a blanket query.
4. For uninstall, ask whether the mailbox watch is exclusively owned by this installation. The portable CLI does not expose a stop-watch command; if needed, use Google's documented [`users.stop`](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/stop) through an approved authenticated tool. Never call it on a shared/coordinated watch without its owner's consent. Otherwise the unused watch eventually expires if no owner renews it.
5. Revoke this app's Google account access and remove its OAuth client only if no other installation uses it. Revoke/delete dedicated model or service-account keys and dedicated IAM bindings as appropriate. Local deletion alone does not revoke grants.
6. Delete only cloud topics/subscriptions, services, files, and private backups confirmed to be dedicated to this installation. Never delete a shared project, shared ADC, global Google CLI configuration, or unrelated mailbox labels. Request a data-retention decision before deleting state/logs.
7. Confirm the worker remains stopped, automatic startup is disabled, intended grants/resources are removed, and unrelated integrations still work. Gmail labels already applied remain until separately changed.
