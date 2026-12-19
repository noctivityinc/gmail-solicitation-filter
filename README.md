# Gmail Solicitation Filter

**Agent handoff:** Clone or pull this repo on the Linux VM, run `npm ci`, then give the owner one command to run in the repo over a private SSH terminal: `npm run setup`.

**Self-hosted, agent-installable Gmail triage. Your project, your credentials, your mailbox.**

Uses **Jev (TypeSafe SystemOne)** to score mail that isn't resolved by local protections or deterministic rules. Moves high-confidence pitches to `Solicitations` when explicitly enabled, preserving read/unread state. Starts in **dry-run**; setup is not complete until Jev can score and the owner has approved sending the documented fields to it.

This is source you run, **not a hosted service**. There are no shared OAuth clients or model keys. Gmail delivers the message first; this filter cannot guarantee suppression of phone or desktop notifications.

## Quick start

On the Linux VM, the installer checks existing Google and Jev access and resumes without restarting work. Use the terminal privately: the installer may show a short-lived Google consent link and accept a hidden Jev key. No watch, worker or mailbox changes are started by setup. If fresh Gmail access is needed, use an approved HTTPS route; Gmail consent never uses SSH forwarding or a pasted code.

When it reports **Ready for dry-run**, coordinate Gmail watch ownership and follow the [terminal setup and operations guide](docs/terminal-setup.md) before starting a worker. That guide covers preflight, OAuth and IAM recovery, and the separate non-interactive commands.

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
- Review events are JSON on stdout. Optional Slack alerts post only the **70%–under-85%** review band during apply, never in dry-run.
- Daily watch renewal, periodic history reconciliation, persistent state, and retry behavior in the worker.
- No general historical backfill command; first synchronization records a baseline.

False positives and missed pitches are possible. This is not a spam/malware scanner or sender-authentication system.

## Whitelist management

```sh
node bin/gmail-filter.js whitelist list
node bin/gmail-filter.js whitelist add example.com
node bin/gmail-filter.js whitelist remove example.com
```

Use only user-approved domains, not the placeholder. Matching uses the parsed From domain, not display name or Reply-To; subdomains are separate. This is not SPF/DKIM verification.

Exemptions affect classification going forward. They **do not restore old mail**. There is no supported bulk whitelist-cleanup command in this portable interface; any historical cleanup/restoration needs a separate reviewed, approved operation. Removing a solicitation label is not the same as restoring Inbox.

## Jev and costs

Jev (TypeSafe SystemOne) is required for live mailbox filtering. A fresh install selects `jev` with consent still pending. Earlier `none` or `openai` configurations load for migration, but cannot run a worker. The terminal installer upgrades only the model settings for Jev. See [configuration](docs/configuration.md#connect-jev-after-approval).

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