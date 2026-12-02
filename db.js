const { DatabaseSync } = require('node:sqlite');

// Le fichier de la base est créé automatiquement : elya.db
const db = new DatabaseSync('elya.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS products (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT,
    price       REAL NOT NULL,
    old_price   REAL,
    category    TEXT NOT NULL,
    badge       TEXT,
    image       TEXT,
    stock       INTEGER NOT NULL DEFAULT 0,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS orders (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_name TEXT NOT NULL,
    email         TEXT NOT NULL,
    phone         TEXT,
    address       TEXT NOT NULL,
    total         REAL NOT NULL,
    status        TEXT NOT NULL DEFAULT 'en attente',
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id   INTEGER NOT NULL REFERENCES orders(id),
    product_id INTEGER REFERENCES products(id),
    name       TEXT NOT NULL,
    price      REAL NOT NULL,
    quantity   INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );

  -- Couleurs et tailles : un stock par combinaison (produit, couleur, taille)
  CREATE TABLE IF NOT EXISTS product_variants (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    color      TEXT NOT NULL,
    size       TEXT NOT NULL,
    stock      INTEGER NOT NULL DEFAULT 0,
    UNIQUE (product_id, color, size)
  );
`);

// Mise à jour d'une base existante : la couleur et la taille commandées
const orderItemCols = db.prepare('PRAGMA table_info(order_items)').all().map(c => c.name);
if (!orderItemCols.includes('color')) db.exec('ALTER TABLE order_items ADD COLUMN color TEXT');
if (!orderItemCols.includes('size')) db.exec('ALTER TABLE order_items ADD COLUMN size TEXT');

// Mise à jour d'une base existante : wilaya, commune et type de livraison
const orderCols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
if (!orderCols.includes('wilaya')) db.exec('ALTER TABLE orders ADD COLUMN wilaya TEXT');
if (!orderCols.includes('commune')) db.exec('ALTER TABLE orders ADD COLUMN commune TEXT');
if (!orderCols.includes('delivery_type')) db.exec('ALTER TABLE orders ADD COLUMN delivery_type TEXT');

// Produits de départ (ajoutés seulement si la table est vide)
const { n } = db.prepare('SELECT COUNT(*) AS n FROM products').get();

if (n === 0) {
  const insert = db.prepare(`
    INSERT INTO products (name, description, price, old_price, category, badge, image, stock)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const seed = [
    ['Robe Aurore',     'Robe fluide en lin',          89, null, 'robes',       'Nouveau', 'produit-1.jpg', 20],
    ['Chemisier Léa',   'Chemisier en soie',           69, null, 'hauts',       null,      'produit-2.jpg', 15],
    ['Jupe Camille',    'Jupe midi plissée',           59, 74,   'robes',       '-20%',    'produit-3.jpg', 12],
    ['Gilet Inès',      'Gilet en maille douce',       79, null, 'hauts',       null,      'produit-4.jpg', 10],
    ['Robe Soline',     'Robe portefeuille',           95, null, 'robes',       null,      'produit-5.jpg', 8],
    ['Top Maya',        'Top en coton bio',            39, null, 'hauts',       'Nouveau', 'produit-6.jpg', 30],
    ['Foulard Rosalie', 'Foulard en soie imprimée',    45, null, 'accessoires', null,      'produit-7.jpg', 25],
    ['Pantalon Nora',   'Pantalon large taille haute', 85, null, 'hauts',       null,      'produit-8.jpg', 14],
  ];

  for (const p of seed) insert.run(...p);
  console.log('8 produits de départ ajoutés.');
}

module.exports = db;