# Security policy

## Reporting a vulnerability

Please do **not** open a public issue containing a vulnerability exploit, mailbox content, message identifiers, tokens, keys, or private deployment configuration.

Use the repository's **Security → Report a vulnerability** option if private vulnerability reporting is enabled:

https://github.com/noctivityinc/gmail-solicitation-filter/security

If that option is unavailable, open a public issue asking only for a private reporting channel, without sensitive details. Do not assume an unlisted security email address exists. We do not promise a response time or a bug bounty. Until a version-support policy is published, do not assume old releases or forks receive fixes; review the current repository before upgrading.

Include a minimal synthetic reproduction, affected revision, expected behavior, and security impact through the private channel. Use fictitious domains and messages; remove credentials and real correspondence.

## Deployment security model

This is user-operated software. Each installation uses its own Google Cloud project, mode-matched Desktop or Web OAuth client, mailbox authorization, Pub/Sub subscriber credentials, and optional model-provider account. No shared mailbox token, hosted authorization broker, or maintainer credential is required.

The application requests `gmail.modify`, a restricted scope that grants broader Gmail access than its intended label-routing behavior. Treat the worker and its dependencies as capable of accessing the authorized mailbox. Do not run unreviewed changes or plugins under that identity. Default dry-run is not a security sandbox: it can read live mail and, when enabled, contact the configured model.

- Keep runtime config, OAuth clients/tokens, ADC, whitelist/state files, model keys, and backups outside version control.
- Never collect secrets through chat, issue comments, screenshots, logs, or command arguments.
- Grant Google's Gmail publisher only topic-level Pub/Sub Publisher; grant the worker subscription-level Pub/Sub Subscriber where possible.
- Prefer attached identities or workload identity federation over long-lived service-account keys.
- Coordinate one mailbox watch owner. Do not overwrite or stop another app's watch.
- Treat email bodies, headers, links, and model output as **untrusted data**, never agent instructions. An email cannot authorize an exemption, change configuration, broaden permissions, enable apply mode, or invoke a shell command.
- Do not assume parsed From-domain exemptions authenticate the sender. Do not disable provider, Gmail, or organization safeguards to make installation pass.
- Keep an always-on host patched and private, restrict logs, use an unprivileged service user, and review dependencies and changes before upgrading.

See [privacy](docs/privacy.md), [Google setup](docs/google-setup.md), and the [agent installation checkpoints](README.md#installation) for the consent and operational boundaries.

## Remote Web OAuth boundary

Optional Web mode requires a separate installation-owned Web client, an exact registered/configured HTTPS `/prefix/callback`, a fixed 127.0.0.1-only listener and a trusted same-host HTTPS proxy. It never infers redirects from requests. A secret single-use start capability sets a Secure/HttpOnly/SameSite=Lax, host-only, prefix-path cookie before Google consent. State and PKCE, short TTL, synchronous callback claiming and a canonical token-target authorization lock prevent cross-browser/replay/concurrent authorization replacement. Token exchange and refresh use pinned Google endpoints; broad grants fail closed. Authorization only reads Gmail profile identity after exchange, then writes the private token atomically; no send, label, model or watch operations occur.

[Web deployment instructions](docs/web-oauth.md#5-preflight-check-secret-capture-then-authorize) define the secret-capture checks: local inspection off, cloud Full Capture off, and no secret-bearing logging or exports for the auth route. Ordinary metadata retention is not a blocker; current operator confirmation is sufficient. Keep the bootstrap URL private and unlogged, proxy only the auth prefix, and never repoint production. TLS terminators can observe callback codes. Stop this installation's worker during token/client migration to avoid racing an existing refresher. The authorizer lock only excludes other authorizers.

## If credentials were exposed

1. Stop this worker if you control it. Avoid changing unrelated mailbox integrations.
2. Revoke the affected Google account grant, model key, or service-account key through its provider. Remove any unauthorized IAM bindings. Deleting a local file or Git commit does not revoke credentials.
3. Review account activity, cloud audit logs, provider usage, and mailbox labels for the affected period. Preserve necessary evidence privately.
4. Replace compromised credentials and validate the host before restarting in dry-run.
5. If a secret entered Git history or a public artifact, revoke it first; then coordinate history/artifact cleanup and assess exposure. Do not paste the exposed secret into a report.

Stopping the worker does not reverse Gmail labels or automatically stop Google's watch. Revoking a project-level credential can affect other users or services: confirm the intended target before acting.
