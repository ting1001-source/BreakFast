# Table Order App

A table-ordering app: diners browse a photo menu, add items to a cart, enter
their table number, and send the order. A password-protected admin panel lets
staff add menu items and watch incoming orders arrive live.

This version has its own Node/Express backend and stores data as JSON files
on disk, so it can run anywhere Node runs — including Wasmer Edge with a
persistent volume, which is what `app.yaml` here is set up for.

## How storage works

- `menu.json` and `orders.json` live under the directory named by the
  `DATA_DIR` environment variable (defaults to `./data` locally).
- On Wasmer Edge, `app.yaml` mounts a persistent volume at `/data` and sets
  `DATA_DIR=/data`, so that directory — and its data — survives restarts and
  redeploys.
- Writes to each file are serialized in-process so concurrent requests can't
  corrupt a file.

**Caveat on scaling:** this in-process write queue only protects against
concurrent writes from a *single* running instance. If your Wasmer app scales
out to multiple instances, two instances could write `menu.json` or
`orders.json` at close to the same time. For the order volumes a small
restaurant app sees, this is unlikely to matter, but if you expect heavy
concurrent traffic, either configure the app to run a single instance (see
Wasmer's scaling docs) or move to an auto-provisioned database (Wasmer can
attach a managed Postgres/MySQL via the `capabilities.database` field in
`app.yaml` — ask if you'd like the backend rewritten to use that instead of
JSON files).

## Running locally

```bash
npm install
npm start
```

Then open http://localhost:8080. Data is saved under `./data/`.

To use a different admin password locally:

```bash
ADMIN_PASSWORD=your-password npm start
```

## Deploying to Wasmer Edge

1. Install the Wasmer CLI and log in, if you haven't already:
   ```bash
   wasmer login
   ```
2. Open `app.yaml` and:
   - Set `owner` to your Wasmer username or namespace (`wasmer whoami`).
   - Change `name` to whatever you want your app called.
   - Change the `ADMIN_PASSWORD` value under `env` to your own password —
     this keeps the real password out of the source code itself.
3. Deploy from this directory:
   ```bash
   wasmer deploy
   ```
4. Wasmer will print a URL like `https://<app-name>-<owner>.wasmer.app`. The
   order view is the default tab; staff tap **Admin** and enter the password.

### Changing the admin password later

Edit the `ADMIN_PASSWORD` value in `app.yaml` and run `wasmer deploy` again.
You don't need to touch any code.

### Checking the data volume

From your app's dashboard on wasmer.io, open the **Storage** tab to browse
`menu.json` and `orders.json`, or enable S3 access to pull/back them up with
any S3-compatible client (see Wasmer's volumes docs).

## Project structure

```
server.js        Express server + JSON REST API + file-based persistence
public/index.html Front-end (menu, cart, admin panel) — talks to the API
package.json      Dependencies (just Express) and the start script
app.yaml          Wasmer Edge app config: volume mount, env vars
```
