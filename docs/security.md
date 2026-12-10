# Security

OpenBlogAgent is a single-user tool that holds API keys and can publish to your site. Its defaults assume it runs on your own machine or server and is reached only from there (ADR-047). To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Threat model

What it protects against:

- **Other machines on the network.** The server listens on `127.0.0.1` by default; the Docker image listens inside the container and Compose publishes the port on the host's loopback only.
- **Other web pages in your browser.** Every endpoint that reads runs or changes state needs the API key in a header (`Authorization: Bearer` or `X-API-Key`), never a cookie, so a page you visit cannot ride on a session. A `Host` allowlist (`localhost`, `127.0.0.1`, `[::1]`, plus `OPENBLOG_ALLOWED_HOSTS`) defeats DNS rebinding. CORS is closed unless `OPENBLOG_CORS_ORIGINS` lists origins. Responses carry a strict Content-Security-Policy (same-origin scripts only), `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and `nosniff`.
- **Model output.** The dashboard renders article Markdown with its own escaping renderer: HTML written by the model is shown as text, never executed. The WordPress publisher sends sanitized HTML. Feed entries and source pages reach the model as delimited, untrusted text.
- **Server-side request forgery.** Everything fetched from a URL (research sources, a brief's sources) goes through one fetcher that resolves DNS and checks the address before connecting and after every redirect, connects to the checked address, and refuses loopback, private, link-local, CGNAT, multicast and cloud metadata ranges unless `OPENBLOG_FETCH_ALLOW_PRIVATE=true`. Size, time, redirects and content types are bounded.
- **Leaked logs or database copies.** Logs redact secrets and never include request headers. Stored credentials are encrypted (below).
- **Publishing by accident.** Articles are drafts until a person approves them (`OPENBLOG_PUBLICATION_POLICY=draft`), the quality gate parks weak ones, and `--dry-run` never publishes.

What it does **not** protect against: someone who can run commands as your user or read the data volume (they can read `secret.key` and the database, or call the API with the key file), a compromised provider or publishing target, and a network path without TLS when you expose the server yourself. There are no user accounts or roles: whoever has the API key can do everything.

## The API key

`OPENBLOG_API_KEY` if set; otherwise the first start generates one into `OPENBLOG_DATA_DIR/api-key` (mode `0600`), prints it once, and the dashboard can fetch it once from the same machine (`GET /setup/api-key`). `openblog api-key rotate` replaces a generated key without a restart. The dashboard keeps the key in the browser's local storage until **Sign out**. Details: [Operations](operations.md#local-first-protection).

## Exposing the server on purpose

To use the dashboard from another device:

1. Listen on all interfaces: `OPENBLOG_HOST=0.0.0.0` (from source) or `OPENBLOG_PUBLISH_ADDRESS=0.0.0.0` (Compose).
2. Add the name or address the clients use to `OPENBLOG_ALLOWED_HOSTS` (for example `blog.lan,192.168.1.20`); other `Host` values get `421`.
3. Put TLS in front (a reverse proxy such as Caddy, Traefik or nginx). The key travels in a header: over plain HTTP anyone on the path can read it.
4. Prefer a private network (LAN, VPN) to the public internet. If you must publish it, add authentication at the proxy too, and rotate the key if it may have leaked.

## Secrets

- **Where they come from.** Credentials (provider keys, WordPress application password, Ghost Admin API key, the notification webhook URL) come from the environment or from the encrypted store; a set environment variable always wins.
- **Encrypted at rest.** Stored values use AES-256-GCM with a random IV per value and the credential's name as authenticated data. The key is `OPENBLOG_SECRETS_KEY` or a generated `secret.key` (`0600`) next to the database.
- **Write-only.** No command, endpoint, error message or log line returns a stored value; the dashboard shows only whether a credential is set. Settings versions never contain credentials.
- **Backups.** Back up the database **and** `secret.key` together, and keep the backups as private as the credentials: the encryption protects a leaked database copy, not a leaked volume. See [Backups](operations.md#back-up-the-data-volume).
- **Lost key.** Start-up fails with a message when stored credentials cannot be decrypted; `openblog secrets reset` deletes them so they can be set again. `openblog secrets rotate-key` re-encrypts with a new key.
- **Tests.** The test suite never reads `.env`; live smoke tests read only `OPENBLOG_LIVE_*` variables and publish drafts that they delete ([Development](development.md#live-smoke-tests)).

Configuration of all of the above: [Configuration](configuration.md#credentials).
