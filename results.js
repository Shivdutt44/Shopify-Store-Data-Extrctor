// Product browser for one saved store: results.html?store=<origin>
document.addEventListener('DOMContentLoaded', async () => {
    const PAGE = 60; // cards added at a time, so large catalogs stay fast
    const $ = (id) => document.getElementById(id);
    const tabs = $('tabs'), content = $('tabContent');
    const esc = Sanitize.escapeHtml;

    const storeUrl = new URLSearchParams(location.search).get('store') || '';
    const store = await ShopifyDB.getScrapedStore(storeUrl);
    const products = store ? await ShopifyDB.getProductsByStore(storeUrl) : [];
    if (!products.length) {
        $('downloadAllBtn').disabled = true;
        content.innerHTML = `
            <div class="error-card">
                <div class="error-title"><i class="fas fa-exclamation-circle"></i> No Data Available</div>
                <div class="error-message">Please extract the store from the extension popup first.</div>
            </div>`;
        return;
    }
    $('storeUrlDisplay').textContent = storeUrl;

    let money = null;
    try { if (store.currency) money = new Intl.NumberFormat(undefined, { style: 'currency', currency: store.currency }); } catch { /* unknown code */ }

    const collections = store.collections || [];
    const views = [
        { icon: 'fa-cubes', title: 'All Products', list: products, showCollection: true, label: 'products' },
        ...collections.map(c => ({
            icon: 'fa-folder', title: c.title, label: c.title,
            list: Csv.productsInCollection(products, c.handle, store.collectionProductIds, c.title),
        })).filter(v => v.list.length),
    ];
    let current = views[0];

    views.forEach((view, i) => {
        const btn = document.createElement('button');
        btn.className = 'tab';
        btn.innerHTML = `<i class="fas ${view.icon}"></i><span>${esc(view.title)}</span><span class="badge">${view.list.length}</span>`;
        btn.addEventListener('click', () => show(i));
        tabs.appendChild(btn);
    });

    function show(index) {
        current = views[index];
        [...tabs.children].forEach((t, i) => t.classList.toggle('active', i === index));
        tabs.children[index].scrollIntoView({ block: 'nearest', inline: 'center' });
        content.innerHTML = `
            <div class="products-header">
                <h2><i class="fas ${current.icon}"></i> ${esc(current.title)} (${current.list.length})</h2>
            </div>
            <div class="products-grid"></div>
            <div class="load-more"></div>`;
        content.scrollTop = 0;
        addCards();
        // Keep adding cards while the end of the grid is near the visible area
        const view = current, sentinel = content.querySelector('.load-more');
        const observer = new IntersectionObserver((entries) => {
            if (view !== current || !sentinel.isConnected || !addMoreIfVisible(entries, sentinel)) observer.disconnect();
        }, { root: content, rootMargin: '600px' });
        observer.observe(sentinel);
        function addMoreIfVisible(entries, el) {
            if (!entries.some(e => e.isIntersecting)) return true;
            const more = addCards();
            if (more) { observer.unobserve(el); observer.observe(el); } // report again if still visible
            return more;
        }
    }

    // Adds the next cards; returns whether more remain
    function addCards() {
        const grid = content.querySelector('.products-grid');
        const start = grid.children.length;
        grid.insertAdjacentHTML('beforeend', current.list.slice(start, start + PAGE).map(p => card(p, current.showCollection)).join(''));
        return grid.children.length < current.list.length;
    }

    // Store owners control every value here, so all of them are escaped or URL-checked
    function card(product, showCollection) {
        const image = Sanitize.safeHttpUrl(product.images?.[0]?.src, Sanitize.NO_IMAGE_SRC);
        const raw = product.variants?.[0]?.price;
        const price = raw === undefined || raw === null ? 'Price not available'
            : money && Number.isFinite(Number(raw)) ? money.format(raw) : String(raw);
        return `
            <div class="product-card">
                <div class="product-image-container">
                    <img class="product-image" loading="lazy" src="${esc(image)}" alt="${esc(product.title)}">
                </div>
                <div class="product-details">
                    <h4 class="product-title" title="${esc(product.title)}">${esc(product.title)}</h4>
                    <div class="product-price">${esc(price)}</div>
                    ${showCollection ? `<div class="product-collection"><i class="fas fa-folder"></i>${esc(product.collection_title || 'No collection')}</div>` : ''}
                    ${product.vendor ? `<div class="product-vendor"><i class="fas fa-industry"></i>${esc(product.vendor)}</div>` : ''}
                </div>
            </div>`;
    }

    // Broken product image → local placeholder (inline onerror="" is blocked by the extension CSP)
    content.addEventListener('error', (e) => {
        const img = e.target;
        if (img.classList?.contains('product-image') && img.src !== Sanitize.NO_IMAGE_SRC) img.src = Sanitize.NO_IMAGE_SRC;
    }, true);

    // Downloads what is on screen: the selected collection, or all products
    $('downloadAllBtn').addEventListener('click', () =>
        Csv.download(Csv.productFiles(current.list, Csv.baseName(storeUrl, current.label))));

    // Arrows for the row of collections
    const updateArrows = () => {
        $('prevTabBtn').style.display = tabs.scrollLeft > 0 ? 'flex' : 'none';
        $('nextTabBtn').style.display = tabs.scrollLeft < tabs.scrollWidth - tabs.clientWidth - 5 ? 'flex' : 'none';
    };
    tabs.addEventListener('scroll', updateArrows);
    window.addEventListener('resize', updateArrows);
    $('prevTabBtn').addEventListener('click', () => tabs.scrollBy({ left: -400, behavior: 'smooth' }));
    $('nextTabBtn').addEventListener('click', () => tabs.scrollBy({ left: 400, behavior: 'smooth' }));

    show(0);
    updateArrows();
});
