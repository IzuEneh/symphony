# Symphony (TypeScript)

A TypeScript implementation of [openai/symphony](https://github.com/openai/symphony).

Symphony watches a Linear project, creates an isolated workspace per issue, and launches a coding agent to work that issue. This repository implements the core service loop, workflow parsing, Linear polling, workspace management, prompt rendering, and a small local dashboard/API.

This project is best suited to trusted environments. It can execute agent commands and optional shell hooks against your repository workspaces.

## What this implementation does

- Polls Linear for issues in active states
- Creates or reuses a deterministic workspace per issue
- Launches an agent backend for each issue
- Supports multiple named backends and routing by label or state
- Reloads `WORKFLOW.md` on change without restarting the process
- Exposes a loopback-only dashboard and JSON API when a port is configured

## Requirements

- Node.js 22+
- npm
- A Linear API key
- A Linear project slug
- At least one runnable agent command on the host, for example:
  - `codex app-server`
  - `claude --print --model claude-opus-4-5`
  - a custom shell command or wrapper script

## Install

```bash
npm ci
npm run build
```

Useful development commands:

```bash
npm run dev
npm test
npm run typecheck
```

## Quick start

### 1. Export your Linear API key

```bash
export LINEAR_API_KEY="your-linear-api-key"
```

### 2. Create `WORKFLOW.md`

Symphony reads all runtime configuration from a `WORKFLOW.md` file:

- YAML front matter at the top = service configuration
- Markdown body = Liquid prompt template sent to the agent

Start with this minimal example:

```md
---
tracker:
  kind: linear
  api_key: $LINEAR_API_KEY
  project_slug: your-linear-project

polling:
  interval_ms: 30000

workspace:
  root: ~/symphony-workspaces

server:
  port: 4020

agents:
  default:
    kind: codex
    command: codex app-server
---
You are working on a Linear issue.

Issue: {{ issue.identifier }} - {{ issue.title }}
State: {{ issue.state }}
Priority: {{ issue.priority }}
URL: {{ issue.url }}

Description:
{{ issue.description }}
```

Notes:

- `tracker.api_key` can reference an environment variable with `$VARNAME`.
- `workspace.root` defaults to a temp directory if omitted, but an explicit path is better for real use.
- `server.port` is optional. If omitted, Symphony runs without the dashboard/API.
- `agents.default.command` is required.
- The Markdown body uses [Liquid](https://liquidjs.com/) templating in strict mode. Unknown variables and filters fail fast.

### 3. Start Symphony

Development mode:

```bash
npm run dev -- ./WORKFLOW.md
```

Development mode with dashboard/API enabled on a specific port:

```bash
npm run dev -- ./WORKFLOW.md --port 4020
```

Production-style run from the compiled output:

```bash
node dist/cli.js ./WORKFLOW.md
```

Or:

```bash
node dist/cli.js ./WORKFLOW.md --port 4020
```

CLI usage:

```bash
symphony [path-to-WORKFLOW.md] [--port PORT]
```

If you want the `symphony` command directly in your shell after building:

```bash
npm link
```

## How to use it

1. Point `tracker.project_slug` at the Linear project you want to automate.
2. Put issues into active states such as `Todo` or `In Progress`.
3. Symphony polls Linear, selects eligible issues, and launches the configured backend in a dedicated workspace.
4. Update `WORKFLOW.md` whenever you want to change prompt instructions, polling, routing, hooks, or server settings.
5. Watch logs and, if enabled, use the dashboard/API to inspect current activity.

### Prompt template variables

The `WORKFLOW.md` body can reference these issue fields:

- `issue.id`
- `issue.identifier`
- `issue.title`
- `issue.description`
- `issue.priority`
- `issue.state`
- `issue.branch_name`
- `issue.url`
- `issue.labels`
- `issue.blocked_by`
- `issue.created_at`
- `issue.updated_at`
- `attempt`

Example:

```md
---
tracker:
  kind: linear
  api_key: $LINEAR_API_KEY
  project_slug: your-linear-project
agents:
  default:
    kind: codex
    command: codex app-server
---
Work on {{ issue.identifier }}: {{ issue.title }}.

{% if issue.description %}
Description:
{{ issue.description }}
{% endif %}

Labels: {% for label in issue.labels %}{{ label }} {% endfor %}
Retry attempt: {{ attempt }}
```

## Agent backends

This implementation supports two built-in backend kinds:

### Codex backend

```yaml
agents:
  default:
    kind: codex
    command: codex app-server
```

Useful optional fields:

```yaml
agents:
  default:
    kind: codex
    command: codex app-server
    approval_policy: never
    thread_sandbox: workspaceWrite
    turn_timeout_ms: 3600000
    read_timeout_ms: 5000
    stall_timeout_ms: 300000
```

### Shell backend

Use this for any command-line agent or wrapper script that reads the rendered prompt from stdin and writes progress/results to stdout.

```yaml
agents:
  default:
    kind: shell
    command: claude --print --model claude-opus-4-5
```

You can also pass backend-specific environment variables:

```yaml
agents:
  default:
    kind: shell
    command: ./run-agent.sh
    env:
      ANTHROPIC_API_KEY: $ANTHROPIC_API_KEY
```

## Routing work to different backends

You can define multiple named backends and route by Linear label or issue state.

```yaml
agents:
  default:
    kind: codex
    command: codex app-server
  claude:
    kind: shell
    command: claude --print --model claude-opus-4-5

agent_routing:
  default: default
  by_label:
    "agent:claude": claude
  by_state:
    "in progress": claude
```

Routing precedence:

1. `agent_routing.by_label`
2. `agent_routing.by_state`
3. `agent_routing.default`

## Sample `WORKFLOW.md` for Codex

Use this when your default worker is Codex app-server and you want the built-in dashboard enabled:

```md
---
tracker:
  kind: linear
  api_key: $LINEAR_API_KEY
  project_slug: your-linear-project

polling:
  interval_ms: 30000

workspace:
  root: ~/symphony-workspaces

agent:
  max_concurrent_agents: 4
  max_turns: 20
  max_retry_backoff_ms: 300000

agents:
  default:
    kind: codex
    command: codex app-server
    approval_policy: never
    thread_sandbox: workspaceWrite
    turn_timeout_ms: 3600000
    read_timeout_ms: 5000
    stall_timeout_ms: 300000

server:
  port: 4020
---
You are the implementation agent for {{ issue.identifier }}: {{ issue.title }}.

Repository rules:
- Make the smallest correct change.
- Run the relevant tests for what you changed.
- Leave a clear summary of what changed and how it was verified.

{% if issue.description %}
Issue description:
{{ issue.description }}
{% endif %}

Labels: {% for label in issue.labels %}{{ label }} {% endfor %}
Retry attempt: {{ attempt }}
```

## Sample `WORKFLOW.md` for Claude or another shell backend

Use this when the agent is a CLI command that reads the prompt from stdin and writes output to stdout. The shell backend starts a fresh `bash -lc` process for each turn, so persistent conversation state is the agent's responsibility.

```md
---
tracker:
  kind: linear
  api_key: $LINEAR_API_KEY
  project_slug: your-linear-project

workspace:
  root: ~/symphony-workspaces

hooks:
  after_create: git status
  before_run: test -f package-lock.json && npm ci || true
  after_run: git status --short

agents:
  default:
    kind: shell
    command: claude --print --model claude-opus-4-5
    turn_timeout_ms: 1800000
    stall_timeout_ms: 300000
    env:
      ANTHROPIC_API_KEY: $ANTHROPIC_API_KEY

agent_routing:
  default: default
---
You are working on {{ issue.identifier }}: {{ issue.title }}.

Follow the repository instructions exactly.

{% if issue.description %}
Description:
{{ issue.description }}
{% endif %}

If you make code changes, report:
1. what changed
2. what tests or checks you ran
3. any remaining risks
```


## Hooks and workspaces

Workspaces live under `workspace.root`. Hooks run with the workspace as the current working directory.

```yaml
workspace:
  root: ~/symphony-workspaces

hooks:
  after_create: git status
  before_run: npm install
  after_run: git status --short
  before_remove: echo "removing workspace"
  timeout_ms: 600000
```

Notes:

- Hooks run through `sh -lc`.
- Shell backend commands run through `bash -lc`.
- Long-running or dangerous hooks can block the service, so keep them deliberate.

## Dashboard and API

If you set `server.port` or pass `--port`, Symphony starts an HTTP server bound to `127.0.0.1`.

Dashboard:

- `GET /`

JSON API:

- `GET /api/v1/state`
- `POST /api/v1/refresh`
- `GET /api/v1/:identifier`

Example:

```bash
curl http://127.0.0.1:4020/api/v1/state
curl -X POST http://127.0.0.1:4020/api/v1/refresh
curl http://127.0.0.1:4020/api/v1/ENG-123
```

Important: this server listens on loopback only by default. For remote access, place a reverse proxy on the same host or use SSH port forwarding.

## Docker deployment

> This repository does not currently ship a Dockerfile. The example below is a straightforward way to containerize the compiled service.

Docker is a good fit when you want to run Symphony as a single background process with mounted configuration and workspaces. The safest default is to treat it as a headless worker service. The built-in HTTP dashboard binds to `127.0.0.1`; that is fine inside a VM or bare host, but it is awkward to publish from a container unless you use host networking on Linux.

### Example Dockerfile

```dockerfile
FROM node:22-slim AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci

FROM node:22-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/src ./src
CMD ["node", "dist/cli.js", "/config/WORKFLOW.md"]
```

Build it:

```bash
docker build -t symphony-ts .
```

### Run it with bind mounts

```bash
mkdir -p "$HOME/symphony-workspaces"

docker run -d --name symphony \
  --restart unless-stopped \
  -e LINEAR_API_KEY="$LINEAR_API_KEY" \
  -v "$PWD/WORKFLOW.md:/config/WORKFLOW.md:ro" \
  -v "$HOME/symphony-workspaces:/workspaces" \
  symphony-ts
```

If you containerize the service, set `workspace.root` inside `WORKFLOW.md` to the mounted path, for example:

```yaml
workspace:
  root: /workspaces
```

### If you need the dashboard from Docker

Because the HTTP server listens on `127.0.0.1`, normal `-p 4020:4020` publishing is not enough in this implementation. Practical options are:

- run the container with Linux host networking and keep access restricted at the host or proxy layer
- use the container only for the worker service and inspect logs instead of exposing the dashboard
- run Symphony directly on the host or VM when dashboard access matters

For Linux host networking, point Symphony at a port in `WORKFLOW.md` or pass `--port`, then start it like this:

```bash
docker run -d --name symphony \
  --restart unless-stopped \
  --network host \
  -e LINEAR_API_KEY="$LINEAR_API_KEY" \
  -v "$PWD/WORKFLOW.md:/config/WORKFLOW.md:ro" \
  -v "$HOME/symphony-workspaces:/workspaces" \
  symphony-ts \
  node dist/cli.js /config/WORKFLOW.md --port 4020
```

### Example Compose service

```yaml
services:
  symphony:
    image: symphony-ts
    restart: unless-stopped
    environment:
      LINEAR_API_KEY: ${LINEAR_API_KEY}
    volumes:
      - ./WORKFLOW.md:/config/WORKFLOW.md:ro
      - ${HOME}/symphony-workspaces:/workspaces
```

## Running as a local service


On Linux, a simple `systemd` user service works well.

### 1. Build the project

```bash
npm ci
npm run build
```

### 2. Create an environment file

```bash
mkdir -p ~/.config/symphony
cat > ~/.config/symphony/env <<'EOF'
LINEAR_API_KEY=your-linear-api-key
EOF
chmod 600 ~/.config/symphony/env
```

### 3. Create a user service

Create `~/.config/systemd/user/symphony.service`:

```ini
[Unit]
Description=Symphony TypeScript service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/absolute/path/to/symphony
EnvironmentFile=%h/.config/symphony/env
ExecStart=/usr/bin/env node /absolute/path/to/symphony/dist/cli.js /absolute/path/to/your/WORKFLOW.md --port 4020
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

### 4. Enable and start it

```bash
systemctl --user daemon-reload
systemctl --user enable --now symphony
systemctl --user status symphony
journalctl --user -u symphony -f
```

If you want the user service to keep running without an interactive login session:

```bash
loginctl enable-linger "$USER"
```

## Deploying to an EC2 instance

A simple EC2 deployment is just: install Node, clone the repo, build it, provide `WORKFLOW.md`, and run the same compiled service under `systemd`.

### Recommended shape

- OS: Ubuntu 24.04 LTS or Amazon Linux 2023
- Process manager: `systemd`
- Access to dashboard/API: Nginx reverse proxy or SSH tunnel
- Secrets: environment file readable only by the service user

### 1. Provision the instance

- Create an EC2 instance
- Attach an IAM role only if you need AWS access for your hooks or agent commands
- Allow SSH from trusted IPs only
- If you plan to expose the dashboard, allow 80/443 to trusted sources and keep the internal Symphony port private

### 2. Install runtime dependencies

Example for Ubuntu:

```bash
sudo apt-get update
sudo apt-get install -y git curl nginx
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

### 3. Create a dedicated service user

```bash
sudo useradd --create-home --shell /bin/bash symphony
sudo mkdir -p /opt/symphony
sudo chown symphony:symphony /opt/symphony
```

### 4. Deploy the code

```bash
sudo -u symphony git clone https://github.com/your-org/your-repo.git /opt/symphony/app
cd /opt/symphony/app
sudo -u symphony npm ci
sudo -u symphony npm run build
```

Create `/opt/symphony/app/WORKFLOW.md` and an env file such as `/etc/symphony.env`:

```bash
sudo sh -c 'cat > /etc/symphony.env <<EOF
LINEAR_API_KEY=your-linear-api-key
EOF'
sudo chmod 600 /etc/symphony.env
```

### 5. Create a system service

Create `/etc/systemd/system/symphony.service`:

```ini
[Unit]
Description=Symphony TypeScript service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=symphony
Group=symphony
WorkingDirectory=/opt/symphony/app
EnvironmentFile=/etc/symphony.env
ExecStart=/usr/bin/env node /opt/symphony/app/dist/cli.js /opt/symphony/app/WORKFLOW.md --port 4020
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Then enable it:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now symphony
sudo systemctl status symphony
sudo journalctl -u symphony -f
```

### 6. Optionally expose the dashboard safely

Symphony itself binds to `127.0.0.1`, which is a good default. To access it remotely, either:

- use SSH port forwarding:

```bash
ssh -L 4020:127.0.0.1:4020 ubuntu@your-ec2-host
```

- or put Nginx in front of it:

```nginx
server {
    listen 80;
    server_name your-hostname;

    location / {
        proxy_pass http://127.0.0.1:4020;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

For internet-facing access, add TLS and authentication at the proxy layer.

## Running multiple Symphony instances

Yes. Each Symphony process can start with its own `WORKFLOW.md` path:

```bash
node dist/cli.js /etc/symphony/team-a.WORKFLOW.md --port 4021
node dist/cli.js /etc/symphony/team-b.WORKFLOW.md --port 4022
```

This works because the workflow path is a CLI argument and each process keeps its loaded config in its own memory space. In practice, treat each Symphony instance as an independent worker service with its own configuration, secrets, workspace root, and optional HTTP port.

Keep these distinct per instance:

- `WORKFLOW.md` path
- `workspace.root`
- `server.port`
- environment file or secret source
- service name and log stream

Important limitation: there is no cross-process coordination between multiple Symphony services. Dispatch state is process-local and in-memory, so two different Symphony processes can both try to work the same Linear issue if they watch the same queue.

Safe ways to split work:

- a different `tracker.project_slug` per instance
- different non-overlapping `tracker.active_states` per instance
- different hosts or workspace roots when you want stronger operational separation

Not safe today:

- two instances pointed at the same Linear project and same active states
- relying on `agent_routing.by_label` to partition work across services
- sharing the same `workspace.root` unless you are certain the issue sets never overlap

A practical systemd pattern is one unit per queue, for example `symphony-team-a.service` and `symphony-team-b.service`, each with its own workflow file and env file. If you want a reusable template, a service like this works well:

```ini
[Unit]
Description=Symphony instance %i
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/symphony/app
EnvironmentFile=/etc/symphony/%i.env
ExecStart=/usr/bin/env node /opt/symphony/app/dist/cli.js /etc/symphony/%i.WORKFLOW.md
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Example instance files:

- `/etc/symphony/team-a.env`
- `/etc/symphony/team-a.WORKFLOW.md`
- `/etc/symphony/team-b.env`
- `/etc/symphony/team-b.WORKFLOW.md`

Then enable them independently:

```bash
sudo systemctl enable --now symphony@team-a
sudo systemctl enable --now symphony@team-b
```

If you run multiple instances on one host, give each instance a unique `server.port` if you enable the dashboard/API. Otherwise omit `server.port` and run them as headless workers.


## Production hardening notes

This project runs agent commands and optional shell hooks against real repositories. Treat the host as execution infrastructure, not just a static app server.

Recommended baseline controls:

- run Symphony as a dedicated non-root user
- keep `WORKFLOW.md`, environment files, and workspace roots owned by that service user
- use a separate workspace disk or path with enough free space for clones, builds, and artifacts
- keep secrets in environment files or a secret manager, not in `WORKFLOW.md`
- prefer loopback-only access plus SSH tunneling or an authenticated reverse proxy for the dashboard
- review every hook and backend command as code execution, because that is what they are
- keep agent commands explicit and pinned; avoid shell aliases or interactive profiles that change behavior
- send stderr logs to a collector such as journald or CloudWatch and alert on repeated startup or tracker failures
- back up or version-control `WORKFLOW.md`, since it is operational policy as well as prompt content

Operational cautions:

- `hooks.before_run: npm install` will execute arbitrary package lifecycle scripts; use it only in trusted repositories
- shell backends run through `bash -lc`, so shell init files can affect behavior if the host environment injects them
- the built-in HTTP server is intentionally loopback-only; do not weaken that by exposing it directly to the internet
- if you let agents write into long-lived workspaces, add a cleanup policy for stale branches, node_modules trees, and build artifacts

If you need stricter isolation, prefer a VM-per-run or container-per-run model around the workspaces rather than expanding hook privileges on a shared host.

## Validation and troubleshooting


Run the checks used in this repo:

```bash
npm test
npm run typecheck
npm run build
```

Common startup failures:

- `workflow file not found`: the CLI path is wrong
- `missing_tracker_api_key`: `tracker.api_key` resolved to an empty value
- `missing_tracker_project_slug`: set `tracker.project_slug`
- `missing_default_agent_command`: define `agents.default.command`
- unknown template variable/filter: fix the Liquid template in `WORKFLOW.md`

Logs are written to stderr in a structured `key=value` format, which works well with `journalctl`, CloudWatch Agent, or other log collectors.

## Project layout

```text
src/cli.ts              CLI entrypoint
src/service.ts          service startup and shutdown
src/config/             workflow parsing and config validation
src/tracker/            Linear client and GraphQL queries
src/orchestrator/       polling, dispatch, retries, state tracking
src/workspace/          workspace creation, safety checks, hooks
src/agent/              codex and shell backends
src/http/               dashboard and JSON API
```

## Notes on compatibility with upstream Symphony

The upstream OpenAI repository defines Symphony at a spec level and also ships an experimental Elixir reference implementation. This repository is a TypeScript implementation of that idea, tuned for Node.js environments and local service-style deployment.
