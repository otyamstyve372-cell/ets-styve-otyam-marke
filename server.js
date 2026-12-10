const express = require("express");
const helmet = require("helmet");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const path = require("path");

const app = express();
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "100kb" }));
app.use(express.static(path.join(__dirname, "public")));

const required = ["DATABASE_URL", "JWT_SECRET"];
for (const key of required) {
  if (!process.env[key]) console.warn(`ATTENTION: variable ${key} non configurée.`);
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes("localhost") ? false : { rejectUnauthorized: false }
});
const COMMISSION_FCFA = 150;

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('customer','merchant','courier','admin')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS products (
      id BIGSERIAL PRIMARY KEY,
      merchant_id BIGINT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      price_fcfa INTEGER NOT NULL CHECK (price_fcfa >= 0),
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY,
      customer_id BIGINT NOT NULL REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','confirmed','preparing','shipped','delivered','cancelled')),
      delivery_fee_fcfa INTEGER NOT NULL DEFAULT 0,
      subtotal_fcfa INTEGER NOT NULL,
      commission_fcfa INTEGER NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL DEFAULT 'cash'
        CHECK (payment_method IN ('cash','orange_money_pending','mtn_money_pending')),
      delivery_city TEXT NOT NULL,
      delivery_area TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id BIGINT NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_fcfa INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS delivery_fees (
      id BIGSERIAL PRIMARY KEY,
      city TEXT NOT NULL,
      area TEXT NOT NULL,
      fee_fcfa INTEGER NOT NULL CHECK (fee_fcfa >= 0),
      UNIQUE(city, area)
    );
  `);
}
function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  try {
    if (!token) throw new Error("missing");
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: "Connexion requise." });
  }
}
function roles(...allowed) {
  return (req, res, next) => allowed.includes(req.user.role)
    ? next() : res.status(403).json({ error: "Accès non autorisé." });
}
const asyncRoute = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);

app.get("/api/health", (req,res) => res.json({ ok: true, app: "ETS STYVE OTYAM ET FILS MARKET" }));

app.post("/api/register", asyncRoute(async (req,res) => {
  const { name, phone, password, role = "customer" } = req.body;
  if (!name || !phone || !password || password.length < 8)
    return res.status(400).json({ error: "Nom, téléphone et mot de passe (8 caractères minimum) requis." });
  if (!["customer","merchant","courier"].includes(role))
    return res.status(400).json({ error: "Rôle invalide." });
  const hash = await bcrypt.hash(password, 12);
  try {
    const result = await pool.query(
      "INSERT INTO users(name,phone,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,name,phone,role",
      [name, phone, hash, role]
    );
    res.status(201).json({ user: result.rows[0] });
  } catch (e) {
    if (e.code === "23505") return res.status(409).json({ error: "Ce numéro est déjà inscrit." });
    throw e;
  }
}));

app.post("/api/login", asyncRoute(async (req,res) => {
  const { phone, password } = req.body;
  const result = await pool.query("SELECT * FROM users WHERE phone=$1", [phone]);
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(password || "", user.password_hash)))
    return res.status(401).json({ error: "Identifiants incorrects." });
  const token = jwt.sign({ id: user.id, role: user.role, name: user.name },
    process.env.JWT_SECRET, { expiresIn: "12h" });
  res.json({ token, user: { id:user.id, name:user.name, phone:user.phone, role:user.role } });
}));

app.get("/api/products", asyncRoute(async (req,res) => {
  const r = await pool.query(
    "SELECT p.id,p.name,p.description,p.price_fcfa,p.stock,u.name AS merchant FROM products p JOIN users u ON u.id=p.merchant_id WHERE p.active=TRUE AND p.stock>0 ORDER BY p.created_at DESC"
  );
  res.json(r.rows);
}));
app.post("/api/products", auth, roles("merchant","admin"), asyncRoute(async (req,res) => {
  const { name, description="", price_fcfa, stock=0 } = req.body;
  if (!name || !Number.isInteger(price_fcfa) || price_fcfa < 0 || !Number.isInteger(stock) || stock < 0)
    return res.status(400).json({ error: "Vérifiez le nom, le prix et le stock." });
  const r = await pool.query(
    "INSERT INTO products(merchant_id,name,description,price_fcfa,stock) VALUES($1,$2,$3,$4,$5) RETURNING *",
    [req.user.id,name,description,price_fcfa,stock]
  );
  res.status(201).json(r.rows[0]);
}));

app.post("/api/orders", auth, roles("customer"), asyncRoute(async (req,res) => {
  const { items, delivery_city, delivery_area, payment_method="cash" } = req.body;
  if (!Array.isArray(items) || !items.length || !delivery_city || !delivery_area)
    return res.status(400).json({ error: "Commande ou adresse incomplète." });
  if (!["cash","orange_money_pending","mtn_money_pending"].includes(payment_method))
    return res.status(400).json({ error: "Mode de paiement invalide." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let subtotal = 0;
    const cleanItems = [];
    for (const item of items) {
      const qty = Number(item.quantity);
      if (!Number.isInteger(qty) || qty < 1) throw new Error("Quantité invalide.");
      const p = await client.query("SELECT id,price_fcfa,stock FROM products WHERE id=$1 AND active=TRUE FOR UPDATE", [item.product_id]);
      if (!p.rowCount || p.rows[0].stock < qty) throw new Error("Produit indisponible ou stock insuffisant.");
      subtotal += p.rows[0].price_fcfa * qty;
      cleanItems.push({ id:p.rows[0].id, qty, price:p.rows[0].price_fcfa });
    }
    const fee = await client.query("SELECT fee_fcfa FROM delivery_fees WHERE lower(city)=lower($1) AND lower(area)=lower($2)", [delivery_city,delivery_area]);
    const deliveryFee = fee.rowCount ? fee.rows[0].fee_fcfa : 0;
    const order = await client.query(
      "INSERT INTO orders(customer_id,subtotal_fcfa,delivery_fee_fcfa,delivery_city,delivery_area,payment_method) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,status,subtotal_fcfa,delivery_fee_fcfa",
      [req.user.id,subtotal,deliveryFee,delivery_city,delivery_area,payment_method]
    );
    for (const item of cleanItems) {
      await client.query("INSERT INTO order_items(order_id,product_id,quantity,unit_price_fcfa) VALUES($1,$2,$3,$4)",
        [order.rows[0].id,item.id,item.qty,item.price]);
      await client.query("UPDATE products SET stock=stock-$1 WHERE id=$2",[item.qty,item.id]);
    }
    await client.query("COMMIT");
    res.status(201).json({ ...order.rows[0], message:"Commande enregistrée. Aucun paiement en ligne n'a été encaissé." });
  } catch (e) {
    await client.query("ROLLBACK");
    res.status(400).json({ error:e.message });
  } finally { client.release(); }
}));

app.get("/api/orders", auth, asyncRoute(async (req,res) => {
  let sql = "SELECT o.* FROM orders o";
  const params = [];
  if (req.user.role === "customer") { sql += " WHERE customer_id=$1"; params.push(req.user.id); }
  else if (req.user.role !== "admin") return res.status(403).json({error:"Fonction non disponible pour ce rôle."});
  sql += " ORDER BY created_at DESC";
  const r = await pool.query(sql,params);
  res.json(r.rows);
}));
app.patch("/api/orders/:id/status", auth, roles("admin"), asyncRoute(async (req,res) => {
  const { status } = req.body;
  if (!["confirmed","preparing","shipped","delivered","cancelled"].includes(status))
    return res.status(400).json({error:"Statut invalide."});
  const r = await pool.query(
    "UPDATE orders SET status=$1, commission_fcfa=CASE WHEN $1='delivered' THEN $2 ELSE 0 END WHERE id=$3 RETURNING *",
    [status,COMMISSION_FCFA,req.params.id]
  );
  if (!r.rowCount) return res.status(404).json({error:"Commande introuvable."});
  res.json(r.rows[0]);
}));
app.put("/api/admin/delivery-fees", auth, roles("admin"), asyncRoute(async (req,res) => {
  const { city, area, fee_fcfa } = req.body;
  if (!city || !area || !Number.isInteger(fee_fcfa) || fee_fcfa < 0)
    return res.status(400).json({error:"Ville, quartier et tarif valide requis."});
  const r = await pool.query(
    "INSERT INTO delivery_fees(city,area,fee_fcfa) VALUES($1,$2,$3) ON CONFLICT(city,area) DO UPDATE SET fee_fcfa=EXCLUDED.fee_fcfa RETURNING *",
    [city,area,fee_fcfa]
  );
  res.json(r.rows[0]);
}));

app.get("*", (req,res) => res.sendFile(path.join(__dirname,"public","index.html")));
app.use((err,req,res,next) => {
  console.error(err);
  res.status(500).json({error:"Erreur serveur. Réessayez plus tard."});
});
const port = process.env.PORT || 3000;
initDb().then(() => app.listen(port, () => console.log(`Marketplace active sur le port ${port}`)))
  .catch(err => { console.error("Échec initialisation base de données:",err); process.exit(1); });
