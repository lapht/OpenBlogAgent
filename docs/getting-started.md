# Getting started

From nothing to a first draft, with Docker (the published image) or from source. Either way you need a text-generation provider: an [OpenRouter](https://openrouter.ai) key, any OpenAI-compatible endpoint (OpenAI, Azure OpenAI, Groq, LM Studio, vLLM, llama.cpp server), or a running [Ollama](https://ollama.com).

Nothing goes live on its own: by default every article ends as a **draft** waiting for your approval ([Concepts](concepts.md#publication-policy)).

## With Docker (recommended)

You need Docker; nothing else is installed. The image is `ghcr.io/lapht/openblogagent` (`linux/amd64` and `linux/arm64`): it runs the server, the dashboard and the scheduler, and ships the embeddings model it needs.

```bash
docker run -d --name openblog --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v openblog-data:/app/data ghcr.io/lapht/openblogagent
```

Open <http://127.0.0.1:3000/> (from another device: `http://<server address>:3000/`, after publishing the port on that address, e.g. `-p 3000:3000`). The first page asks for the **setup code** that the server prints in its log when it starts: run `docker logs openblog`, copy the code (like `K7QM-3VTR-P9XA`) and choose a password. The address you used is remembered as allowed. From then on the dashboard asks only for the password. Forgot it? `docker exec openblog node apps/cli/dist/index.js password reset`, then use the new code from the log. Scripts can use the API key instead (`api-key` file in the volume, [Operations](operations.md#local-first-protection)).

Then the **setup wizard** takes over (ADR-057), five short steps in plain words:

1. **Your blog**: the language, the subjects it covers, who reads it and the tone.
2. **Artificial intelligence**: OpenRouter (recommended; paste your key) with an **Economy / Balanced / Quality** preset and its estimated cost per article and per month, or any OpenAI-compatible service, or Ollama. **Test the connection** checks it.
3. **Where to publish**: WordPress (with a guide to create the application password), Ghost (Admin API key) or only Markdown files, with a connection test.
4. **Rhythm and budget**: articles per week, the days and the time, a monthly budget in dollars, and whether finished articles are published automatically or kept as drafts.
5. **Try and start**: a test article written with your settings, shown with its cost, published nowhere and not kept; then **Start the autopilot**.

Keys are stored encrypted and never shown again. Everything can be changed later in **Settings** ([Configuration](configuration.md#from-the-dashboard)). The home page then shows whether the autopilot is on, when the next article is due, what this month cost against the budget and anything that needs you.

![The run page with the article preview](img/dashboard-run.png)

If you prefer variables to the dashboard, pass them with `-e` (or `--env-file .env`) to `docker run`: an environment variable wins over a stored setting and locks it ([precedence](configuration.md#bootstrap-runtime-and-stored-settings)). The wizard's last button turns on the scheduler (`OPENBLOG_SCHEDULER_ENABLED`); the home page pauses and resumes it.

The CLI is in the same image:

```bash
docker exec openblog node apps/cli/dist/index.js generate "Why caching matters" --dry-run
docker exec openblog node apps/cli/dist/index.js list
```

Everything (the SQLite database, the secrets key, the password hash, the API key, the Markdown articles) lives in the `openblog-data` volume. Docker Compose works too ([Operations](operations.md#install-with-compose)); see [Operations](operations.md#docker) for pinning a version, upgrading and backups.

## From source

You need Node 22 or 24 and npm.

```bash
git clone https://github.com/lapht/OpenBlogAgent.git && cd OpenBlogAgent
npm ci
npm run build
cp .env.example .env
```

Edit `.env`: set `OPENROUTER_API_KEY`, or point `OLLAMA_BASE_URL` / `OLLAMA_MODEL` at your Ollama, or set `OPENAI_COMPATIBLE_BASE_URL` and `OPENAI_COMPATIBLE_MODEL` and list `openai-compatible` in `OPENBLOG_PROVIDERS`. Everything else has a working default ([Configuration](configuration.md)).

1. **Check the setup** (no provider call, nothing written):

   ```bash
   npm start -- --help
   npm start -- list        # "No runs stored yet." on a fresh install
   ```

2. **Dry run**: the whole pipeline with your provider, on a throwaway copy of the database, without publishing:

   ```bash
   npm start -- generate "Why caching matters" --dry-run
   ```

3. **First draft**: without `--dry-run`, the Markdown publisher writes `output/articles/{slug}.md` with `status: draft` front matter, and the run is stored:

   ```bash
   npm start -- generate "Why caching matters"
   npm start -- list
   ```

4. **Publish it** when you have read it: `npm start -- approve <workflowId>` (the id is in the summary and in `list`).

The server and the dashboard: `node apps/server/dist/main.js` (or `npm run dev`), then <http://127.0.0.1:3000/>.

## A brief

Only the topic is required. A run can carry a brief that every agent uses and that is stored with the run: `language` (default `OPENBLOG_CONTENT_LANGUAGE`), `audience`, `tone`, `targetKeyword`, `secondaryKeywords`, `minWords`, `maxWords`, `notes` and up to 5 `sources` (pages the article must be grounded in).

```bash
npm start -- generate "Cache invalidation" --audience "backend engineers" --tone "dry and precise" \
  --keyword "cache invalidation" --min-words 800 --max-words 1400 --source https://example.com/post
npm start -- generate --brief examples/brief.yaml --tone formal   # flags override the file
```

The same fields go in the `POST /runs` body and in the dashboard's **New run** form. An invalid brief is refused before any provider call (exit code `64`, HTTP `400`). See [`examples/`](../examples/README.md) for a brief file, a research sources file and a settings file.

## What next

- An article ended `needs_review`, `failed` or `duplicate`: [Operations](operations.md#run-statuses) explains each status and how to recover.
- Publish to WordPress or Ghost: [Publishing](publishing.md).
- Let it find topics and run on a schedule: [Concepts](concepts.md#research-backlog-and-scheduler).
- Reach the server from another machine: [Security](security.md#exposing-the-server-on-purpose).

## Troubleshooting

`No LLM provider available. openrouter failed: … ollama failed: fetch failed` means every provider in `OPENBLOG_PROVIDERS` failed: OpenRouter is down or rate limiting, Ollama is not running, or `OLLAMA_BASE_URL` points to the wrong host (inside Docker, `127.0.0.1` is the container: use the host's address). The dashboard's provider **Test** shows which one and why.

Behind a proxy that re-signs HTTPS, point Node at its CA instead of disabling verification: `NODE_EXTRA_CA_CERTS=/path/to/corporate-ca.pem`. Logs are JSON on stderr; `OPENBLOG_LOG_PRETTY=true` makes them readable ([Logs](operations.md#logs)).
