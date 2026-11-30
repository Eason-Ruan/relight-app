# Relight API

On the course Windows computer, double-click `Development/Start-Cloud-Server.cmd`. The database and objects are stored in `Development/data/cloud-server`. The service defaults to `http://127.0.0.1:3000`. Press Ctrl+C to stop it.

On macOS, start the API from the repository root. In Windows PowerShell, use `pnpm.cmd` in place of `pnpm`.

~~~sh
pnpm server:build
pnpm server:start
~~~

When the commands run without `RELIGHT_SERVER_DATA`, the server stores data in the Git-ignored `artifacts/cloud-data` directory. On the course computer, use the launcher to keep server data separate from build output.

- `GET /health` is public.
- The product app requires a working email account on first launch. Follow the email sign-in instructions below for a self-hosted API. Set `APPLE_AUDIENCE` when enabling Sign in with Apple.
- Copy the root `.env.example` to `.env` and fill in your development settings. Keep `.env` out of Git. The server start command reads it.
- The deployment record describes the HTTPS API on ECS using systemd and Nginx. Docker is provided as an alternative template. The deployment described in that record disables Sign in with Apple. [Deployment record](../docs/handoff/2026-11-10-integration-deployment.md)
- See the [HTTP API v1 reference](../docs/api/cloud-v1.md) for endpoints and errors and the [milestone IV handoff](../docs/business/milestone-iv.md) for behavior details.

## Environment

Use the Node and pnpm versions pinned in `.node-version` and `packageManager`. The compiled server bundles Nodemailer and runs independently of Expo and React Native.

Run a single API instance in production on persistent storage. The database contains session hashes, and the objects directory holds private user photos and maps. Serve that data through the API with bearer-token authorization. Keep the objects directory outside public static hosting.

## Email sign-in

For testing against the team's API, use a test email account provided by the team. For a self-hosted service, set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, and `EMAIL_CODE_SECRET` in the server's private `.env`. The email-code secret must be at least 32 characters long. `/health` can respond successfully before email is configured, so verify code delivery and sign-in separately. [Deployment environment example](deploy/.env.example)

The local API binds to `127.0.0.1:3000` by default. To let an iPhone reach an API on your Mac, set `HOST` in the server's `.env` to the Mac's LAN address and configure the API origin in the app. [Product README](../LightStudioRN/README.md)

## Deploying to a server

`server/Dockerfile`, `deploy/compose.yaml`, and `deploy/Caddyfile` are deployment templates awaiting validation on a server. The Windows launcher runs the Node service directly.

On the server, copy `server/deploy/.env.example` to `server/deploy/.env`, then set the team's Apple bundle ID and your API domain. Point the domain's DNS at the server. The HTTPS profile uses ports 80 and 443.

~~~sh
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml --profile https up -d --build
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml ps
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml logs --tail=100 api
~~~

The API's port 3000 is published only on the host loopback interface. Caddy connects over the container network. The images currently use the official Node 26 Debian slim image and the Caddy 2 major-version tag. For a production release, review each image and pin its digest.

The service runs as the container's `node` user. It stores data in the named `relight-data` volume. Keep the volume during upgrades and use Compose commands that preserve it. Before upgrading, stop writes and back up the database and objects. Keep the previous image and backup for rollback. The server rejects databases from newer schema versions. Use a compatible backup when rolling back.

A future move to MySQL or PostgreSQL would require a server-side storage migration. The mobile app would continue to use SQLite. The current setup has no dependency on automatic synchronization between SQL files.

## Runtime configuration

| Variable | Purpose |
| --- | --- |
| `HOST` | Defaults to `127.0.0.1`, or `0.0.0.0` in the container |
| `PORT` | Defaults to `3000` |
| `RELIGHT_SERVER_DATA` | Persistent directory for the private database and objects |
| `APPLE_AUDIENCE` | iOS bundle ID used for Sign in with Apple |
| `APPLE_LOGIN_ENABLED` | Set to `false` to disable Apple challenges and sign-in. Configure the team before enabling it |
| `NODE_ENV` | `production` requires `APPLE_AUDIENCE` when Apple sign-in is enabled |
| `EXPO_PUBLIC_API_URL` | Mobile app API origin. Server authorization is configured separately |

Keep Apple private keys, user identity tokens, and service session tokens out of chat and Git. The server verifies Apple identity tokens with Apple's public keys.

Request logs include fields such as `requestId`, `method`, and `status`. They omit authorization headers, Apple tokens, uploads, and project bodies. The app keeps its outbox when a request fails. Use status codes and server error codes to trace failed requests.

## Verification

~~~sh
pnpm typecheck
pnpm server:build
pnpm server:smoke
pnpm test:cloud
~~~

The smoke test starts the compiled service, checks `/health` and the expected `401` response, then stops the service and cleans up its isolated temporary database. The full suite uses test data.

[Node SQLite](https://nodejs.org/api/sqlite.html) · [Official Node container](https://github.com/nodejs/docker-node) · [Expo Apple Authentication](https://docs.expo.dev/versions/latest/sdk/apple-authentication/) · [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/)

## Milestone V maintenance and handoff

After building, run `pnpm server:maintenance --help` for `check-data`, `backup`, `verify`, and `restore`. Stop all writers before running maintenance. The service and maintenance commands share a data directory lock. Restore writes to a new directory. The service rejects incomplete restore directories.

Maintenance logs include `durationMs` and failure codes alongside other redacted fields. [Database maintenance](../docs/ops/database-maintenance.md) · [Deployment and rollback](../docs/ops/deployment.md) · [API troubleshooting](../docs/ops/api-debugging.md) · [Contributor setup](../docs/handoff/README.md)
