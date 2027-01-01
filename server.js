// Table Order App — backend
// Serves the static front-end and a small JSON REST API backed by files
// on a persistent volume, so data survives restarts and redeploys.

const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.use(express.json());

// ---- Config ---------------------------------------------------------

// Where persistent data lives. On Wasmer Edge this should be the mount
// path of a volume declared in app.yaml (see that file's "volumes"
// section) so writes survive redeploys and restarts. Locally it just
// falls back to a ./data folder next to this file.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const MENU_FILE = path.join(DATA_DIR, "menu.json");
const ORDERS_FILE = path.join(DATA_DIR, "orders.json");

// Change this by setting the ADMIN_PASSWORD environment variable in
// production instead of editing the code.
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "SUN330JY";

const PORT = process.env.PORT || 8080;

// ---- Tiny JSON-file store with a write queue -------------------------
// A real database is the better long-term answer (Wasmer can also
// auto-provision Postgres/MySQL — see the README), but for a small,
// low-traffic order board, two JSON files on a persistent volume are
// simple and robust enough. The write queue below serializes writes so
// concurrent requests can't corrupt a file by writing at the same time.

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// One write queue per file keeps concurrent writers from interleaving.
const queues = new Map();
function queued(file, fn) {
  const prev = queues.get(file) || Promise.resolve();
  const next = prev.then(fn, fn).catch((e) => {
    console.error("Store error on", file, e);
  });
  queues.set(file, next);
  return next;
}

ensureDataDir();
if (!fs.existsSync(MENU_FILE)) writeJsonAtomic(MENU_FILE, []);
if (!fs.existsSync(ORDERS_FILE)) writeJsonAtomic(ORDERS_FILE, []);

function getMenu() {
  return readJson(MENU_FILE, []);
}
function getOrders() {
  return readJson(ORDERS_FILE, []);
}

// ---- Admin auth -------------------------------------------------------
// Simple shared-password check via a header, checked on the server (not
// just in the browser) so it actually gates write access.
function requireAdmin(req, res, next) {
  const supplied = req.get("x-admin-password") || "";
  if (supplied !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: "Invalid admin password" });
  }
  next();
}

// ---- API ---------------------------------------------------------------

// Lets the front-end check a password without side effects.
app.post("/api/admin/verify", requireAdmin, (req, res) => {
  res.json({ ok: true });
});

// Menu
app.get("/api/menu", (req, res) => {
  res.json(getMenu());
});

app.post("/api/menu", requireAdmin, (req, res) => {
  const { name, price, image } = req.body || {};
  const priceNum = Number(price);
  if (!name || typeof name !== "string" || !name.trim()) {
    return res.status(400).json({ error: "Name is required" });
  }
  if (!Number.isFinite(priceNum) || priceNum < 0) {
    return res.status(400).json({ error: "Price must be a non-negative number" });
  }
  queued(MENU_FILE, () => {
    const menu = getMenu();
    const item = {
      id: crypto.randomUUID(),
      name: name.trim(),
      price: priceNum,
      image: typeof image === "string" ? image.trim() : "",
      createdAt: Date.now(),
    };
    menu.push(item);
    writeJsonAtomic(MENU_FILE, menu);
    res.json(item);
  });
});

app.delete("/api/menu/:id", requireAdmin, (req, res) => {
  queued(MENU_FILE, () => {
    const menu = getMenu();
    const next = menu.filter((m) => m.id !== req.params.id);
    writeJsonAtomic(MENU_FILE, next);
    res.json({ ok: true });
  });
});

// Orders
app.get("/api/orders", (req, res) => {
  res.json(getOrders());
});

app.post("/api/orders", (req, res) => {
  const { table, items } = req.body || {};
  if (!table || typeof table !== "string" || !table.trim()) {
    return res.status(400).json({ error: "Table number is required" });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "Order must include at least one item" });
  }
  queued(ORDERS_FILE, () => {
    // Recompute line prices from the current menu server-side, so a
    // tampered client request can't set its own prices.
    const menu = getMenu();
    const menuById = Object.fromEntries(menu.map((m) => [m.id, m]));
    const resolvedItems = [];
    for (const it of items) {
      const menuItem = menuById[it.id];
      const qty = Math.max(1, Math.floor(Number(it.qty) || 1));
      if (!menuItem) continue;
      resolvedItems.push({
        id: menuItem.id,
        name: menuItem.name,
        price: menuItem.price,
        qty,
      });
    }
    if (resolvedItems.length === 0) {
      return res.status(400).json({ error: "No valid items in order" });
    }
    const total = resolvedItems.reduce((s, it) => s + it.price * it.qty, 0);
    const order = {
      id: crypto.randomUUID(),
      table: table.trim(),
      items: resolvedItems,
      total,
      status: "new",
      createdAt: Date.now(),
    };
    const orders = getOrders();
    orders.push(order);
    writeJsonAtomic(ORDERS_FILE, orders);
    res.json(order);
  });
});

app.patch("/api/orders/:id", requireAdmin, (req, res) => {
  const { status } = req.body || {};
  if (status !== "new" && status !== "done") {
    return res.status(400).json({ error: "Status must be 'new' or 'done'" });
  }
  queued(ORDERS_FILE, () => {
    const orders = getOrders();
    const order = orders.find((o) => o.id === req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });
    order.status = status;
    writeJsonAtomic(ORDERS_FILE, orders);
    res.json(order);
  });
});

// ---- Static front-end ---------------------------------------------------
app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`Table order app listening on port ${PORT}`);
  console.log(`Data directory: ${DATA_DIR}`);
});
