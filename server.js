const express = require('express');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const db = require('./db');
const WILAYAS = require('./wilayas');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

// Identifiants admin : lus dans le fichier .env (voir npm start)
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

// Sans identifiants dans le fichier .env, le serveur refuse de démarrer
if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
  console.error('ADMIN_EMAIL et ADMIN_PASSWORD doivent être définis dans le fichier .env.');
  process.exit(1);
}
app.use(express.json());

// ---------- Sessions admin (enregistrées dans la base) ----------
const SESSION_DURATION = 8 * 60 * 60 * 1000; // 8 heures
const attempts = new Map();                  // ip -> { count, resetAt }

// On ne stocke jamais le jeton lui-même, seulement son empreinte
const hashToken = t => crypto.createHash('sha256').update(String(t)).digest('hex');

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(part => {
    const [k, ...v] = part.trim().split('=');
    if (k) out[k] = decodeURIComponent(v.join('='));
  });
  return out;
}

function isAdmin(req) {
  const token = parseCookies(req).admin_session;
  if (!token) return false;
  const row = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(hashToken(token));
  if (!row) return false;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    return false;
  }
  return true;
}

function requireAdmin(req, res, next) {
  if (isAdmin(req)) return next();
  res.status(401).json({ error: 'Non connecté' });
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// ---------- Couleurs et tailles ----------
const SIZES = ['S', 'M', 'L', 'XL', 'XXL'];

// Ajoute la liste des variantes (couleur, taille, stock) à chaque produit
function attachVariants(products) {
  if (products.length === 0) return products;
  const ids = products.map(p => p.id);
  const marks = ids.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT id, product_id, color, size, stock FROM product_variants
     WHERE product_id IN (${marks}) ORDER BY product_id, id`
  ).all(...ids);

  const byProduct = new Map();
  for (const r of rows) {
    if (!byProduct.has(r.product_id)) byProduct.set(r.product_id, []);
    byProduct.get(r.product_id).push({ id: r.id, color: r.color, size: r.size, stock: r.stock });
  }
  return products.map(p => ({ ...p, variants: byProduct.get(p.id) || [] }));
}

// Vérifie la liste des variantes envoyée par l'admin
function cleanVariants(list) {
  if (!Array.isArray(list)) return { variants: null }; // non fournie : on ne touche à rien
  if (list.length > 60) return { error: 'Trop de variantes' };

  const seen = new Set();
  const variants = [];
  for (const v of list) {
    const color = String((v && v.color) || '').trim();
    const size = String((v && v.size) || '').trim().toUpperCase();
    const stock = Number.parseInt(v && v.stock, 10);

    if (!color || color.length > 30) return { error: 'Couleur invalide' };
    if (!SIZES.includes(size)) return { error: 'Taille invalide' };
    if (!Number.isInteger(stock) || stock < 0 || stock > 9999) return { error: 'Stock invalide' };

    const key = color.toLowerCase() + '|' + size;
    if (seen.has(key)) return { error: `Doublon : ${color} ${size}` };
    seen.add(key);
    variants.push({ color, size, stock });
  }
  return { variants };
}

// Met la base en accord avec la liste reçue (ajoute, modifie, supprime)
function syncVariants(productId, variants) {
  const existing = db.prepare('SELECT id, color, size FROM product_variants WHERE product_id = ?').all(productId);
  const keep = new Set(variants.map(v => v.color + '|' + v.size));

  for (const e of existing) {
    if (!keep.has(e.color + '|' + e.size)) {
      db.prepare('DELETE FROM product_variants WHERE id = ?').run(e.id);
    }
  }

  const upsert = db.prepare(`
    INSERT INTO product_variants (product_id, color, size, stock) VALUES (?, ?, ?, ?)
    ON CONFLICT (product_id, color, size) DO UPDATE SET stock = excluded.stock
  `);
  for (const v of variants) upsert.run(productId, v.color, v.size, v.stock);
}

// Si le produit a des variantes, son stock total est la somme de leurs stocks
function refreshStock(productId) {
  const n = db.prepare('SELECT COUNT(*) AS n FROM product_variants WHERE product_id = ?').get(productId).n;
  if (n > 0) {
    db.prepare(`
      UPDATE products
      SET stock = (SELECT COALESCE(SUM(stock), 0) FROM product_variants WHERE product_id = ?)
      WHERE id = ?
    `).run(productId, productId);
  }
}

// ---------- Fichiers publics ----------
app.use('/assets', express.static(path.join(__dirname, 'assets')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Page d'un produit : /produit/12
app.get('/produit/:id', (req, res) => {
  res.sendFile(path.join(__dirname, 'product.html'));
});
// Pages d'aide : /aide/livraison, /aide/retours, /aide/tailles, /aide/contact
app.get('/aide', (req, res) => res.redirect('/aide/livraison'));
app.get('/aide/:page', (req, res) => {
  res.sendFile(path.join(__dirname, 'help.html'));
});

// ---------- Pages admin ----------
app.get('/admin/login', (req, res) => {
  if (isAdmin(req)) return res.redirect('/admin');
  res.sendFile(path.join(__dirname, 'admin', 'login.html'));
});

app.get('/admin', (req, res) => {
  if (!isAdmin(req)) return res.redirect('/admin/login');
  res.sendFile(path.join(__dirname, 'admin', 'dashboard.html'));
});

// ---------- API publique : produits ----------
app.get('/api/products', (req, res) => {
  const { category } = req.query;
  const products = category
    ? db.prepare('SELECT * FROM products WHERE active = 1 AND category = ? ORDER BY id').all(category)
    : db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY id').all();
  res.json(attachVariants(products));
});

// Un seul produit (pour la page produit)
app.get('/api/products/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ error: 'Produit introuvable' });
  const product = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(id);
  if (!product) return res.status(404).json({ error: 'Produit introuvable' });
  res.json(attachVariants([product])[0]);
});

// ---------- API publique : liste des wilayas ----------
const WILAYA_NAMES = new Set(WILAYAS.map(w => w.name));

app.get('/api/wilayas', (req, res) => {
  res.json(WILAYAS);
});

// ---------- API publique : passer une commande ----------
app.post('/api/orders', (req, res) => {
  const b = req.body || {};
  const customer = String(b.customer_name || '').trim();
  const email = String(b.email || '').trim();
  const phone = String(b.phone || '').trim().replace(/[\s.\-()]/g, '').replace(/^(\+213|00213)/, '0');
  const wilaya = String(b.wilaya || '').trim();
  const commune = String(b.commune || '').trim();
  const deliveryType = String(b.delivery_type || '');
  const addressInput = String(b.address || '').trim();

  if (!customer || customer.length > 100) return res.status(400).json({ error: 'Nom invalide' });
  if (!/^0[567]\d{8}$/.test(phone)) return res.status(400).json({ error: 'Numéro de téléphone invalide (mobile algérien attendu)' });
  if (!WILAYA_NAMES.has(wilaya)) return res.status(400).json({ error: 'Wilaya invalide' });
  if (commune.length < 2 || commune.length > 60) return res.status(400).json({ error: 'Commune invalide' });
  if (!['domicile', 'bureau'].includes(deliveryType)) return res.status(400).json({ error: 'Mode de livraison invalide' });
  if (deliveryType === 'domicile' && (addressInput.length < 5 || addressInput.length > 300)) {
    return res.status(400).json({ error: 'Adresse invalide' });
  }
  // L'email est facultatif : s'il est rempli, il doit être valide
  if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 150)) {
    return res.status(400).json({ error: 'Email invalide' });
  }

  const address = deliveryType === 'domicile' ? addressInput : 'Livraison au bureau de livraison';

  if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 20) {
    return res.status(400).json({ error: 'Panier invalide' });
  }

  // Regroupe les lignes identiques (même produit, même couleur, même taille)
  const wanted = new Map();
  for (const item of b.items) {
    const id = Number(item && item.id);
    const qty = Number(item && item.quantity);
    const color = String((item && item.color) || '').trim();
    const size = String((item && item.size) || '').trim().toUpperCase();

    if (!Number.isInteger(id) || !Number.isInteger(qty) || qty < 1 || qty > 10) {
      return res.status(400).json({ error: 'Panier invalide' });
    }
    if (color.length > 30 || size.length > 5) {
      return res.status(400).json({ error: 'Panier invalide' });
    }

    const key = `${id}|${color}|${size}`;
    const line = wanted.get(key);
    wanted.set(key, { id, color, size, qty: (line ? line.qty : 0) + qty });
  }

  db.exec('BEGIN');
  try {
    let total = 0;
    const lines = [];

    for (const w of wanted.values()) {
      const p = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(w.id);
      if (!p) throw new Error('Un produit de votre panier n\'est plus disponible');

      const hasVariants = db.prepare('SELECT COUNT(*) AS n FROM product_variants WHERE product_id = ?').get(p.id).n > 0;
      let variant = null;

      if (hasVariants) {
        if (!w.color || !w.size) throw new Error(`Merci de choisir une couleur et une taille pour « ${p.name} »`);
        variant = db.prepare('SELECT * FROM product_variants WHERE product_id = ? AND color = ? AND size = ?')
          .get(p.id, w.color, w.size);
        if (!variant) throw new Error(`Cette couleur ou cette taille n'existe pas pour « ${p.name} »`);
        if (variant.stock < w.qty) {
          throw new Error(`Stock insuffisant pour « ${p.name} » (${w.color}, ${w.size}), il en reste ${variant.stock}`);
        }
      } else if (p.stock < w.qty) {
        throw new Error(`Stock insuffisant pour « ${p.name} » (reste : ${p.stock})`);
      }

      total += p.price * w.qty;
      lines.push({ p, variant, qty: w.qty });
    }

    total = Math.round(total * 100) / 100;

    const order = db.prepare(`
      INSERT INTO orders (customer_name, email, phone, address, wilaya, commune, delivery_type, total)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(customer, email, phone, address, wilaya, commune, deliveryType, total);
    const orderId = Number(order.lastInsertRowid);

    for (const { p, variant, qty } of lines) {
      db.prepare(`
        INSERT INTO order_items (order_id, product_id, name, price, quantity, color, size)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(orderId, p.id, p.name, p.price, qty, variant ? variant.color : null, variant ? variant.size : null);

      if (variant) {
        db.prepare('UPDATE product_variants SET stock = stock - ? WHERE id = ?').run(qty, variant.id);
      }
      db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(qty, p.id);
    }

    db.exec('COMMIT');
    res.status(201).json({ ok: true, order_id: orderId, total });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({ error: err.message });
  }
});

// ---------- API admin : connexion ----------
app.post('/api/admin/login', (req, res) => {
  const ip = req.ip;
  const now = Date.now();
  const entry = attempts.get(ip);

  // Limite : 5 essais ratés par tranche de 15 minutes
  if (entry && entry.resetAt > now && entry.count >= 5) {
    return res.status(429).json({ error: 'Trop de tentatives. Réessayez plus tard.' });
  }

  const { email, password } = req.body || {};
  const emailOk = typeof email === 'string' && safeEqual(email.trim().toLowerCase(), ADMIN_EMAIL.toLowerCase());
  const passwordOk = typeof password === 'string' && safeEqual(password, ADMIN_PASSWORD);

  if (!emailOk || !passwordOk) {
    const current = entry && entry.resetAt > now ? entry : { count: 0, resetAt: now + 15 * 60 * 1000 };
    current.count++;
    attempts.set(ip, current);
    return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
  }

  attempts.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  db.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)').run(hashToken(token), now + SESSION_DURATION);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie',
    `admin_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DURATION / 1000}${secure}`);
  res.json({ ok: true });
});

app.post('/api/admin/logout', (req, res) => {
  const token = parseCookies(req).admin_session;
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  res.setHeader('Set-Cookie', 'admin_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/admin/me', requireAdmin, (req, res) => {
  res.json({ ok: true });
});

// ---------- API admin : produits ----------
const CATEGORIES = ['robes', 'manteaux', 'hauts'];

// Vérifie et nettoie les données d'un produit
function cleanProduct(body) {
  const b = body || {};
  const name = String(b.name || '').trim();
  const price = Number(b.price);
  const oldPrice = b.old_price === '' || b.old_price == null ? null : Number(b.old_price);
  const stock = Number.parseInt(b.stock ?? 0, 10);

  if (!name || name.length > 100) return { error: 'Nom invalide' };
  if (!Number.isFinite(price) || price < 0) return { error: 'Prix invalide' };
  if (oldPrice !== null && (!Number.isFinite(oldPrice) || oldPrice < 0)) return { error: 'Ancien prix invalide' };
  if (!CATEGORIES.includes(b.category)) return { error: 'Catégorie invalide' };
  if (!Number.isInteger(stock) || stock < 0) return { error: 'Stock invalide' };

  return {
    data: [
      name,
      String(b.description || '').trim().slice(0, 2000),
      price,
      oldPrice,
      b.category,
      String(b.badge || '').trim().slice(0, 30) || null,
      String(b.image || '').trim().slice(0, 200) || null,
      stock,
      b.active === 0 || b.active === false ? 0 : 1,
    ],
  };
}

// Liste de tous les produits (y compris masqués), avec leurs variantes
app.get('/api/admin/products', requireAdmin, (req, res) => {
  res.json(attachVariants(db.prepare('SELECT * FROM products ORDER BY id DESC').all()));
});

// Ajouter un produit
app.post('/api/admin/products', requireAdmin, (req, res) => {
  const { data, error } = cleanProduct(req.body);
  if (error) return res.status(400).json({ error });
  const { variants, error: variantError } = cleanVariants((req.body || {}).variants);
  if (variantError) return res.status(400).json({ error: variantError });

  db.exec('BEGIN');
  try {
    const result = db.prepare(`
      INSERT INTO products (name, description, price, old_price, category, badge, image, stock, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(...data);
    const id = Number(result.lastInsertRowid);

    if (variants) syncVariants(id, variants);
    refreshStock(id);

    db.exec('COMMIT');
    res.status(201).json(attachVariants([db.prepare('SELECT * FROM products WHERE id = ?').get(id)])[0]);
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Modifier un produit
app.put('/api/admin/products/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT id FROM products WHERE id = ?').get(id)) {
    return res.status(404).json({ error: 'Produit introuvable' });
  }
  const { data, error } = cleanProduct(req.body);
  if (error) return res.status(400).json({ error });
  const { variants, error: variantError } = cleanVariants((req.body || {}).variants);
  if (variantError) return res.status(400).json({ error: variantError });

  db.exec('BEGIN');
  try {
    db.prepare(`
      UPDATE products
      SET name = ?, description = ?, price = ?, old_price = ?, category = ?, badge = ?, image = ?, stock = ?, active = ?
      WHERE id = ?
    `).run(...data, id);

    if (variants) syncVariants(id, variants);
    refreshStock(id);

    db.exec('COMMIT');
    res.json(attachVariants([db.prepare('SELECT * FROM products WHERE id = ?').get(id)])[0]);
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Supprimer un produit (masqué s'il figure déjà dans une commande)
app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const used = db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE product_id = ?').get(id).n;
  if (used > 0) {
    db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id);
    return res.json({ ok: true, hidden: true });
  }
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM product_variants WHERE product_id = ?').run(id);
    db.prepare('DELETE FROM products WHERE id = ?').run(id);
    db.exec('COMMIT');
    res.json({ ok: true, hidden: false });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ---------- API admin : envoi d'une photo ----------
const IMAGES_DIR = path.join(__dirname, 'assets', 'images');
fs.mkdirSync(IMAGES_DIR, { recursive: true });

// Reconnaît le vrai format du fichier à partir de son contenu
function detectImageType(buf) {
  if (buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg';
  if (buf.length > 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

app.post('/api/admin/upload',
  requireAdmin,
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '5mb' }),
  (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      return res.status(400).json({ error: 'Aucune image reçue' });
    }
    const ext = detectImageType(buf);
    if (!ext) {
      return res.status(400).json({ error: 'Format non accepté (JPG, PNG ou WebP uniquement)' });
    }
    // Nom aléatoire : jamais le nom d'origine, pour éviter tout fichier dangereux
    const filename = crypto.randomBytes(8).toString('hex') + '.' + ext;
    fs.writeFileSync(path.join(IMAGES_DIR, filename), buf);
    res.status(201).json({ filename });
  }
);

// ---------- API admin : commandes ----------
const ORDER_STATUSES = ['en attente', 'confirmée', 'expédiée', 'livrée', 'annulée'];

// Liste des commandes avec leurs articles
app.get('/api/admin/orders', requireAdmin, (req, res) => {
  const orders = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
  const items = db.prepare('SELECT * FROM order_items ORDER BY id').all();

  const byOrder = new Map();
  for (const it of items) {
    if (!byOrder.has(it.order_id)) byOrder.set(it.order_id, []);
    byOrder.get(it.order_id).push(it);
  }

  res.json(orders.map(o => ({ ...o, items: byOrder.get(o.id) || [] })));
});

// Changer le statut d'une commande
app.put('/api/admin/orders/:id/status', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const status = req.body && req.body.status;

  if (!ORDER_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Statut invalide' });
  }

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!order) return res.status(404).json({ error: 'Commande introuvable' });

  if (order.status === 'annulée' && status !== 'annulée') {
    return res.status(400).json({ error: 'Une commande annulée ne peut plus changer de statut' });
  }

  db.exec('BEGIN');
  try {
    // Annulation : on remet les articles en stock (produit et, si besoin, couleur + taille)
    if (status === 'annulée' && order.status !== 'annulée') {
      const items = db.prepare('SELECT product_id, quantity, color, size FROM order_items WHERE order_id = ?').all(id);
      for (const it of items) {
        if (!it.product_id) continue;
        db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(it.quantity, it.product_id);
        if (it.color && it.size) {
          db.prepare('UPDATE product_variants SET stock = stock + ? WHERE product_id = ? AND color = ? AND size = ?')
            .run(it.quantity, it.product_id, it.color, it.size);
        }
      }
    }
    db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, id);
    db.exec('COMMIT');
    res.json({ ok: true, status });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ---------- API admin : statistiques ----------
app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const valid = "status != 'annulée'";

  const totals = db.prepare(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(total), 0) AS revenue FROM orders WHERE ${valid}`
  ).get();

  const today = db.prepare(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(total), 0) AS revenue
     FROM orders WHERE ${valid} AND date(created_at) = date('now')`
  ).get();

  const month = db.prepare(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(total), 0) AS revenue
     FROM orders WHERE ${valid} AND date(created_at) >= date('now', 'start of month')`
  ).get();

  const byStatus = db.prepare(
    'SELECT status, COUNT(*) AS n FROM orders GROUP BY status'
  ).all();

  const topProducts = db.prepare(`
    SELECT oi.name AS name,
           SUM(oi.quantity) AS sold,
           SUM(oi.price * oi.quantity) AS revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.status != 'annulée'
    GROUP BY oi.name
    ORDER BY sold DESC, revenue DESC
    LIMIT 5
  `).all();

  const daily = db.prepare(`
    SELECT date(created_at) AS day, COUNT(*) AS orders, SUM(total) AS revenue
    FROM orders
    WHERE ${valid} AND date(created_at) >= date('now', '-29 days')
    GROUP BY day
    ORDER BY day
  `).all();

  const lowStock = db.prepare(
    'SELECT id, name, stock FROM products WHERE active = 1 AND stock <= 5 ORDER BY stock, name LIMIT 10'
  ).all();

  const round = n => Math.round(n * 100) / 100;

  res.json({
    revenue: round(totals.revenue),
    orders: totals.orders,
    average_basket: totals.orders ? round(totals.revenue / totals.orders) : 0,
    today: { orders: today.orders, revenue: round(today.revenue) },
    month: { orders: month.orders, revenue: round(month.revenue) },
    by_status: byStatus,
    top_products: topProducts.map(p => ({ ...p, revenue: round(p.revenue) })),
    daily: daily.map(d => ({ ...d, revenue: round(d.revenue) })),
    low_stock: lowStock,
  });
});

// Gestion des erreurs (ex : image trop lourde)
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Image trop lourde (5 Mo maximum)' });
  }
  console.error(err);
  res.status(400).json({ error: 'Requête invalide' });
});

app.listen(PORT, () => {
  console.log(`Serveur ELYA lancé : http://localhost:${PORT}`);
});