# Google setup: your project, your mailbox

This is a self-hosted installation, not a hosted OAuth service. You own the Google Cloud project, OAuth client, mailbox grant, Pub/Sub resources, worker credentials, and model account. Do not use credentials from another installation.

Read [privacy and security](privacy.md) before authorization. Follow the repository's [command reference](../COMMANDS.md) for application commands; the Google CLI commands below create real cloud resources and require your approval.

**Agent workflow:** Resume, don't restart. Check existing resources and authorized access first; use that access to make the approved project/API, topic, subscription, and IAM changes yourself. With a valid Gmail grant, go straight to Pub/Sub setup. If a grant is missing, prepare the supported callback and hand the mailbox owner a private sign-in link. Only ask them to act when Google requires their consent or you lack a specific permission. Use the commands and details below as reference, not as a checklist to hand to the user.

Start with [`npm run setup:guided`](../README.md#quick-start-for-installing-agents). Use its project-specific links and generated commands. The manual Cloud commands below remain useful when provisioning from a different browser or environment than the worker.

## 1. Check ownership before creating anything

Choose the intended Gmail account and a dedicated Google Cloud project you control. Confirm whether a Workspace administrator restricts OAuth clients, restricted Gmail scopes, third-party model processing, service-account keys, or external IAM principals. Ask the administrator to approve the intended client and narrowly scoped permissions; do not work around policy.

Inventory existing Gmail watches, mail workers, Pub/Sub topics/subscriptions, service managers, and mailbox automations. Coordinate with their owners **before calling `users.watch` or `users.stop`**. Treat a mailbox as one coordinated watch owner, not an unlimited independent-watch interface. A new watch or stop can disrupt an existing integration. Do not stop another application's worker to make this installation succeed.

Enable the Gmail API and Cloud Pub/Sub API in the chosen project. Review Google's billing, pricing, quotas, and organizational requirements. Do not promise the service will remain free.

### Cloud access handoff (no SSH required)

Project provisioning, runtime Pub/Sub access, and Gmail mailbox consent are **three different permissions**. A reporting OAuth token, a project owner's email address, or approval in chat does not authenticate the agent to Google Cloud. `gcloud --project` selects a project for the command; it does not restrict a user's credential to that project. The filter's `authorize` command is for Gmail only and cannot grant Cloud provisioning access.

**Default when the agent needs access:** Run the guided setup plan's `cloudAccessCommand` with an identity already available to the agent's `gcloud` CLI. It generates one handoff with the real project Console links: enable Gmail and Pub/Sub, then grant that specific identity temporary Pub/Sub Admin (or an equivalent custom role) on the selected project. After confirmation, run `afterConsoleGrantCommand`, which selects that provisioning account and skips API enablement. The agent owns the remaining topic, subscription and IAM setup. If there is no usable agent identity, use an approved shared browser or name that exact blocker; never ask the admin to grant an invented principal. Remove temporary provisioning access when it is no longer needed; keep the worker's narrower subscription access.

1. **Use existing authorized access first.** Check for an already signed-in Cloud Console or a provisioning identity available to the agent. Use it only for the approved project and changes. If an existing agent identity needs access, send the project admin the direct project IAM page (`https://console.cloud.google.com/iam-admin/iam?project=PROJECT_ID` with the actual project ID), the exact principal to grant, and the permissions still missing. Do not ask for the owner's login or use provisioning access as the worker's runtime identity.
2. **When the owner needs to sign in, keep it in the browser.** If the agent has an approved interactive browser with user takeover, send the private takeover link to that session at the [Google Cloud Console](https://console.cloud.google.com/). The owner signs in directly with Google and returns control; the agent performs only the approved work there. If using Cloud Shell in that same session, it uses the account already signed into the Console and may prompt for **Authorize** on first use. It does not require a separate `gcloud auth login`, SSH, or a code relay. This leaves the owner's Cloud credentials in that session, not on the worker host. For the worker, reuse or configure the separate subscriber identity described below.
3. **Optional, if the administrator explicitly chooses to provision without giving the agent setup access:** `cloudShellCommand` generates a browser Cloud Shell link and a single project-specific block. `--use-existing` can save the provisioned resource IDs afterward. This does **not** grant the agent provisioning access or transfer the administrator's credentials; don't present it as a substitute when the agent needs access.

Do not use a headless `gcloud` SSH/tmux or verification-code handoff as the browser-only path. Google's remote CLI flows are supported but [require a terminal or code handoff](https://docs.cloud.google.com/sdk/docs/authorizing); offer them only if the user explicitly chooses that workflow. Do not request sign-in codes or credentials in chat, and do not generate ngrok routes for Cloud Console sign-in.

## 2. Choose authorization mode, then configure Google Auth Platform

**Check whether this installation already has a usable Gmail grant.** If it has a private token file with a usable refresh token for the intended mailbox, issued to the configured OAuth client with exactly `gmail.modify`, reuse it. No new Google consent, callback, or ngrok route is needed just to add Pub/Sub. Run `doctor` for local checks, then confirm the mailbox and live access before starting a worker; `doctor` alone cannot prove the token is still valid or belongs to the intended mailbox. OAuth client JSON alone is not a grant. Pub/Sub subscriber credentials are separate and cannot authorize Gmail. Do not borrow another installation's grant or reuse a Desktop token with a different Web client.

**If a new grant is needed, choose the mode before creating a client:**

For `setup:guided`, the default is `--browser remote`: prepare Web OAuth for a user on another machine who wants only a link. In that mode a Desktop client, even one already downloaded, cannot launch authorization. Use `--browser local` only for a browser on the worker host or `--browser ssh` only after explicit user opt-in. Existing compatible grants do not need to be replaced just because the user's browser is remote.

- **Local Desktop (default):** a Linux browser on the installation host, or an approved SSH loopback forward, can reach the ephemeral callback. Create a **Desktop app** client (`installed` JSON). Existing config with no `oauth` section stays Desktop.
- **Remote HTTPS:** if the user cannot reach host loopback, use optional **Web** mode on an approved HTTPS route that passes the [secret-capture preflight](web-oauth.md#5-preflight-check-secret-capture-then-authorize). This can be an existing ngrok route or another trusted HTTPS endpoint. Use an exact HTTPS `/prefix/callback` and a separate **Web application** client (`web` JSON) in the chosen project. Desktop JSON cannot be edited into a Web client. If shared ngrok has Full Capture enabled, use Desktop loopback where reachable or a different approved HTTPS ingress with known settings. A second endpoint on the same ngrok account does not bypass account-wide Full Capture. Never repoint an existing production tunnel.

Creating/downloading a client does not authorize a mailbox; the owner consents separately.

In the Google Cloud console, select your project and configure Google Auth Platform (also called the OAuth consent screen):

1. Set a recognizable app name, support contact, and developer contact.
2. Select **Internal** only if your eligible Workspace organization and intended users fit that audience. Personal Gmail accounts generally use **External**.
3. For External / Testing, add the exact mailbox owner as a test user.
4. Declare the scope the app requests: `https://www.googleapis.com/auth/gmail.modify`.
5. Create an OAuth client of the **chosen type**: **Desktop app** for local loopback, or **Web application** for the explicitly configured remote HTTPS flow. For Web, register the exact HTTPS redirect URI before downloading the JSON. Keep the matching JSON mode `0600` on the installation host, outside the checkout.

`gmail.modify` is a **restricted** scope. It grants much more than the label changes this app needs, including reading, composing, and sending mail; application behavior and scope permissions are different things. This repository does not require `mail.google.com`, a Gmail password, an app password, or domain-wide delegation. Do not silently broaden scopes during troubleshooting.

### Testing, verification, and expiration

- An External project in **Testing** normally receives refresh tokens that expire after **seven days** when Gmail scopes are requested. An always-on worker will need reauthorization. Token refresh does not remove this testing-mode limit.
- Moving an eligible personal-use app to **In production** removes that particular testing-mode expiration, but **does not verify the app**, guarantee a nonexpiring token, or bypass policy. Tokens can still be revoked or invalidated by password changes, account limits, time-limited grants, or administrator policies.
- Personal-use and eligible internal/testing applications may qualify for verification exceptions. Unverified warnings and user caps can still apply. Only proceed through a warning if you recognize your own project/client, understand the access, and personally approve it; do not instruct users to bypass organization blocks.
- Making this source code public does **not** make its OAuth client a verified public SaaS. A multi-user hosted offering, a shared OAuth project, or transmitting/storing restricted data through third-party servers can trigger verification, permitted-use, and security-assessment requirements. Review the official rules for your deployment; this repository is not a compliance certification.

## 3. Create a topic and a pull subscription

Use a topic in the **same project as the OAuth client making the Gmail watch request**. Use the project **ID**, not the display name or project number. A pull subscription lets the worker initiate outbound connections; no inbound webhook, public HTTPS endpoint, domain ownership, SMTP gateway, or MX change is required.

You can create these resources in the Cloud console. Alternatively, after installing Google's `gcloud` CLI and signing in to the intended provisioning account, use the following shell template. Replace the sample values before execution. These are Google CLI commands, not repository CLI commands.

```sh
PROJECT_ID='your-project-id'
TOPIC_ID='gmail-solicitations'
SUBSCRIPTION_ID='gmail-solicitations-worker'

gcloud services enable gmail.googleapis.com pubsub.googleapis.com --project="$PROJECT_ID"
gcloud pubsub topics create "$TOPIC_ID" --project="$PROJECT_ID"
gcloud pubsub topics add-iam-policy-binding "$TOPIC_ID" \
  --project="$PROJECT_ID" \
  --member='serviceAccount:gmail-api-push@system.gserviceaccount.com' \
  --role='roles/pubsub.publisher'
gcloud pubsub subscriptions create "$SUBSCRIPTION_ID" \
  --project="$PROJECT_ID" \
  --topic="projects/$PROJECT_ID/topics/$TOPIC_ID"
```

If resources already exist, inspect their configuration rather than treating an `already exists` error as permission to recreate them. Omitting a push endpoint creates a pull subscription. Keep retention long enough for your expected outages, and consider expiration/dead-letter policy deliberately; Pub/Sub retention is not an unlimited email archive.

The special publisher `gmail-api-push@system.gserviceaccount.com` is Google's Gmail notification identity. Grant it **Pub/Sub Publisher on this topic only**. It is not your worker and does not need a downloaded key. Domain-restricted sharing may block this grant; request an administrator-approved exception rather than weakening organization-wide policy.

## 4. Authorize the subscriber separately

There are **two distinct credentials**:

- **Mailbox OAuth:** the selected Desktop or Web client's user authorization token reads Gmail and changes labels.
- **Worker ADC:** Application Default Credentials authorize the Pub/Sub client to pull and acknowledge notifications. They do not replace mailbox OAuth.

Grant the worker identity `roles/pubsub.subscriber` on the intended subscription. The provisioning identity may need separate creation/IAM permissions; do not leave the runtime worker as project Owner simply because setup used an administrator account.

For a local host, establish ADC under the **same operating-system user that runs the worker**:

```sh
gcloud auth application-default login
gcloud auth application-default set-quota-project "$PROJECT_ID"
```

The authenticated user needs the subscription permissions, and setting a quota project can require `serviceusage.services.use`. `gcloud auth login` alone is not the same as configuring ADC. Review which account you authorize in each browser flow.

For an always-on Google Cloud host, prefer an attached dedicated service account with narrow subscription access. Supported ADC environments may also use workload identity federation. If your deployment requires a service-account JSON key, protect it outside the checkout and set `GOOGLE_APPLICATION_CREDENTIALS` to its private absolute path in the worker's environment. Google discourages long-lived keys; prefer keyless credentials when available. Do not download a key for the Gmail publisher identity.

The app uses a configured `pubsub.keyFile` explicitly when nonempty; otherwise it uses ADC. ADC looks first at `GOOGLE_APPLICATION_CREDENTIALS`, then local ADC, then an attached service account. A stale environment override can select an unintended account. A service manager may not inherit your interactive shell's home directory or environment. Verify its effective identity without printing credential values.

## 5. Complete mailbox authorization in the chosen mode

Skip this section if the installation already has a verified compatible grant. Otherwise, use the application's documented auth command from [COMMANDS.md](../COMMANDS.md), after the agent prepares the matching client, private token destination, and reachable callback. Give the mailbox owner the generated link privately. The owner chooses the account and approves in a normal browser; the callback handles the code automatically. Verify the authorized mailbox before enabling mutations.

Desktop uses only its supported loopback redirect. Web uses the explicitly configured exact HTTPS redirect and trusted proxy; follow [Web authorization](web-oauth.md), including the secret HTTPS start link and browser cookie. The auth process reports the actual mailbox via a consented Gmail profile read; verify it against the intended account. Google's out-of-band copy/paste authorization-code flow is deprecated and unsupported. Never collect codes in chat or expose the loopback listener on a public interface.

### Remote Linux host: SSH loopback forwarding

The callback binds to `127.0.0.1` on an **ephemeral port**, selected separately on every authorization attempt. The workstation browser must reach that exact port on the remote host. Prepare an authenticated SSH connection first; the authorization listener times out **three minutes after it starts**, not three minutes after you open the browser.

1. On the remote installation host, from the repository root, run and leave this process waiting:

   ```sh
   node bin/gmail-filter.js authorize --config /absolute/private/config.json
   ```

2. Privately copy the **original Google authorization URL** printed by that process to your workstation. Before opening it, inspect its URL-decoded `redirect_uri` locally to find `http://127.0.0.1:PORT/oauth2callback`. Do not inspect or share the later callback URL containing an authorization code. For example, this workstation command prompts without echoing the original URL and prints only the port:

   ```sh
   python3 -c 'import getpass, urllib.parse as p; u=p.urlsplit(getpass.getpass("Original Google authorization URL (hidden): ")); q=p.parse_qs(u.query); r=p.urlsplit(q["redirect_uri"][0]); assert u.scheme=="https" and u.hostname=="accounts.google.com" and r.scheme=="http" and r.hostname=="127.0.0.1" and r.path=="/oauth2callback" and r.port; print(r.port)'
   ```

3. In a workstation terminal, replace `PORT` with that printed number and `user@host` with your remote SSH destination. Forward the **same port on both ends**, bound only to loopback:

   ```sh
   ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:PORT:127.0.0.1:PORT user@host
   ```

   Keep this tunnel running. If forwarding fails, the workstation port is occupied, or the three-minute deadline expires, stop the waiting remote `authorize` process and this tunnel, then retry `authorize` and inspect its **new** URL/port. Do not change the redirect URI, choose a different local port, expose a public callback, or open firewall ports to work around a collision.

4. With the tunnel established, open the **unchanged original Google authorization URL** in the workstation browser and complete account selection/consent within the remaining timeout. The browser redirects through the tunnel to the remote listener automatically; do not copy, print, or paste the authorization code. Confirm the remote command reports authorization success without displaying token contents. Close the SSH tunnel when finished; if authorization fails or times out, restart from step 1 with a fresh URL.

Never paste passwords, OAuth codes, token JSON, service-account JSON, or provider API keys into a chat, issue, terminal transcript, or agent prompt. Use local private files or a trusted secret manager. Do not print the token to prove authorization worked.

## 6. Start safely

Follow [the installation checkpoints](../README.md#installation) and [operations](operations.md). Start with the supported dry-run command. Creating a watch is a Google-side write even when Gmail label mutations are disabled: obtain approval for it, inspect the returned expiration/history cursor, and retain the cursor securely.

A successful watch immediately generates a notification; this is not proof that an incoming message was classified. Google requires renewal at least every seven days and recommends renewal daily. Verify the actual renewal mechanism and the mailbox's reported expiration; do not assume a running process means renewal succeeded.

## Official references

These documents were retrieved while preparing this guide. Console labels and policies can change; check the live sources during installation.

- [Gmail push notifications](https://developers.google.com/workspace/gmail/api/guides/push)
- [Gmail watch API and same-project requirement](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/watch)
- [Desktop / installed-app OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)
- [Web server OAuth and exact redirect URI requirements](https://developers.google.com/identity/protocols/oauth2/web-server)
- [OAuth refresh-token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)
- [Gmail scopes and restricted data](https://developers.google.com/workspace/gmail/api/auth/scopes)
- [Restricted-scope verification and exceptions](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
- [Pub/Sub access control](https://cloud.google.com/pubsub/docs/access-control)
- [Application Default Credentials](https://cloud.google.com/docs/authentication/application-default-credentials)
- [Gmail history synchronization](https://developers.google.com/workspace/gmail/api/guides/sync)
