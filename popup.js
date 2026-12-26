// Popup page: the open store, its theme, and exporting its data.

let currentStoreUrl = '';
let currentPageUrl = '';      // the open page: where reading starts on a site without a sitemap
let currentStore = null;     // saved record of this store (db.js), or null
let allProductsData = [];
let mainAction = null;       // what the button in the message view does

const DATA_VERSION = 3;       // same as background.js
const STALE_AFTER_MS = 60000; // the worker reports every 15 s; longer silence means it died

const $ = (id) => document.getElementById(id);

async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
}

// ── Start-up ─────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
    $('historyBtn').addEventListener('click', () => openWindow('history.html', 1100, 700));
    $('extractBtn').addEventListener('click', () => mainAction && mainAction());
    $('refreshBtn').addEventListener('click', startExtraction);
    $('stopBtn').addEventListener('click', stopExtraction);
    $('collectionSelect').addEventListener('change', updateExportControls);
    $('viewResultsBtn').addEventListener('click', () =>
        openWindow(`results.html?store=${encodeURIComponent(currentStoreUrl)}`, 1200, 800));
    $('downloadBtn').addEventListener('click', downloadSelected);

    const tab = await getActiveTab();
    let url = null;
    try { url = new URL(tab.url); } catch { /* new tab page, no access */ }
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
        $('storeName').textContent = 'No store open';
        setStatus('');
        showMessage('fa-store-slash', 'Open a store first', 'Go to an online store’s website, then click the extension icon again.');
        return;
    }
    currentStoreUrl = url.origin;
    currentPageUrl = url.href;
    setStoreName(url.hostname.replace(/^www\./, ''));
    const dressed = await Look.restore(currentStoreUrl).catch(() => false);
    showStoreDetails(tab, dressed);

    chrome.storage.onChanged.addListener((changes, area) => {
        const change = area === 'local' && changes[stateKey()];
        if (change && change.newValue) onScrapeState(change.newValue);
    });
    await openStore();
});

function openWindow(path, width, height) {
    chrome.windows.create({
        url: chrome.runtime.getURL(path), type: 'popup', focused: true,
        width: Math.min(screen.availWidth, width), height: Math.min(screen.availHeight, height),
    });
}

// ── One view at a time ────────────────────────────────────────────

function setView(id) {
    for (const view of ['messageView', 'progressView', 'dataView']) $(view).hidden = view !== id;
}

function setStatus(text, cls = '') {
    $('storeStatus').textContent = text;
    $('storeStatus').className = `store-status ${cls}`;
}

function showMessage(icon, title, text, button = null) {
    $('messageIcon').className = `fas ${icon}`;
    $('messageTitle').textContent = title;
    $('messageText').textContent = text;
    $('extractBtn').hidden = !button;
    if (button) {
        $('extractBtnLabel').textContent = button.label;
        mainAction = button.action;
    }
    setView('messageView');
}

const stateKey = () => `scrape:${currentStoreUrl}`;

async function openStore() {
    const state = (await chrome.storage.local.get(stateKey()))[stateKey()];
    if (state && state.isRunning && Date.now() - state.updatedAt < STALE_AFTER_MS) {
        onScrapeState(state);
        return;
    }
    if (await loadSavedStore()) showSavedStore();
    else await checkStore();
}

async function loadSavedStore() {
    currentStore = await ShopifyDB.getScrapedStore(currentStoreUrl);
    allProductsData = currentStore ? await ShopifyDB.getProductsByStore(currentStoreUrl) : [];
    return Boolean(currentStore);
}

// The product list itself is the test: it is exactly what extraction needs.
async function checkStore() {
    setStatus('Checking…');
    showMessage('fa-spinner fa-spin', 'Checking this site…', 'Looking for its products.');
    let available = false, locked = false;
    try {
        const resp = await fetchWithTimeout(`${currentStoreUrl}/products.json?limit=1`, { timeout: 12000 });
        if (resp.status === 429 || resp.status >= 500) throw new Error(`HTTP ${resp.status}`);
        locked = new URL(resp.url).pathname === '/password';
        available = resp.ok && Array.isArray((await resp.json().catch(() => ({}))).products);
    } catch {
        setStatus('No answer', 'bad');
        showMessage('fa-plug-circle-xmark', 'The site did not answer', 'Check your connection, or try again in a moment.',
            { label: 'Try Again', action: checkStore });
        return;
    }
    if (available) {
        setStatus('Shopify store', 'good');
        showMessage('fa-store', 'Ready to extract', 'Products, collections, blog posts, pages and policies will be saved on this computer.',
            { label: 'Extract Data', action: startExtraction });
    } else if (locked) {
        setStatus('Locked', 'bad');
        showMessage('fa-lock', 'This store is locked', 'Its owner has put it behind a password, so its products are not public.',
            { label: 'Try Again', action: checkStore });
    } else {
        setStatus('Online store', 'good');
        showMessage('fa-store', 'Ready to extract', 'This site has no open Shopify list, so products are read from the site’s own pages. A large store can take a while.',
            { label: 'Extract Data', action: startExtraction });
    }
}

async function startExtraction() {
    $('stopBtn').disabled = false;
    showProgress({ progress: 0, message: 'Connecting to store…', products: 0, collections: 0 });
    let started = false;
    for (let i = 0; i < 3 && !started; i++) {
        if (i) await new Promise(r => setTimeout(r, 500));
        try {
            started = Boolean((await chrome.runtime.sendMessage({ action: 'startScraping', storeUrl: currentStoreUrl, pageUrl: currentPageUrl }))?.ok);
        } catch { /* worker still starting */ }
    }
    if (!started) onScrapeState({ isRunning: false, error: 'The extension could not start. Close this popup and open it again.' });
}

// What was read so far is kept
function stopExtraction() {
    $('stopBtn').disabled = true;
    chrome.runtime.sendMessage({ action: 'stopScraping', storeUrl: currentStoreUrl }).catch(() => { });
}

function showProgress(state) {
    setStatus('Extracting…', 'busy');
    $('progressMessage').textContent = state.message;
    $('productsCount').textContent = state.products.toLocaleString();
    document.querySelector('.percentage').textContent = `${state.progress}%`;
    document.querySelector('.ring-value').style.strokeDashoffset = 2 * Math.PI * 50 * (1 - state.progress / 100);
    setView('progressView');
}

async function onScrapeState(state) {
    if (state.isRunning) { showProgress(state); return; }

    const hasData = await loadSavedStore();
    if (!hasData) {
        setStatus('Failed', 'bad');
        showMessage('fa-triangle-exclamation', 'Extraction failed', state.error || 'Nothing was saved.',
            { label: 'Try Again', action: startExtraction });
        return;
    }
    showSavedStore();
    if (state.error) {
        showNotice('bad', `Refresh failed: ${state.error} Your saved data is still here.`);
    } else if (state.stopped) {
        showNotice('warn', `Stopped. ${state.products.toLocaleString()} products are saved. Use Refresh to read the whole store.`);
    } else if (state.warnings.length) {
        const [first, ...rest] = state.warnings;
        showNotice('warn', `Some parts could not be read: ${first}${rest.length ? ` and ${rest.length} more` : ''}. Use Refresh to try again.`);
    } else if (state.isRefresh) {
        showNotice('good', state.added || state.removed
            ? `Updated: ${state.added.toLocaleString()} new, ${state.removed.toLocaleString()} removed.`
            : 'Up to date. No products were added or removed.');
    }
}

function showNotice(cls, text) {
    $('notice').className = `notice ${cls}`;
    $('notice').textContent = text;
    $('notice').hidden = false;
}

// ── Saved data and export ────────────────────────────────────────────────────

const EXPORT_TYPES = [
    // value, icon, tile label, one, many, list of the saved items
    ['products', 'fa-cubes', 'Products', 'product', 'products', () => allProductsData],
    ['collections', 'fa-layer-group', 'Collections', 'collection', 'collections', () => currentStore.collections],
    ['blogs', 'fa-newspaper', 'Blog posts', 'blog post', 'blog posts', () => currentStore.blogArticles],
    ['pages', 'fa-file-lines', 'Pages', 'page', 'pages', () => currentStore.pages],
    ['policies', 'fa-shield-halved', 'Policies', 'policy', 'policies', () => currentStore.policies],
];

const selectedType = () => document.querySelector('#exportTypes input:checked')?.value;

function showSavedStore() {
    setStatus('Data saved', 'good');
    $('notice').hidden = true;
    const when = new Date(currentStore.scrapedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    $('savedMeta').textContent = `Updated ${when}`;

    let checked = false;
    $('exportTypes').replaceChildren(...EXPORT_TYPES.map(([value, icon, label, , , list]) => {
        const count = (list() || []).length;
        const tile = document.createElement('label');
        tile.className = 'tile';
        tile.innerHTML = `
            <input type="radio" name="exportType" value="${value}">
            <i class="fas ${icon}"></i>
            <span class="tile-count">${count.toLocaleString()}</span>
            <span class="tile-label">${label}</span>`;
        const input = tile.querySelector('input');
        input.disabled = !count;
        if (count && !checked) checked = input.checked = true;
        input.addEventListener('change', updateExportControls);
        return tile;
    }));

    const option = (value, label, count) => {
        const opt = new Option(`${label} (${count.toLocaleString()})`, value);
        opt.dataset.count = count;
        return opt;
    };
    $('collectionSelect').replaceChildren(
        option('', 'All products', allProductsData.length),
        ...(currentStore.collections || [])
            .map(c => [c, collectionCount(c.handle)])
            .filter(([, count]) => count)
            .map(([c, count]) => option(c.handle, c.title, count)));

    updateExportControls();
    setView('dataView');
    if ((currentStore.dataVersion || 1) < DATA_VERSION) {
        showNotice('warn', 'Saved by an older version, which could miss some products. Use Refresh to complete it.');
    }
}

// Same rule as Csv.productsInCollection, so the number shown equals the products exported
function collectionCount(handle) {
    const ids = currentStore.collectionProductIds && currentStore.collectionProductIds[handle];
    return ids ? new Set(ids).size : allProductsData.filter(p => p.collection_handle === handle).length;
}

function updateExportControls() {
    const type = selectedType();
    const isProducts = type === 'products';
    $('collectionField').hidden = !isProducts;
    $('viewResultsBtn').disabled = !allProductsData.length;
    $('downloadBtn').disabled = !type;
    if (!type) { $('downloadLabel').textContent = 'Nothing to download'; return; }

    const [, , , one, many, list] = EXPORT_TYPES.find(t => t[0] === type);
    const count = isProducts ? Number($('collectionSelect').selectedOptions[0].dataset.count) : list().length;
    $('downloadLabel').textContent = `Download ${count.toLocaleString()} ${count === 1 ? one : many}`;
}

async function downloadSelected() {
    const type = selectedType();
    const name = (label) => Csv.baseName(currentStoreUrl, label);
    $('downloadBtn').disabled = true;
    try {
        let files;
        if (type === 'collections') files = Csv.collectionFiles(currentStore.collections, name('collections'));
        else if (type === 'blogs') files = Csv.articleFiles(currentStore.blogArticles, name('blog_posts'));
        else if (type === 'pages') files = Csv.pageFiles(currentStore.pages, name('pages'));
        else if (type === 'policies') files = Csv.policyFiles(currentStore.policies, name('policies'));
        else {
            const handle = $('collectionSelect').value;
            const col = currentStore.collections.find(c => c.handle === handle);
            files = col
                ? Csv.productFiles(Csv.productsInCollection(allProductsData, handle, currentStore.collectionProductIds, col.title), name(col.title))
                : Csv.productFiles(allProductsData, name('products'));
        }
        await Csv.download(files);
        showNotice('good', files.length > 1
            ? `Downloaded ${files.length} files, because Shopify accepts up to 15 MB per file. Import them one by one.`
            : `Downloaded ${files[0].name}`);
    } finally {
        updateExportControls();
    }
}

// Fetch helper with timeout to avoid hanging requests
async function fetchWithTimeout(resource, { timeout = 8000, ...options } = {}) {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeout);
    try {
        return await fetch(resource, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(id);
    }
}

// ── Store card ───────────────────────────────────────────────────────────────

function setStoreName(name) {
    $('storeName').textContent = name;
    $('storeName').title = name;
    if (!$('storeAvatar').classList.contains('has-logo')) $('storeAvatar').textContent = ([...name.replace(/^www\./, '')][0] || '?').toUpperCase();
}

// Fills in what the open page tells about the store. Anything not found is simply not
// shown. The page controls these values, so they are only ever set as text.
async function showStoreDetails(tab, dressed) {
    let info;
    try {
        const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: detectStore });
        info = res && res.result;
    } catch (e) {
        console.warn('Store details are not available on this page:', e.message);
    }
    if (!dressed) {
        Look.find(currentStoreUrl, {
            icons: [...(info ? info.icons : []), tab.favIconUrl, `${currentStoreUrl}/apple-touch-icon.png`, `${currentStoreUrl}/favicon.ico`],
            logos: info ? info.logos : [],
            themeColor: info ? info.themeColor : '',
        })
            .catch(e => console.warn('The store logo could not be used:', e.message));
    }
    if (!info) return;

    if (info.storeName) setStoreName(info.storeName);
    if (info.themeName) {
        $('themeName').textContent = info.themeName;
        $('themeVersion').textContent = info.themeVersion ? `v${info.themeVersion.replace(/^v/i, '')}` : '';
        $('themeVersion').hidden = !info.themeVersion;
        $('themeBox').title = `Theme: ${info.themeName}${info.themeId ? ` (ID ${info.themeId})` : ''}`;
        $('themeBox').hidden = false;
    }
}

// Runs inside the store's page (chrome.scripting), so it must not use anything outside itself
function detectStore() {
    const result = {
        storeName: document.querySelector('meta[property="og:site_name"]')?.content?.trim() || '',
        themeId: '',
        themeName: '',
        themeVersion: '',
        icons: [],
        logos: [],
        themeColor: document.querySelector('meta[name="theme-color"]')?.content || '',
    };
    // Largest first; an Apple icon is a full-size logo even when no size is given
    const size = (l) => parseInt(l.getAttribute('sizes'), 10) || (/apple/i.test(l.rel) ? 180 : /svg/i.test(l.type + l.href) ? 150 : 16);
    result.icons = [...document.querySelectorAll('link[rel~="icon" i], link[rel^="apple-touch-icon" i]')]
        .sort((a, b) => size(b) - size(a)).map(l => l.href).slice(0, 6);
    // The logo is the picture that links to the home page; otherwise one that is called a logo.
    // Only near the top: further down are logos of partners and other brands.
    const isHome = (a) => a && a.origin === location.origin && /^\/([a-z]{2}(-[a-z]{2})?\/?)?$/i.test(a.pathname);
    const pictures = [...document.images].filter(i => i.closest('header, [class*="header" i]') || i.getBoundingClientRect().top + scrollY < 250);
    const byLink = pictures.filter(i => isHome(i.closest('a')));
    const byName = pictures.filter(i => /logo/i.test(`${i.className} ${i.src} ${i.alt} ${i.parentElement?.className}`));
    result.logos = (byLink.length ? byLink : byName).map(i => i.currentSrc || i.src);
    // Many stores also name their logo in the data they publish for search engines
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
            for (const item of [JSON.parse(script.textContent)].flat()) {
                const logo = /Organization|Store/.test(item['@type']) && (item.logo?.url || item.logo);
                if (typeof logo === 'string') result.logos.push(new URL(logo, location.href).href);
            }
        } catch (e) { /* not readable */ }
    }
    result.logos = [...new Set(result.logos)].slice(0, 3);
    // This script runs isolated from the page, so window.Shopify is not visible.
    // Every Shopify theme prints the same values in an inline script instead.
    for (const script of document.querySelectorAll('script:not([src])')) {
        const match = script.textContent.match(/Shopify\.theme\s*=\s*(\{[^\n]*?\})\s*;/);
        if (!match) continue;
        try {
            const theme = JSON.parse(match[1]);
            result.themeId = String(theme.id || '');
            result.themeName = String(theme.schema_name || theme.name || '');
            result.themeVersion = String(theme.schema_version || '');
        } catch (e) { /* not readable: the theme is simply not shown */ }
        break;
    }
    return result;
}
