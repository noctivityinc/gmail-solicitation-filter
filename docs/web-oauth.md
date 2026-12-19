# Remote HTTPS / ngrok mailbox authorization

Choose this **before creating an OAuth client** when the mailbox owner's browser cannot reach the installation host's loopback listener (for example, a remote server without SSH forwarding). Local Linux browsers and approved SSH forwarding can keep the default [Desktop flow](google-setup.md#remote-linux-host-ssh-loopback-forwarding). This is an optional, temporary authorization listener, **not** a Gmail push webhook or a hosted OAuth service. Existing installations are not automatically configured.

## 1. Installation-owned Web client, not a converted Desktop client

In the **same Google Cloud project** selected for this installation, configure the consent audience/test users and `gmail.modify` as described in [Google setup](google-setup.md). Create a **separate OAuth client of type Web application**. A Desktop / `installed` JSON cannot be reused in Web mode, and editing its type or redirect fields is not a conversion. Client creation and the mailbox owner's consent are separate operations.

Choose a dedicated, canonical HTTPS redirect, for example:

```text
https://auth.example.com/filter-auth/callback
```

All domains, ports and paths here are synthetic. Replace the hostname with the actual HTTPS domain owned/assigned to your installation; choose an unused local port. Register that **exact** redirect URI on the Web client, then download the updated **Web JSON** privately to the installation host, outside the checkout, mode `0600`. The exact URI must appear in its `web.redirect_uris`. Scheme, host, case, port, path and trailing slash must match. Do not add a query/fragment, embedded credentials, encoded path, or a request-derived redirect. No JavaScript origin is required by this server-side flow. Workspace/Google restrictions and verification rules still apply.

The app accepts only canonical paths ending in `/callback` below a non-root prefix; path segments contain letters, digits, `_` or `-`. The example reserves `/filter-auth/` exclusively for authorization. All four routes (`start`, `callback`, `result`, `error`) must reach the auth listener **without stripping that prefix**.

## 2. Private configuration migration

Keep schema `version: 1` and every other existing field. No `oauth` section, or `"oauth": {"mode":"desktop"}`, retains Desktop behavior. For Web, add exactly:

```json
"oauth": {
  "mode": "web",
  "redirectUri": "https://auth.example.com/filter-auth/callback",
  "listenPort": 8765
}
```

This is a section to merge into the existing private JSON, not a complete config file. Point `oauthClientFile` at the newly downloaded Web JSON. Use a separate private `tokenFile` when migrating if you need to retain the previous Desktop grant for rollback; OAuth refresh tokens belong to their original client. Do not reuse a Desktop token with a Web client. Keep `apply: false` and `model.provider: "none"`, `model.consent: false` until separately approved. No other config field, model, mailbox label, Gmail watch, or background worker is changed by `authorize`.

`listenPort` must be an integer from 1024 through 65535. The listener always binds **127.0.0.1**, never `0.0.0.0`, and cannot auto-select a public origin or a different port. Do not open a firewall port. Run the trusted proxy/ngrok agent on this host; remote proxy hosts, containers without a shared loopback namespace, and direct public HTTP are not supported by this recipe.

## 3. Existing ngrok endpoint: add ONLY an auth-prefix reverse-proxy route

An existing ngrok endpoint cannot magically split paths between arbitrary local ports. If it already forwards to an editable local nginx/web server, have its operator add a **prefix-only** proxy route there. Preserve every production route and the tunnel's existing destination. Do **not** repoint the production tunnel at port 8765 or replace its app configuration.

For example, suppose the existing HTTPS endpoint `https://auth.example.com` already forwards to nginx at `127.0.0.1:8080`, with the existing app at `127.0.0.1:3000`. This standard nginx `server` block is a complete illustration; **merge only the auth location into the actual existing server**, retaining its unrelated settings. No trailing slash on `proxy_pass`: it preserves `/filter-auth/` exactly.

```nginx
server {
    listen 127.0.0.1:8080;
    server_name auth.example.com;

    location ^~ /filter-auth/ {
        access_log off;
        error_log /dev/null emerg;
        log_subrequest off;
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Host auth.example.com;
        proxy_set_header Connection "";
        proxy_set_header X-Forwarded-Host "";
        proxy_set_header X-Forwarded-Proto "";
        proxy_set_header X-Original-URI "";
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_redirect off;
        proxy_intercept_errors off;
        proxy_buffering off;
        proxy_cache off;
    }

    # Existing app route, shown only for context: keep your real route unchanged.
    location / {
        proxy_pass http://127.0.0.1:3000;
    }
}
```

The literal upstream `Host` must equal the public redirect URI's authority (include its non-default HTTPS port if any); never use untrusted forwarded headers to infer it. The listener rejects unexpected/duplicate Host headers. Preserve HTTPS response headers and Set-Cookie. Do not add proxy authentication that changes the OAuth return URL, strips query parameters, or blocks Google's top-level browser redirect. The listener does not trust `X-Forwarded-*` to choose a redirect.

After operator approval, validate with `sudo nginx -t` and reload the existing nginx configuration using its actual supervisor (for a standard nginx installation, `sudo nginx -s reload`). This repository does not install or reload nginx. Do not test with a real callback code or put the secret start link into `curl -v`, logs or monitoring probes. A plain `/filter-auth/error` returns a generic 400 only while the authorizer is running; it is a synthetic routing check, not proof of OAuth success. Check unrelated production paths still work without exposing their contents.

**Logging caveats:** `access_log off` disables nginx access/query logging for this location; `error_log /dev/null emerg` intentionally suppresses its diagnostic output. Earlier TLS/parser errors and server/global logs, sidecars, APM, browser extensions, load balancers, WAFs, ngrok and the existing app can still capture URLs. Review/redact or disable those captures before using real authorization. Do not enable debug, request-body or response-body logging. Do not claim the proxy cannot leak a code simply because this example was copied.

## 4. No safe prefix route? Use a separate temporary tunnel

If the existing local web server cannot proxy a prefix, or selective forwarding is unavailable on the current ngrok plan/configuration, a **separate temporary HTTPS endpoint to the auth port** is supported. It needs its own available assigned/reserved domain and plan capacity. Never take over/repoint the production tunnel or its domain. If another agent session is disallowed, coordinate an additional endpoint with the ngrok operator; do not stop their agent.

For an ngrok CLI supporting these flags, using your own separately assigned domain in place of the synthetic one:

```sh
ngrok http http://127.0.0.1:8765 --url https://auth.example.com --inspect=false
```

Default Host preservation must deliver `auth.example.com` to the listener; do not use `host-header: rewrite` to send `localhost:8765`. If your agent changes Host, configure the separate endpoint's approved header policy to set the exact public authority. Current ngrok [HTTP endpoint docs](https://ngrok.com/docs/gateway/endpoints/http) describe the `add-headers` Host policy. Check `ngrok http --help` for your installed version. Register/configure the endpoint's exact HTTPS `/filter-auth/callback` in the Web client JSON **before** authorizing. With a dynamically assigned hostname, start the separate tunnel first, then register it and re-download the Web JSON. A hostname change requires updating both Google and config, not bypassing URI checks.

## 5. Preflight: check secret capture, then authorize

**For the installing agent:** Do these checks yourself where you already have access. An existing confirmation from the operator covering the same ngrok account and auth route is sufficient if still current. Do not ask the mailbox owner to log into ngrok, grant dashboard access, or investigate retention. If a specific setting cannot be verified, ask the ngrok operator only for that confirmation. You can stage and test the route with a synthetic request while waiting; wait to use real authorization until the secret-capture checks are confirmed.

1. **Local inspection:** Confirm it's off for the endpoint (`--inspect=false`, or the supported `inspect: false` equivalent). Get operator approval before changing a shared endpoint; don't restart or repoint it as a shortcut.
2. **ngrok cloud:** Confirm the account's **Full Capture** setting is off (Dashboard → Settings → Observability) and no log export or Traffic Policy logs query values, cookie headers (`Cookie` or `Set-Cookie`), or other secret-bearing fields such as `Location` for this route. [Default Traffic Inspector metadata](https://ngrok.com/docs/obs/traffic-inspection/http-requests) does **not** store query values or cookie values; normal metadata and its retention **do not block setup**. Full Capture is opt-in and separate from local inspection. Defaults explain what to look for, not the actual settings of an existing account.
3. **Auth route:** Confirm the proxy and any configured request tracing do not record secret-bearing URLs or headers. Use a private terminal and deliver the bootstrap link privately. If the operator can't confirm the relevant settings, use another approved HTTPS route with known settings or Desktop OAuth where supported. A temporary endpoint on the same ngrok account does not bypass account-level Full Capture.

Tell the mailbox owner that the HTTPS provider terminates TLS and can see the temporary Google code in transit. The app exchanges that code directly with Google and stores the resulting tokens locally. This is a check against capturing secrets, not a promise of zero metadata retention or a Google requirement for the callback to work.

Run interactively from a private terminal **without stdout collection/session recording**:

```sh
node bin/gmail-filter.js doctor --config /absolute/private/config.json
node bin/gmail-filter.js authorize --config /absolute/private/config.json
```

`doctor` reports `oauthMode`, validates the selected JSON/client/redirect locally, and does **not** verify the tunnel, registered Google console state, browser, IAM or live Gmail. Missing tokens before authorization are expected. `authorize` prints **one secret HTTPS `/filter-auth/start?key=...` link**, not a direct Google consent link. Privately deliver it only to the intended mailbox owner through an approved private channel; do not post it in a public ticket, shared chat, issue, screenshot or report. Disable link previews/unfurlers and automated link scanners that could consume it. Do not log it: the bootstrap URL is a short-lived bearer capability.

The owner opens the start link in a normal browser, stays in that same browser profile, chooses the intended Google account, recognizes their own project/client and approves consent. The start route consumes the capability once and sets an unpredictable **Secure, HttpOnly, SameSite=Lax, host-only, prefix-path cookie**. The cookie, one-time state and S256 PKCE bind the callback to that browser/attempt. A direct Google link opened elsewhere cannot complete Web authorization. No passwords or codes are pasted into chat. Google denial/failure requires a fresh command/link; never replay a callback URL.

The deadline is **three minutes from the attempt**, including exchange/profile work. Invalid methods/routes/Host, missing/duplicate cookies, missing/duplicate/mismatched state or code, consumed attempts and concurrent callback replays are rejected. Correct callback success/denial redirects to a query-free generic result page; validation errors redirect to a query-free error page. Responses are no-store with restrictive CSP and no-referrer policy. Browser history/extensions and edge logging remain outside the app's control. The HTTP listener reads no request bodies and logs no requests.

On success, the command reports `{"authorized":true,"email":"owner@example.com"}` using a consented Gmail `users.getProfile` read with the same `gmail.modify` scope; no added identity scopes. Compare that actual mailbox to the intended one **before** any run/watch. This reports identity; it does not pre-pin a mailbox or auto-revoke a wrong-account grant. If wrong, do not start the worker; revoke the unintended grant deliberately and reauthorize the intended account. Tokens are atomically persisted as mode-600 files outside the checkout only after scope/refresh-token/profile checks. Exchange, denial, timeout and profile failures preserve the prior token. A disk/fsync failure needs private local inspection rather than an assumption about persistence.

The listener is torn down on completion/failure/timeout, allowing at most five seconds for a clean result page after exchange. State, PKCE and capabilities are held only in process memory; the browser cookie is cleared on a claimed callback and is otherwise unusable after teardown. A per-canonical-token `.authorize.lock` prevents concurrent authorizers from overwriting each other. After a crash/forced exit, verify no authorizer remains before removing a stale lock. Stop this installation's worker during reauthorization/migration so an existing refresher cannot race token replacement; this lock is not a cross-service credential coordinator.

Stop only the separate temporary auth tunnel afterward, or remove only the temporary auth route with the proxy owner's approval. Do not change unrelated production services. `authorize` does not start background filtering, register/stop a Gmail watch, send email, alter labels, call a model, or enable apply. Run/watch and model consent remain separate checkpoints. Synthetic tests do not establish live acceptance for your installation.

## References

- [Google Web server OAuth and redirect validation](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Google native/Desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)
- [ngrok CLI inspection and endpoint flags](https://ngrok.com/docs/gateway/agent/cli)
- [ngrok HTTP endpoint/Host behavior](https://ngrok.com/docs/gateway/endpoints/http)
