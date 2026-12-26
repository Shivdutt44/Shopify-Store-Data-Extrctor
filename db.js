// IndexedDB wrapper for Shopify Scraper
// Used by every extension page and by the background worker.

const DB_NAME = 'ShopifyScraperDB';
const DB_VERSION = 1;

const STORES = {
  PRODUCTS: 'products',
  SCRAPED_STORES: 'scraped_stores',
};

// ── Open / Init DB ──────────────────────────────────────────────────────────

let dbPromise = null; // one connection per page, reopened if the browser closes it

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      // Products store — keyed by storeUrl + product id
      if (!db.objectStoreNames.contains(STORES.PRODUCTS)) {
        const ps = db.createObjectStore(STORES.PRODUCTS, { keyPath: 'uid' });
        ps.createIndex('storeUrl', 'storeUrl', { unique: false });
        ps.createIndex('collectionHandle', 'collectionHandle', { unique: false });
      }

      // Scraped stores — one record per store URL
      if (!db.objectStoreNames.contains(STORES.SCRAPED_STORES)) {
        const ss = db.createObjectStore(STORES.SCRAPED_STORES, { keyPath: 'storeUrl' });
        ss.createIndex('scrapedAt', 'scrapedAt', { unique: false });
      }
    };

    req.onsuccess = () => {
      req.result.onclose = () => { dbPromise = null; };
      req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
      resolve(req.result);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

// ── Products ────────────────────────────────────────────────────────────────

async function saveProducts(storeUrl, products) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.PRODUCTS, 'readwrite');
    const store = tx.objectStore(STORES.PRODUCTS);

    for (const product of products) {
      store.put({
        ...product,
        collectionHandle: product.collection_handle || 'all',
        uid: `${storeUrl}__${product.id}`,
        storeUrl,
        savedAt: Date.now(),
      });
    }

    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function getProductsByStore(storeUrl) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.PRODUCTS, 'readonly');
    const index = tx.objectStore(STORES.PRODUCTS).index('storeUrl');
    const req = index.getAll(storeUrl);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Product ids only — reads the index keys, not the (large) product records
async function getProductIds(storeUrl) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.PRODUCTS, 'readonly');
    const req = tx.objectStore(STORES.PRODUCTS).index('storeUrl').getAllKeys(storeUrl);
    req.onsuccess = () => resolve(req.result.map(uid => uid.slice(storeUrl.length + 2)));
    req.onerror = () => reject(req.error);
  });
}

async function deleteProducts(storeUrl, ids) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.PRODUCTS, 'readwrite');
    for (const id of ids) tx.objectStore(STORES.PRODUCTS).delete(`${storeUrl}__${id}`);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function clearProductsByStore(storeUrl) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.PRODUCTS, 'readwrite');
    const index = tx.objectStore(STORES.PRODUCTS).index('storeUrl');
    const req = index.getAllKeys(storeUrl);

    req.onsuccess = () => {
      for (const key of req.result) {
        tx.objectStore(STORES.PRODUCTS).delete(key);
      }
    };

    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

// ── Scraped Stores (full store data) ────────────────────────────────────────

async function saveScrapedStore(storeUrl, data) {
  // Merge with existing record so we never overwrite favicon/other cached fields
  const existing = await getScrapedStore(storeUrl) || {};
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SCRAPED_STORES, 'readwrite');
    tx.objectStore(STORES.SCRAPED_STORES).put({
      ...existing,
      storeUrl,
      collections:              data.collections              ?? existing.collections              ?? [],
      totalProducts:            data.totalProducts            ?? existing.totalProducts            ?? 0,
      fileSizeBytes:            data.fileSizeBytes            ?? existing.fileSizeBytes            ?? 0,
      faviconDataUrl:           data.faviconDataUrl           ?? existing.faviconDataUrl           ?? '',
      collectionProductIds:     data.collectionProductIds     ?? existing.collectionProductIds     ?? null,
      blogs:                    data.blogs                    ?? existing.blogs                    ?? [],
      blogArticles:             data.blogArticles             ?? existing.blogArticles             ?? [],
      pages:                    data.pages                    ?? existing.pages                    ?? [],
      policies:                 data.policies                 ?? existing.policies                 ?? [],
      currency:                 data.currency                 || existing.currency                 || '',
      dataVersion:              data.dataVersion              ?? existing.dataVersion              ?? 1,
      scrapedAt:                data.scrapedAt                ?? Date.now(),
    });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function updateStoreFavicon(storeUrl, faviconDataUrl) {
  const existing = await getScrapedStore(storeUrl);
  if (!existing) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SCRAPED_STORES, 'readwrite');
    tx.objectStore(STORES.SCRAPED_STORES).put({ ...existing, faviconDataUrl });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function getScrapedStore(storeUrl) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SCRAPED_STORES, 'readonly');
    const req = tx.objectStore(STORES.SCRAPED_STORES).get(storeUrl);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function getAllScrapedStores() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SCRAPED_STORES, 'readonly');
    const req = tx.objectStore(STORES.SCRAPED_STORES).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function deleteScrapedStore(storeUrl) {
  await clearProductsByStore(storeUrl);
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SCRAPED_STORES, 'readwrite');
    tx.objectStore(STORES.SCRAPED_STORES).delete(storeUrl);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

// ── Exports ─────────────────────────────────────────────────────────────────

globalThis.ShopifyDB = {
  saveProducts,
  getProductsByStore,
  getProductIds,
  deleteProducts,
  clearProductsByStore,
  saveScrapedStore,
  getScrapedStore,
  getAllScrapedStores,
  deleteScrapedStore,
  updateStoreFavicon,
};
