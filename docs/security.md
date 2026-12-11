# Security

OpenBlogAgent is a single-user tool that holds API keys and can publish to your site. Its defaults assume it runs on your own machine or server and is reached only from there (ADR-047). To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Threat model

What it protects against:

- **Other machines on the network.** The server listens on `127.0.0.1` by default; the Docker image listens inside the container and Compose publishes the port on the host's loopback only.
- **Other web pages in your browser.** Every endpoint that reads runs or changes state needs the API key in a header (`Authorization: Bearer` or `X-API-Key`), or the dashboard's session: an `HttpOnly`, `SameSite=Strict` cookie that cross-site requests do not carry, plus a custom header and a same-origin check on every state change, so a page you visit cannot ride on it. A `Host` allowlist (`localhost`, `127.0.0.1`, `[::1]`, `OPENBLOG_ALLOWED_HOSTS` and the host used at setup) defeats DNS rebinding. CORS is closed unless `OPENBLOG_CORS_ORIGINS` lists origins. Responses carry a strict Content-Security-Policy (same-origin scripts only), `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and `nosniff`.
- **Model output.** The dashboard renders article Markdown with its own escaping renderer: HTML written by the model is shown as text, never executed. The WordPress publisher sends sanitized HTML. Feed entries and source pages reach the model as delimited, untrusted text.
- **Server-side request forgery.** Everything fetched from a URL (research sources, a brief's sources) goes through one fetcher that resolves DNS and checks the address before connecting and after every redirect, connects to the checked address, and refuses loopback, private, link-local, CGNAT, multicast and cloud metadata ranges unless `OPENBLOG_FETCH_ALLOW_PRIVATE=true`. Size, time, redirects and content types are bounded.
- **Leaked logs or database copies.** Logs redact secrets and never include request headers. Stored credentials are encrypted (below).
- **Publishing by accident.** Articles are drafts until a person approves them (`OPENBLOG_PUBLICATION_POLICY=draft`), the quality gate parks weak ones, and `--dry-run` never publishes.

What it does **not** protect against: someone who can run commands as your user or read the data volume (they can read `secret.key` and the database, or call the API with the key file), a compromised provider or publishing target, and a network path without TLS when you expose the server yourself. There are no user accounts or roles: whoever has the password or the API key can do everything.

## First access, password and API key

- **Setup code.** A new server has no owner. It prints a one-time setup code in its log; whoever can read the log (that is, whoever runs the container) enters it in the dashboard and chooses a password. Until then any host name may open the page and submit the code, so setup works from a phone or another computer; nothing else is served to a foreign host, and wrong codes are rate-limited. The host used is remembered as allowed (ADR-056).
- **Password and sessions.** The password is stored as a scrypt hash; the browser gets a random session token in an `HttpOnly` cookie (stored server-side only as a hash, 30 days after last use). Nothing secret is kept in the browser's storage. `openblog password reset` (inside the container) forgets the password and every session.
- **API key (scripts).** `OPENBLOG_API_KEY` if set; otherwise the first start generates one into `OPENBLOG_DATA_DIR/api-key` (mode `0600`) and prints it once. `openblog api-key rotate` replaces a generated key without a restart.

Details: [Operations](operations.md#local-first-protection).

## Exposing the server on purpose

To use the dashboard from another device:

1. Listen on all interfaces: `OPENBLOG_HOST=0.0.0.0` (from source) or `OPENBLOG_PUBLISH_ADDRESS=0.0.0.0` (Compose).
2. Add the name or address the clients use to `OPENBLOG_ALLOWED_HOSTS` (for example `blog.lan,192.168.1.20`); other `Host` values get `421`.
3. Put TLS in front (a reverse proxy such as Caddy, Traefik or nginx). The password, the session cookie and the key would otherwise travel in clear: over plain HTTP anyone on the path can read them.
4. Prefer a private network (LAN, VPN) to the public internet. If you must publish it, add authentication at the proxy too, and rotate the key if it may have leaked.

## Secrets

- **Where they come from.** Credentials (provider keys, WordPress application password, Ghost Admin API key, the notification webhook URL) come from the environment or from the encrypted store; a set environment variable always wins.
- **Encrypted at rest.** Stored values use AES-256-GCM with a random IV per value and the credential's name as authenticated data. The key is `OPENBLOG_SECRETS_KEY` or a generated `secret.key` (`0600`) next to the database.
- **Write-only.** No command, endpoint, error message or log line returns a stored value; the dashboard shows only whether a credential is set. Settings versions never contain credentials.
- **Backups.** Back up the database **and** `secret.key` together, and keep the backups as private as the credentials: the encryption protects a leaked database copy, not a leaked volume. See [Backups](operations.md#back-up-the-data-volume).
- **Lost key.** Start-up fails with a message when stored credentials cannot be decrypted; `openblog secrets reset` deletes them so they can be set again. `openblog secrets rotate-key` re-encrypts with a new key.
- **Tests.** The test suite never reads `.env`; live smoke tests read only `OPENBLOG_LIVE_*` variables and publish drafts that they delete ([Development](development.md#live-smoke-tests)).

Configuration of all of the above: [Configuration](configuration.md#credentials).
