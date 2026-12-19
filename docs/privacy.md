# Privacy, credentials, and model consent

## Data flow

1. Gmail delivers mail normally. This is **post-delivery filtering**, not an SMTP gateway. It cannot guarantee that a phone or desktop notification is suppressed.
2. Gmail publishes mailbox-change metadata to your Google Cloud Pub/Sub topic. Notifications identify the mailbox and a history cursor; they are not the message body or the classification result.
3. Your worker pulls notifications with its own cloud credentials and retrieves relevant messages/history through your mailbox OAuth grant.
4. The local classifier checks exact-domain exemptions and conservative protections. If explicitly configured and consented, an external model can receive sender, subject, and a truncated message body.
5. Dry-run reports decisions without changing Gmail labels. Apply can add the configured solicitation label and remove `INBOX`; read/unread state is preserved. Review decisions are JSON on stdout, not delivered to a chat service.

Inspect the configuration and current implementation before deployment. State, logs, notification metadata, and backups can still contain sensitive identifiers even when they do not contain full bodies. Protect them as mailbox data. No attachments are intentionally sent to the model; body text can itself contain secrets, personal information, quoted messages, or regulated data. Truncation is not anonymization or redaction.

## Model choices

The default provider is **`none`**: deterministic local classification without external model requests. This is a useful privacy-first starting point, but may miss subtle pitches. Do not imply that it has the same coverage as model-assisted classification.

Optional providers supported by the application contract:

- **`jev`** — TypeSafe SystemOne, using the user's `JEV_API_KEY`.
- **`openai`** — OpenAI chat completions, using the user's `OPENAI_API_KEY` and configured model.

Enabling a provider requires `model.consent: true` as well as explicit provider configuration. Set `model.keyEnv` to the correct variable name and choose the provider's compatible model; changing only the provider leaves Jev defaults in generated config. See [configuration](configuration.md) for fixed endpoints and exact disclosure limits. Obtain informed approval **before changing either setting**. Confirm the exact endpoint, model, fields transmitted, retention/training policy, data residency, account terms, organization approval, and budget. Do not assume a provider's consumer-chat policy applies to its API, or promise zero retention or no training without verifying the user's current contractual terms. There are no bundled or shared model credentials.

Provider requests may incur usage charges. Gmail/Google Cloud, Pub/Sub, host, storage, and networking costs are separate. Set budget alerts and applicable provider usage caps; a cloud budget alert is generally not a hard spending limit. No fixed monthly cost or free-tier guarantee is made here. Model errors and network failures must not be interpreted as permission to classify all remaining mail as solicitation.

## Consent boundaries

Agree separately to:

- Creation or reuse of cloud resources and IAM changes.
- Mailbox access using a restricted OAuth scope.
- Coordination/replacement of an existing Gmail watch.
- Reading real messages in a dry run. **Dry-run does not mean offline or private from the model.** With model mode enabled, it can still send content and spend money.
- Continuous operation, its external API calls, and its private logs/state.
- Gmail label mutations through `--apply` or persistent `apply: true`.
- Optional third-party model processing.
- Any historical message inspection, replay, restoration, or cleanup outside routine new-mail handling.

A request to install is not blanket approval to send test emails, replay a mailbox, delete messages, or enable a paid model. Use synthetic fixtures for initial tests. Request specific permission before a controlled real-mail acceptance test.

## Store secrets locally, not in conversations

Use private files outside the Git checkout or an approved secret manager. Keep private directories owner-only (typically `0700`) and secret/config/state files owner-readable/writable only (typically `0600`). The app rejects repository-contained runtime paths; this is a safeguard, not a substitute for reviewing files before publication.

Never place credentials in an issue, pull request, README, screenshot, example fixture, chat prompt, debug transcript, or shell command argument. In particular, do not ask the user to paste a Google password, OAuth code, refresh/access token, ADC JSON, service-account private key, or model API key into chat. Have the user download their chosen Desktop or Web client JSON to a private local path and enter provider credentials through a local secret workflow. For an agent installation, ask for the **path**, not the contents.

The Desktop OAuth client identifier is not a confidential client secret in the security model, but use your own client, keep its downloaded JSON local, and never mistake it for a mailbox authorization token. Refresh tokens, ADC credentials, and model keys confer access and require stronger protection.

Run as a dedicated unprivileged user when practical. Protect the host with updates, encrypted storage/backups where appropriate, and restricted administrative access. Logs containing message IDs or decisions should have a deliberate retention policy; do not forward them to a shared log sink without approval. Do not enable HTTP request/response dumps on production mail.

## Optional remote HTTPS authorization

[Web HTTPS/ngrok mode](web-oauth.md) uses a separate installation-owned Web client and a temporary loopback authorization listener behind a trusted HTTPS proxy. Client creation is not user consent. The unchanged `gmail.modify` grant is checked before a consented Gmail profile read reports the actual authorized email; no extra identity scope or message reads are needed by `authorize`. It does not start a watch, send email, change labels or invoke a model. Tokens are private atomic external files, not browser responses. Auth state and PKCE remain in process memory; the listener closes on completion/failure/timeout.

The printed HTTPS start URL is a secret one-use capability for the intended owner, not a public login page. Deliver it privately without link previews or terminal/stdout capture. ngrok/TLS proxies can see browser callback codes and cookie/URL metadata. Follow the [Web OAuth secret-capture preflight](web-oauth.md#5-preflight-check-secret-capture-then-authorize): local inspection and cloud Full Capture off, with no secret-bearing logging or exports for the auth route. Ordinary ngrok metadata retention is not a setup blocker. Browser history/extensions can also retain sensitive URLs. Obtain consent for the selected provider and policy; no claim of zero leakage is made. The guide includes prefix-only routing and a separate temporary endpoint when the existing server cannot route safely; never repoint production. A leaked bootstrap link can let another browser claim the attempt, so discard it and start fresh if exposure is suspected.

## What this app does not promise

This is not a spam/malware scanner, authentication verifier, guaranteed classifier, legal compliance product, Gmail notification suppressor, or managed hosted service. Sender-domain exemptions inspect the parsed `From` address; they do **not** prove SPF/DKIM/DMARC authenticity. Gmail's own Spam/Trash handling remains separate. Relationship checks are safeguards, not proof that a message is useful or its sender trustworthy. Review false positives before apply mode.

MIT is a software license, not approval to share mailbox data. You remain responsible for Google's API Services User Data Policy, Workspace requirements, and the model provider's terms. Public source availability does not grant the maintainers access to your mailbox or make your deployment Google-verified.
