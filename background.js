// Background service worker: extracts a store's public data into IndexedDB.
// It runs here (not in the popup) so extraction continues when the popup closes.
importScripts('sanitize.js', 'db.js', 'csv.js', 'reader.js');

const MAX_PAGES = 1000;          // hard stop for a store that never ends its pagination
const PAGE_SIZE = 250;           // Shopify's maximum
const CONCURRENCY = 3;           // collections read at the same time
const FETCH_TIMEOUT_MS = 20000;
const HEARTBEAT_MS = 15000;      // must stay well below Chrome's 30 s worker idle limit
const DATA_VERSION = 3;          // bump when saved data gains fields older saves lack
const PAGE_CONCURRENCY = 4;      // product pages read at the same time
const GIVE_UP_AFTER = 12;        // failures in a row that mean the site wants us to stop
const NO_PRODUCT_LIMIT = 80;     // pages without a single product before we conclude there are none
const MAX_CRAWL_PAGES = 5000;    // only for sites without a sitemap
const MAX_SITEMAPS = 2000;
const POLICY_HANDLES = [
    'refund-policy', 'privacy-policy', 'terms-of-service', 'shipping-policy',
    'contact-information', 'legal-notice', 'subscription-policy',
];

const running = new Set(); // store origins being extracted right now
const stopping = new Set(); // … and those the user asked to stop

// ── Fetching ─────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// "Too many requests" pauses every request to that site, not just the one that was turned down
const pausedUntil = new Map(); // origin → time

async function waitForTurn(origin) {
    while (Date.now() < (pausedUntil.get(origin) || 0) && !stopping.has(origin)) await sleep(250);
}

// → { text }. Retries rate limits (patiently), server errors and network failures.
async function fetchText(url, accept) {
    const { origin } = new URL(url);
    let lastError, limited = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await sleep(1000 * 2 ** (attempt - 1));
        await waitForTurn(origin);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
        try {
            const resp = await fetch(url, { headers: { Accept: accept }, signal: ctrl.signal, credentials: 'omit' });
            if (new URL(resp.url).pathname === '/password') {
                throw Object.assign(new Error('This store is locked with a password, so its products are not public.'), { refused: true, locked: true });
            }
            if (resp.status === 429 && ++limited <= 8 && !stopping.has(origin)) {
                const asked = Number(resp.headers.get('retry-after')) || 0;
                const seconds = Math.min(60, Math.max(asked, 2 ** limited));
                pausedUntil.set(origin, Math.max(pausedUntil.get(origin) || 0, Date.now() + seconds * 1000));
                attempt = -1; // waiting is not a failed attempt
                continue;
            }
            if (resp.status === 429 || resp.status >= 500) {
                lastError = new Error(`HTTP ${resp.status}`);
                continue;
            }
            if ([401, 403, 430].includes(resp.status)) throw Object.assign(new Error(`the store refused the request (HTTP ${resp.status})`), { refused: true });
            return { text: resp.ok ? await bodyText(resp) : '' }; // 404 etc. → not offered by this store
        } catch (e) {
            if (e.refused) throw e; // asking again would not help
            lastError = e.name === 'AbortError' ? new Error('the store took too long to answer') : e;
        } finally {
            clearTimeout(timer);
        }
    }
    throw lastError;
}

// Sitemaps may be gzip files (.xml.gz)
async function bodyText(resp) {
    if (!/\.gz$/i.test(new URL(resp.url).pathname)) return resp.text();
    const bytes = new Uint8Array(await resp.arrayBuffer());
    const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
    return new Response(gzip ? new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')) : bytes).text();
}

// → array under `key`, or null when the store does not offer this endpoint.
async function fetchList(url, key) {
    const { text } = await fetchText(url, 'application/json');
    if (!text) return null;
    try {
        const data = JSON.parse(text);
        const list = key ? data[key] : data;
        return Array.isArray(list) ? list : null;
    } catch {
        return null; // an HTML page (password page, custom storefront)
    }
}

// Reads every page of a list endpoint. Stops on an empty page or one with nothing new.
async function fetchAllPages(urlForPage, key, onPage, stopped = () => false) {
    const seen = new Set();
    let available = false;
    for (let page = 1; page <= MAX_PAGES && !stopped(); page++) {
        const items = await fetchList(urlForPage(page), key);
        if (!items) break;
        available = true;
        const fresh = items.filter(it => it && !seen.has(String(it.id)) && seen.add(String(it.id)));
        if (!fresh.length) break;
        await onPage(fresh);
        if (key === 'products' && items.length < PAGE_SIZE) break;
    }
    return available;
}

// ── Blogs and policies (Shopify has no public JSON for these) ────────────────

function xmlTag(xml, tag) {
    const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
    return m ? Reader.decode(m[1]) : '';
}

const sitemapPaths = (xml) => [...xml.matchAll(/<loc>([\s\S]*?)<\/loc>/g)].map(m => {
    try { const u = new URL(Reader.decode(m[1])); return u.pathname + u.search; } catch { return ''; }
}).filter(Boolean);

function parseAtom(xml, blogHandle) {
    const blogTitle = xmlTag(xml.split('<entry>')[0], 'title') || blogHandle;
    return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
        const url = Reader.decode((e.match(/<link[^>]*href="([^"]*)"/) || [])[1] || '') || xmlTag(e, 'id');
        // Content can itself contain tags such as <title>, so read the rest without it
        const head = e.replace(/<(content|summary)[\s\S]*?<\/\1>/g, '');
        return {
            url, blog_handle: blogHandle, blog_title: blogTitle,
            handle: url.split(/[?#]/)[0].split('/').pop(),
            title: xmlTag(head, 'title'), author: xmlTag(head, 'name'),
            published_at: xmlTag(head, 'published'), updated_at: xmlTag(head, 'updated'),
            body_html: xmlTag(e, 'content'), summary_html: xmlTag(e, 'summary'),
        };
    });
}

// The feed gives full text for a blog's newest posts; the sitemap lists the older ones,
// which are kept with their URL and handle only.
async function fetchBlogs(storeUrl) {
    const index = await fetchText(`${storeUrl}/sitemap.xml`, 'application/xml');
    const maps = sitemapPaths(index.text).filter(p => /^\/sitemap_(blogs|articles)_/.test(p));
    const blogs = new Set(), listed = new Map();
    for (const path of maps) {
        const { text } = await fetchText(storeUrl + path, 'application/xml');
        for (const p of sitemapPaths(text)) {
            const m = p.match(/^\/blogs\/([^/?]+)(?:\/([^/?]+))?$/);
            if (!m) continue;
            blogs.add(m[1]);
            if (m[2]) listed.set(`${m[1]}/${m[2]}`, { blog_handle: m[1], handle: m[2] });
        }
    }
    const articles = [], titles = {};
    for (const blog of blogs) {
        const { text } = await fetchText(`${storeUrl}/blogs/${blog}.atom`, 'application/atom+xml');
        for (const a of parseAtom(text, blog)) {
            titles[blog] = a.blog_title;
            listed.delete(`${blog}/${a.handle}`);
            articles.push(a);
        }
    }
    for (const { blog_handle, handle } of listed.values()) {
        articles.push({
            blog_handle, handle, blog_title: titles[blog_handle] || blog_handle, title: '',
            url: `${storeUrl}/blogs/${blog_handle}/${handle}`,
        });
    }
    return { blogs: [...blogs].map(handle => ({ handle, title: titles[handle] || handle })), articles };
}

// Inner HTML of the first <div class="className">, honouring nested divs
function innerDiv(html, className) {
    const open = html.match(new RegExp(`<div[^>]*class="[^"]*\\b${className}\\b[^"]*"[^>]*>`));
    if (!open) return '';
    const start = open.index + open[0].length;
    const tag = /<(\/?)div\b[^>]*>/gi;
    tag.lastIndex = start;
    let depth = 1, m;
    while ((m = tag.exec(html))) {
        depth += m[1] ? -1 : 1;
        if (!depth) return html.slice(start, m.index).trim();
    }
    return '';
}

async function fetchPolicies(storeUrl) {
    const policies = [];
    for (const handle of POLICY_HANDLES) {
        const url = `${storeUrl}/policies/${handle}`;
        const { text } = await fetchText(url, 'text/html');
        const body = innerDiv(text, 'shopify-policy__body');
        if (!body) continue;
        const title = Reader.decode(innerDiv(text, 'shopify-policy__title').replace(/<[^>]*>/g, ''));
        policies.push({ handle, title: title || handle, body, url });
    }
    return policies;
}

// ── Products beyond Shopify's own lists ──────────────────────────────────────

// Runs fn over a list that may still grow, PAGE_CONCURRENCY at a time. What fails is tried once
// more after a pause. → { failed, gaveUp, lastError }
async function readEach(list, fn, stopped) {
    let failed = [], gaveUp = false, lastError = null;
    for (let round = 0; round < 2; round++) {
        const todo = round ? failed : list;
        failed = [];
        gaveUp = false;
        let next = 0, active = 0, streak = 0;
        const worker = async () => {
            for (;;) {
                if (gaveUp || stopped()) return;
                if (next >= todo.length) {
                    if (!active) return;
                    await sleep(50); // a page being read may still add links
                    continue;
                }
                const item = todo[next++];
                active++;
                try { await fn(item); streak = 0; } catch (e) {
                    if (e.locked) throw e;
                    lastError = e;
                    failed.push(item);
                    if (++streak >= GIVE_UP_AFTER) gaveUp = true;
                } finally { active--; }
            }
        };
        await Promise.all(Array.from({ length: PAGE_CONCURRENCY }, worker));
        failed.push(...todo.slice(next));
        if (!failed.length || stopped()) break;
        if (!round) await sleep(10000);
    }
    return { failed, gaveUp, lastError };
}

// Product addresses in a Shopify store's sitemap → handles
async function shopifySitemapHandles(storeUrl) {
    const { text } = await fetchText(`${storeUrl}/sitemap.xml`, 'application/xml');
    const maps = sitemapPaths(text).filter(p => /^\/sitemap_products_/.test(p));
    const handles = new Set();
    for (const path of maps) {
        for (const p of sitemapPaths((await fetchText(storeUrl + path, 'application/xml')).text)) {
            const m = p.match(/^\/products\/([^/?]+)$/);
            if (m) { try { handles.add(decodeURIComponent(m[1])); } catch { handles.add(m[1]); } }
        }
    }
    return { listed: maps.length > 0, handles };
}

async function fetchShopifyProduct(storeUrl, handle) {
    const url = `${storeUrl}/products/${encodeURIComponent(handle)}`;
    let refusal;
    for (const [suffix, pick] of [['.js', d => Reader.fromShopifyJs(d)], ['.json', d => d.product]]) {
        try {
            const { text } = await fetchText(url + suffix, 'application/json');
            let product = null;
            try { product = pick(JSON.parse(text)); } catch { /* a page, not data */ }
            if (product && product.id) return product;
        } catch (e) { if (e.locked) throw e; refusal = e; }
    }
    const { text } = await fetchText(url, 'text/html');
    const product = text ? Reader.fromPage(text, url, true) : null;
    if (!product && refusal) throw refusal;
    return product; // null: the address no longer exists
}

// → { products, collections, membership }, or null when the site has no WooCommerce list
async function fetchWoo(storeUrl, onProgress, stopped) {
    const api = `${storeUrl}/wp-json/wc/store/v1/products`;
    const products = [], variations = new Map();
    const available = await fetchAllPages(page => `${api}?per_page=100&page=${page}`, null,
        async items => { products.push(...items); await onProgress(products.length); }, stopped);
    if (!available || !products.length || !products[0].prices) return null;
    if (products.some(p => (p.variations || []).length)) {
        try {
            await fetchAllPages(page => `${api}?type=variation&per_page=100&page=${page}`, null,
                async items => { for (const v of items) variations.set(v.id, v); await onProgress(products.length); }, stopped);
        } catch (e) { console.warn('Variation details are not available:', e); } // the product's own price is used
    }
    const collections = new Map(), membership = {};
    for (const p of products) {
        for (const c of p.categories || []) {
            const handle = String(c.slug || c.id);
            if (!collections.has(handle)) {
                collections.set(handle, { id: c.id, handle, title: Reader.decode(c.name), products_count: 0 });
                membership[handle] = [];
            }
            collections.get(handle).products_count++;
            membership[handle].push(String(p.id));
        }
    }
    return {
        products: products.map(p => ({ product: Reader.fromWoo(p, variations), collection: collections.get(String((p.categories || [])[0]?.slug)) })),
        collections: [...collections.values()], membership, currency: products[0].prices.currency_code || '',
    };
}

// Every page address a site lists in its sitemaps, product sitemaps only where they are named so
async function sitemapUrls(storeUrl, stopped) {
    let robots = '';
    try { robots = (await fetchText(`${storeUrl}/robots.txt`, 'text/plain')).text; } catch (e) { if (e.locked) throw e; }
    const named = [...robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map(m => m[1]).filter(u => Reader.sameSite(u, storeUrl));
    const usual = ['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml'].map(p => storeUrl + p);
    const fileName = (u) => decodeURIComponent(new URL(u).pathname);
    let failures = 0;
    for (const roots of [named, usual]) {
        const queue = [...roots], known = new Set(queue), pages = new Set();
        let fromProductMaps = false;
        while (queue.length && known.size <= MAX_SITEMAPS && !stopped()) {
            const map = queue.shift();
            let text = '';
            try { ({ text } = await fetchText(map, 'application/xml')); } catch (e) {
                if (e.locked) throw e;
                if (roots === named || !usual.includes(map)) failures++;
                continue;
            }
            const urls = Reader.locs(text).filter(u => Reader.sameSite(u, storeUrl));
            if (!/<sitemapindex/i.test(text)) {
                for (const u of urls) pages.add(u);
                continue;
            }
            const products = urls.filter(u => /product|produkt|produit/i.test(fileName(u)) && !/categor|tag|brand/i.test(fileName(u)));
            const others = urls.filter(u => !/(post|categor|tag|author|blog|article|news|image|video)/i.test(fileName(u)));
            if (products.length) fromProductMaps = true;
            for (const u of products.length ? products : others.length ? others : urls) {
                if (!known.has(u)) { known.add(u); queue.push(u); }
            }
        }
        const found = Reader.candidates(pages);
        if (found.length) return { urls: found, fromProductMaps, failures };
    }
    return { urls: [], fromProductMaps: false, failures };
}

// Reads products from the site's own pages: those in its sitemap, or by following its links
async function readProductPages(storeUrl, startUrl, save, publish, stopped) {
    await publish({ progress: 5, message: 'Finding product pages…' });
    const { urls, fromProductMaps, failures } = await sitemapUrls(storeUrl, stopped);
    const crawl = !urls.length;
    const queue = crawl ? [...new Set([startUrl, `${storeUrl}/`])] : urls;
    const known = new Set(queue);
    let done = 0, found = 0, currency = '', limited = false;
    // Without product sitemaps most addresses may be other pages, so look a little longer
    const patience = crawl || !fromProductMaps ? NO_PRODUCT_LIMIT * 4 : NO_PRODUCT_LIMIT;
    const hopeless = () => stopped() || (!found && done >= patience);

    const { failed, gaveUp, lastError } = await readEach(queue, async (url) => {
        const { text } = await fetchText(url, 'text/html');
        const product = Reader.fromPage(text, url, fromProductMaps);
        if (product) {
            found++;
            currency = currency || product.currency;
            await save([product], null);
        }
        if (crawl) {
            for (const link of Reader.links(text, url)) {
                if (known.has(link)) continue;
                if (known.size >= MAX_CRAWL_PAGES) { limited = true; break; }
                known.add(link);
                queue.push(link);
            }
        }
        done++;
        await publish({
            progress: Math.min(94, 5 + Math.floor((done / queue.length) * 89)),
            message: `Pages read: ${done.toLocaleString()} of ${queue.length.toLocaleString()}`,
        });
    }, hopeless);

    const warnings = [];
    if (failed.length && !hopeless()) warnings.push(`${failed.length.toLocaleString()} pages${gaveUp ? ' (the site stopped answering)' : ''}`);
    if (failures) warnings.push(`${failures} sitemap files`);
    if (limited) warnings.push(`pages beyond the first ${MAX_CRAWL_PAGES.toLocaleString()}`);
    return { warnings, currency, refusal: lastError && lastError.refused && (gaveUp || !done) ? lastError : null };
}

// ── Extraction ───────────────────────────────────────────────────────────────

const stateKey = (storeUrl) => `scrape:${storeUrl}`;

function setBadge(text, color = '#008060') {
    chrome.action.setBadgeText({ text });
    if (text) chrome.action.setBadgeBackgroundColor({ color });
}

async function extractStore(storeUrl, startUrl) {
    running.add(storeUrl);
    const stopped = () => stopping.has(storeUrl);
    let refusal = null; // why the site turned a request down, if it did
    const state = {
        storeUrl, isRunning: true, progress: 0, message: 'Connecting to store…',
        products: 0, collections: 0, error: null, warnings: [],
    };
    // chrome.storage calls also keep the worker alive between slow requests
    const publish = (patch = {}) => {
        Object.assign(state, patch, { updatedAt: Date.now() });
        return chrome.storage.local.set({ [stateKey(storeUrl)]: { ...state } });
    };
    const heartbeat = setInterval(() => publish(), HEARTBEAT_MS);
    // A section that fails is reported, and never replaces what was saved before
    const attempt = async (label, fn) => {
        try { return await fn(); } catch (e) {
            if (e.locked) throw e;
            if (e.refused) refusal = e;
            console.warn(`${label} failed for ${storeUrl}:`, e);
            state.warnings.push(label);
            return undefined;
        }
    };

    try {
        await publish();
        setBadge('…');
        const previousIds = new Set(await ShopifyDB.getProductIds(storeUrl));

        let currency = '';
        try { currency = JSON.parse((await fetchText(`${storeUrl}/meta.json`, 'application/json')).text).currency || ''; } catch (e) { if (e.locked) throw e; }
        let isShopify = Boolean(currency);

        await publish({ progress: 3, message: 'Finding collections…' });
        let collections = [];
        const hasCollections = await attempt('Collections', () => fetchAllPages(
            page => `${storeUrl}/collections.json?limit=${PAGE_SIZE}&page=${page}`, 'collections',
            async items => { collections.push(...items); }, stopped));

        const seen = new Set();
        const handles = new Set(); // Shopify's import merges products that share a handle
        let membership = {}, unpriced = 0;
        let csvBytes = Csv.PRODUCT_HEADERS.join(',').length;
        const save = async (items, collection) => {
            const fresh = items.filter(p => !seen.has(String(p.id)) && seen.add(String(p.id)))
                .map(p => ({ ...p, collection_title: collection ? collection.title : '', collection_handle: collection ? collection.handle : '' }));
            if (!fresh.length) return;
            for (const p of fresh) {
                for (let n = 2, base = p.handle; handles.has(p.handle); n++) p.handle = `${base}-${n}`;
                handles.add(p.handle);
                if ((p.variants || []).every(v => v.price === null || v.price === undefined)) unpriced++;
                csvBytes += Csv.productBytes(p);
            }
            await ShopifyDB.saveProducts(storeUrl, fresh);
            setBadge(seen.size >= 10000 ? `${Math.floor(seen.size / 1000)}k` : String(seen.size));
        };

        let next = 0, done = 0;
        const worker = async () => {
            while (next < collections.length && !stopped()) {
                const col = collections[next++];
                const ids = membership[col.handle] = [];
                if (col.products_count !== 0) {
                    await attempt(`Collection “${col.title}”`, () => fetchAllPages(
                        page => `${storeUrl}/collections/${encodeURIComponent(col.handle)}/products.json?limit=${PAGE_SIZE}&page=${page}`,
                        'products',
                        async items => { ids.push(...items.map(p => String(p.id))); await save(items, col); }, stopped));
                }
                done++;
                await publish({
                    progress: 5 + Math.floor((done / collections.length) * 65),
                    message: `Collections: ${done} of ${collections.length}`,
                    products: seen.size, collections: collections.length,
                });
            }
        };
        await Promise.all(Array.from({ length: CONCURRENCY }, worker));

        await publish({ progress: 72, message: 'Finding products outside collections…' });
        const hasProducts = await attempt('Full product list', () => fetchAllPages(
            page => `${storeUrl}/products.json?limit=${PAGE_SIZE}&page=${page}`, 'products', items => save(items, null), stopped));
        isShopify = isShopify || Boolean(hasProducts || hasCollections);
        if (hasProducts === undefined && hasCollections === undefined && !refusal) {
            throw new Error('The site did not answer the product requests. Please try again in a few minutes.');
        }

        // The sitemap lists every published product, including those the lists above leave out
        // (switched-off lists, more than 25,000 products)
        let verified = false;
        if (!stopped()) {
            await publish({ progress: 75, message: 'Checking that no product is missing…', products: seen.size });
            const map = await attempt('Sitemap', () => shopifySitemapHandles(storeUrl));
            if (map && map.listed) {
                isShopify = true;
                const missing = [...map.handles].filter(h => !handles.has(h));
                let done = 0;
                const { failed } = await readEach(missing, async (handle) => {
                    const product = await fetchShopifyProduct(storeUrl, handle);
                    if (product) await save([product], null);
                    done++;
                    await publish({
                        progress: 75 + Math.floor((done / missing.length) * 7), products: seen.size,
                        message: `Missing products: ${done.toLocaleString()} of ${missing.length.toLocaleString()}`,
                    });
                }, stopped);
                if (failed.length && !stopped()) state.warnings.push(`${failed.length.toLocaleString()} products`);
                verified = map.handles.size > 0 && !failed.length && !stopped();
            }
        }
        // Everything the refused list would have held was read one by one instead
        if (verified) state.warnings = state.warnings.filter(w => w !== 'Full product list');

        // Not a Shopify store (or one with its own website): use what the site itself publishes
        let readPages = false;
        if (!seen.size && !isShopify && !stopped()) {
            state.warnings = [];
            refusal = null;
            await publish({ progress: 4, message: 'Looking for a product list…' });
            const woo = await attempt('Product list', () => fetchWoo(storeUrl,
                n => publish({ progress: 40, message: 'Reading the product list…', products: n }), stopped));
            if (woo) {
                collections = woo.collections;
                membership = woo.membership;
                currency = woo.currency;
                for (const { product, collection } of woo.products) await save([product], collection);
            } else {
                state.warnings = [];
                const result = await readProductPages(storeUrl, startUrl, save, patch => publish({ ...patch, products: seen.size }), stopped);
                currency = result.currency;
                refusal = result.refusal;
                state.warnings.push(...result.warnings);
            }
            readPages = true;
        }
        if (unpriced) state.warnings.push(`the price of ${unpriced.toLocaleString()} products`);

        if (!seen.size && !hasProducts) {
            throw new Error(stopped() ? 'Stopped before any product was found.'
                : refusal ? `The site does not allow automatic reading: ${refusal.message}.`
                : state.warnings.length ? 'The site did not answer the product requests. Please try again in a few minutes.'
                : 'No products were found. The site shows them only with a login, or loads them in a way that cannot be read.');
        }

        // Every product request worked → products we no longer see were removed from the store
        const complete = !state.warnings.length && !stopped() && Boolean(hasProducts || verified || readPages);
        const removed = [...previousIds].filter(id => !seen.has(id));
        if (complete && removed.length) await ShopifyDB.deleteProducts(storeUrl, removed);

        // Blog posts, pages and policies follow Shopify's own addresses
        const more = isShopify && !stopped();
        await publish({ progress: more ? 82 : 95, message: more ? 'Reading blog posts…' : 'Saving…', products: seen.size });
        const blogData = more ? await attempt('Blog posts', () => fetchBlogs(storeUrl)) : undefined;

        if (more) await publish({ progress: 90, message: 'Reading pages…' });
        const pages = [];
        const pagesOk = more && await attempt('Pages', async () => {
            await fetchAllPages(page => `${storeUrl}/pages.json?limit=${PAGE_SIZE}&page=${page}`, 'pages',
                async items => { pages.push(...items); });
            return true;
        });

        if (more) await publish({ progress: 95, message: 'Reading store policies…' });
        const policies = more ? await attempt('Policies', () => fetchPolicies(storeUrl)) : undefined;

        // Stopping a refresh early must not replace a complete collection list with half of one
        const listed = (collections.length || hasCollections !== undefined) && !(stopped() && previousIds.size);
        const total = complete ? seen.size : new Set([...previousIds, ...seen]).size;
        await ShopifyDB.saveScrapedStore(storeUrl, {
            dataVersion: DATA_VERSION, currency,
            // undefined = keep the previous value
            collections: listed ? collections : undefined,
            collectionProductIds: listed ? membership : undefined,
            totalProducts: total, fileSizeBytes: csvBytes,
            blogs: blogData && blogData.blogs, blogArticles: blogData && blogData.articles,
            pages: pagesOk ? pages : undefined, policies,
        });

        await publish({
            isRunning: false, stopped: stopped(), progress: 100, message: 'Complete', products: total, collections: collections.length,
            isRefresh: previousIds.size > 0,
            added: [...seen].filter(id => !previousIds.has(id)).length,
            removed: complete ? removed.length : 0,
        });
        setBadge('✓', '#008060');
    } catch (err) {
        console.error('Extraction failed:', err);
        await publish({ isRunning: false, progress: 0, error: err.message || String(err) });
        setBadge('!', '#ef4444');
    } finally {
        clearInterval(heartbeat);
        running.delete(storeUrl);
        stopping.delete(storeUrl);
        setTimeout(() => { if (!running.size) setBadge(''); }, 4000);
    }
}

// ── Messages (from this extension's own pages only) ──────────────────────────

function toOrigin(raw) {
    try {
        const u = new URL(String(raw));
        return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
    } catch {
        return null;
    }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || !(sender.url || '').startsWith(chrome.runtime.getURL(''))) return false;
    const storeUrl = request && toOrigin(request.storeUrl);
    if (!storeUrl) { sendResponse({ ok: false }); return false; }

    if (request.action === 'startScraping') {
        const startUrl = Reader.sameSite(request.pageUrl, storeUrl) ? String(request.pageUrl) : `${storeUrl}/`;
        if (!running.has(storeUrl)) extractStore(storeUrl, startUrl);
        sendResponse({ ok: true });
        return false;
    }
    if (request.action === 'stopScraping') {
        if (running.has(storeUrl)) stopping.add(storeUrl);
        sendResponse({ ok: true });
        return false;
    }
    if (request.action === 'fetchFavicon') {
        fetchFavicon(storeUrl)
            .then(dataUrl => sendResponse({ ok: true, dataUrl }))
            .catch(() => sendResponse({ ok: false }));
        return true; // answers asynchronously
    }
    return false;
});

// Keys used by versions before 1.1
chrome.runtime.onInstalled.addListener(() => chrome.storage.local.remove(['bgScrapeState', 'storeData']));

// A browser restart can leave a badge or a half-finished state behind
chrome.runtime.onStartup.addListener(() => setBadge(''));

// ── Store icon for the History page ──────────────────────────────────────────

async function fetchFavicon(storeUrl) {
    const MAX_BYTES = 512 * 1024;
    const candidates = [
        `${storeUrl}/favicon.ico`,
        `https://www.google.com/s2/favicons?domain=${new URL(storeUrl).hostname}&sz=128`,
    ];
    for (const url of candidates) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        try {
            const resp = await fetch(url, { signal: ctrl.signal });
            const mime = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
            if (!resp.ok || !/^image\/[a-z0-9.+-]+$/.test(mime)) continue;
            if (Number(resp.headers.get('content-length') || 0) > MAX_BYTES) continue;
            const bytes = new Uint8Array(await resp.arrayBuffer());
            if (bytes.length < 100 || bytes.length > MAX_BYTES) continue;
            let bin = '';
            for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
            return `data:${mime};base64,${btoa(bin)}`;
        } catch { /* try the next source */ } finally { clearTimeout(timer); }
    }
    throw new Error('No icon found');
}
