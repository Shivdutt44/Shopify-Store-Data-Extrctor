let allStores = [];
let currentShareUrl = '';

document.addEventListener('DOMContentLoaded', async () => {
    await renderHistory();
    document.getElementById('searchInput').addEventListener('input', filterCards);
    document.getElementById('clearAllBtn').addEventListener('click', clearAll);
    document.getElementById('shareModalClose').addEventListener('click', closeShareModal);
    document.getElementById('shareModal').addEventListener('click', (e) => {
        if (e.target === document.getElementById('shareModal')) closeShareModal();
    });
    document.querySelectorAll('.h-share-btn').forEach(btn => {
        btn.addEventListener('click', () => handleShare(btn.dataset.action));
    });
    document.getElementById('shareNativeBtn').addEventListener('click', () => shareCsvFile('native'));
    document.getElementById('shareDownloadBtn').addEventListener('click', () => shareCsvFile('download'));
});

async function renderHistory() {
    const grid = document.getElementById('historyGrid');
    grid.innerHTML = `<div class="h-loading"><i class="fas fa-spinner fa-spin"></i><span>Loading history...</span></div>`;

    allStores = await ShopifyDB.getAllScrapedStores();
    allStores.sort((a, b) => b.scrapedAt - a.scrapedAt);

    updateStats();

    if (!allStores.length) {
        grid.innerHTML = `
            <div class="h-empty">
                <i class="fas fa-inbox"></i>
                <h3>No History Yet</h3>
                <span>Extract a Shopify store to see it here.</span>
            </div>`;
        return;
    }

    grid.innerHTML = '';
    allStores.forEach((store, i) => {
        const card = buildCard(store, i);
        grid.appendChild(card);

        // Async: load real store logo via background script
        loadStoreFavicon(store, card);
    });
}

function formatBytes(bytes) {
    if (!bytes || bytes === 0) return '—';
    if (bytes < 1024)          return `${bytes} B`;
    if (bytes < 1024 * 1024)   return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function loadStoreFavicon(store, card) {
    // Already cached in DB — nothing to do (set above in buildCard)
    if (store.faviconDataUrl) return;

    try {
        const response = await chrome.runtime.sendMessage({
            action: 'fetchFavicon',
            storeUrl: store.storeUrl,
        });

        if (!response || !response.ok || !response.dataUrl) return;
        if (!/^data:image\//i.test(response.dataUrl)) return; // only inline image data

        // Update img in card
        const img = card.querySelector('.h-card-logo img');
        const fallback = card.querySelector('.h-logo-fallback');
        if (img) {
            img.src = response.dataUrl;
            img.style.display = 'block';
            if (fallback) fallback.style.display = 'none';
        }

        // Cache in DB so next open is instant
        await ShopifyDB.updateStoreFavicon(store.storeUrl, response.dataUrl);
    } catch (e) {
        // Silently fail — fallback initials already shown
    }
}

function buildCard(store, index) {
    let domain = store.storeUrl;
    try { domain = new URL(store.storeUrl).hostname; } catch {}

    const initials = domain.slice(0, 2).toUpperCase();

    const date = new Date(store.scrapedAt);
    const dateStr = date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

    const totalProds = store.totalProducts || 0;
    const totalCols  = (store.collections || []).length;
    const totalBlogArticles = (store.blogArticles || []).length;
    const totalPages = (store.pages || []).length;
    const fileSize   = formatBytes(store.fileSizeBytes || 0);
    const extraBadges = [
        totalBlogArticles ? `<div class="h-badge"><i class="fas fa-newspaper"></i> ${totalBlogArticles} Articles</div>` : '',
        totalPages ? `<div class="h-badge"><i class="fas fa-file-alt"></i> ${totalPages} Pages</div>` : '',
    ].join('');

    const card = document.createElement('div');
    card.className = 'h-card';
    card.dataset.url = store.storeUrl;
    card.style.animationDelay = `${index * 0.05}s`;
    // Escape everything that came from storage (defence in depth — storeUrl is an
    // origin today, but this card must stay safe even if that ever changes).
    const esc = Sanitize.escapeHtml;
    const eInitials = esc(initials), eDomain = esc(domain), eUrl = esc(store.storeUrl);
    card.innerHTML = `
        <div class="h-card-body">
            <div class="h-card-identity">
                <div class="h-card-logo">
                    <img src="" alt="${eInitials}" style="display:none">
                    <span class="h-logo-fallback" style="display:flex">${eInitials}</span>
                </div>
                <div class="h-card-name-wrap">
                    <div class="h-card-name" title="${eDomain}">${eDomain}</div>
                    <div class="h-card-url">${eUrl}</div>
                </div>
            </div>

            <div class="h-card-badges">
                <div class="h-badge"><i class="fas fa-cubes"></i> ${totalProds} Products</div>
                <div class="h-badge"><i class="fas fa-layer-group"></i> ${totalCols} Collections</div>
                ${extraBadges}
                <div class="h-badge h-badge-size"><i class="fas fa-file-csv"></i> <span>${fileSize}</span></div>
            </div>

            <div class="h-card-date">
                <i class="fas fa-clock"></i>
                <span>Last updated ${dateStr}</span>
            </div>

            <div class="h-card-actions">
                <button class="h-action-btn h-action-view" title="View products">
                    <i class="fas fa-eye"></i>
                    View
                </button>
                <button class="h-action-btn h-action-download" data-url="${eUrl}" title="Download CSV">
                    <i class="fas fa-file-csv"></i>
                    Download
                </button>
                <button class="h-action-btn h-action-share" data-url="${eUrl}" title="Share">
                    <i class="fas fa-share-alt"></i>
                    Share
                </button>
                <button class="h-action-btn h-action-delete" data-url="${eUrl}" title="Delete">
                    <i class="fas fa-trash"></i>
                    Delete
                </button>
            </div>
        </div>`;

    // Broken logo → show initials (was an inline onerror="", which the MV3 CSP blocks)
    const logoImg = card.querySelector('.h-card-logo img');
    if (logoImg) {
        logoImg.addEventListener('error', () => {
            logoImg.style.display = 'none';
            if (logoImg.nextElementSibling) logoImg.nextElementSibling.style.display = 'flex';
        });
    }

    // If cached favicon available, set immediately (only image data: URLs are accepted)
    if (store.faviconDataUrl && /^data:image\//i.test(store.faviconDataUrl) && logoImg) {
        logoImg.src = store.faviconDataUrl;
        logoImg.style.display = 'block';
        logoImg.nextElementSibling.style.display = 'none';
    }

    // Clickable store name → open in new tab (http/https only)
    card.querySelector('.h-card-name').addEventListener('click', () => {
        const url = Sanitize.safeHttpUrl(store.storeUrl);
        if (url) chrome.tabs.create({ url });
    });

    // View
    card.querySelector('.h-action-view').addEventListener('click', () => {
        chrome.windows.create({
            url: chrome.runtime.getURL(`results.html?store=${encodeURIComponent(store.storeUrl)}`), type: 'popup',
            width: Math.min(screen.availWidth, 1200), height: Math.min(screen.availHeight, 800), focused: true,
        });
    });

    // Download
    card.querySelector('.h-action-download').addEventListener('click', (e) => downloadStore(store, e.currentTarget));

    // Share
    card.querySelector('.h-action-share').addEventListener('click', () => openShareModal(store));

    // Delete
    card.querySelector('.h-action-delete').addEventListener('click', () => deleteStore(store.storeUrl, card));

    return card;
}

// ── Stats ────────────────────────────────────────────────────────────────────

function updateStats() {
    document.getElementById('totalStores').textContent     = allStores.length;
    document.getElementById('totalProducts').textContent   = allStores.reduce((s, x) => s + (x.totalProducts || 0), 0).toLocaleString();
    document.getElementById('totalCollections').textContent = allStores.reduce((s, x) => s + (x.collections || []).length, 0);
}

// ── Search ───────────────────────────────────────────────────────────────────

function filterCards() {
    const q = document.getElementById('searchInput').value.toLowerCase();
    document.querySelectorAll('.h-card').forEach(card => {
        card.style.display = card.dataset.url.toLowerCase().includes(q) ? '' : 'none';
    });
}

// ── Delete ───────────────────────────────────────────────────────────────────

async function removeStore(storeUrl) {
    await ShopifyDB.deleteScrapedStore(storeUrl);
    await chrome.storage.local.remove(`scrape:${storeUrl}`); // its last extraction status
}

async function deleteStore(storeUrl, cardEl) {
    let domain = storeUrl;
    try { domain = new URL(storeUrl).hostname; } catch {}
    if (!confirm(`Delete all cached data for "${domain}"?`)) return;

    await removeStore(storeUrl);
    cardEl.style.transition = 'opacity 0.3s, transform 0.3s';
    cardEl.style.opacity = '0';
    cardEl.style.transform = 'scale(0.9)';
    setTimeout(() => {
        cardEl.remove();
        allStores = allStores.filter(s => s.storeUrl !== storeUrl);
        updateStats();
        if (!document.querySelectorAll('.h-card').length) {
            document.getElementById('historyGrid').innerHTML = `
                <div class="h-empty">
                    <i class="fas fa-inbox"></i>
                    <h3>No History Yet</h3>
                    <span>Extract a Shopify store to see it here.</span>
                </div>`;
        }
    }, 320);
}

async function clearAll() {
    if (!confirm('Clear ALL scrape history? This cannot be undone.')) return;
    for (const s of allStores) await removeStore(s.storeUrl);
    renderHistory();
}

// ── CSV files ─────────────────────────────────────────────────────────────────

async function buildFiles(storeUrl) {
    const products = await ShopifyDB.getProductsByStore(storeUrl);
    return products.length ? Csv.productFiles(products, Csv.baseName(storeUrl, 'products')) : null;
}

// ── CSV Share (native OS share dialog / download) ─────────────────────────────

async function shareCsvFile(mode) {
    const prep    = document.getElementById('sharePrep');
    const nativeBtn   = document.getElementById('shareNativeBtn');
    const downloadBtn = document.getElementById('shareDownloadBtn');

    prep.style.display = 'flex';
    nativeBtn.disabled = true;
    downloadBtn.disabled = true;

    try {
        const files = await buildFiles(currentShareUrl);
        if (!files) { alert('No product data found for this store.'); return; }

        if (mode === 'native' && navigator.canShare) {
            const shared = files.map(f => new File([f.blob], f.name, { type: 'text/csv' }));
            if (navigator.canShare({ files: shared })) {
                await navigator.share({ files: shared, title: `${new URL(currentShareUrl).hostname} products` });
                return;
            }
        }
        await Csv.download(files); // sharing is not available on this device
    } catch (err) {
        if (err.name !== 'AbortError') console.error('Share error:', err);
    } finally {
        prep.style.display = 'none';
        nativeBtn.disabled = false;
        downloadBtn.disabled = false;
    }
}

// ── Download ─────────────────────────────────────────────────────────────────

async function downloadStore(store, btn) {
    const origHTML = btn.innerHTML;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Loading...';
    btn.disabled = true;
    try {
        const files = await buildFiles(store.storeUrl);
        if (files) await Csv.download(files);
        else alert('No product data found for this store.');
    } finally {
        btn.innerHTML = origHTML;
        btn.disabled = false;
    }
}

// ── Share Modal ───────────────────────────────────────────────────────────────

function openShareModal(store) {
    currentShareUrl = store.storeUrl;
    document.getElementById('shareStoreName').textContent = store.storeUrl;
    document.getElementById('shareCopied').style.display = 'none';
    document.getElementById('shareModal').style.display = 'flex';
}

function closeShareModal() {
    document.getElementById('shareModal').style.display = 'none';
}

function handleShare(action) {
    const url = currentShareUrl;
    let domain = url;
    try { domain = new URL(url).hostname; } catch {}

    if (action === 'copy') {
        navigator.clipboard.writeText(url).then(() => {
            document.getElementById('shareCopied').style.display = 'flex';
            setTimeout(() => { document.getElementById('shareCopied').style.display = 'none'; }, 2500);
        });
    } else if (action === 'whatsapp') {
        const text = encodeURIComponent(`Check out this Shopify store: ${url}`);
        chrome.tabs.create({ url: `https://wa.me/?text=${text}` });
    } else if (action === 'email') {
        const subject = encodeURIComponent(`Shopify Store: ${domain}`);
        const body    = encodeURIComponent(`Check out this Shopify store:\n${url}`);
        chrome.tabs.create({ url: `mailto:?subject=${subject}&body=${body}` });
    } else if (action === 'twitter') {
        const text = encodeURIComponent(`Interesting Shopify store: ${url}`);
        chrome.tabs.create({ url: `https://twitter.com/intent/tweet?text=${text}` });
    }
}
