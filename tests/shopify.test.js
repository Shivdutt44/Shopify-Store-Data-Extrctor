// A Shopify store: extraction, exports, refresh, saved stores, and error messages.
const http = require('http');
const L = require('./helper');
const { ok } = L;
let S = { n: 260, fail: false, down: false, rl: true };
const cols = [...Array(35)].map((_, i) => ({
    id: i + 1,
    handle: 'c' + i,
    title: i == 3 ? '<b>Sum"mer</b>' : 'Col ' + i,
    description: i % 2 ? 'd' : '',
    published_at: '2025',
    image: null,
    products_count: i == 34 ? 0 : 1,
}));
const prod = (i) => ({
    id: 7e12 + i,
    title: i == 5 ? '<img src=x onerror=alert(1)>' : 'P' + (i == 8 ? 7 : i),
    handle: 'p' + i,
    body_html: i == 9 ? '' : '<p>b,"x"</p>',
    vendor: 'V',
    product_type: 'T',
    tags: ['a', 'b'],
    published_at: '2025',
    options: [{ name: 'Size' }],
    variants: [
        { option1: 'S', price: '10.00', sku: '=1+1', grams: 5, compare_at_price: null },
        { option1: 'M', price: '11.00', sku: 'm' },
    ],
    images: i == 4 ? [] : [1, 2, 3].map((k) => ({ src: `https://cdn.shopify.com/i${k}_100x100.jpg` })),
});
// c0: all but last 10 (orphans); c1: first 20; others: product 0
const members = (c) => (c == 0 ? [...Array(S.n - 10).keys()] : c == 1 ? [...Array(20).keys()] : c == 34 ? [] : [0]);
const srv = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x'),
        p = u.pathname,
        lim = +(u.searchParams.get('limit') || 30),
        pg = +(u.searchParams.get('page') || 1);
    const J = (o) => {
        r.setHeader('content-type', 'application/json');
        r.end(JSON.stringify(o));
    };
    const page = (a) => a.slice((pg - 1) * lim, pg * lim);
    const H = (h, c = 200) => {
        r.statusCode = c;
        r.setHeader('content-type', 'text/html');
        r.end(h);
    };
    const X = (x) => {
        r.setHeader('content-type', 'application/xml');
        r.end(x);
    };
    if (S.down) {
        r.statusCode = 503;
        return r.end();
    }
    if (S.plain && p != '/') return H('no', 404);
    if (p == '/meta.json') return J({ currency: 'INR' });
    if (p == '/collections.json') return J({ collections: page(cols) });
    let m;
    if ((m = p.match(/^\/collections\/c(\d+)\/products.json/))) {
        if (m[1] == '1' && S.fail) {
            r.statusCode = 500;
            return r.end();
        }
        if (m[1] == '2' && S.rl) {
            S.rl = false;
            r.statusCode = 429;
            return r.end();
        }
        return J({ products: page(members(+m[1]).map(prod)) });
    }
    if (p == '/products.json') return J({ products: page([...Array(S.n).keys()].map(prod)) });
    if (p == '/pages.json')
        return J({
            pages: page(
                [...Array(40).keys()].map((i) => ({ id: i + 1, title: 'pg' + i, handle: 'pg' + i, body_html: 'x' })),
            ),
        });
    if (p == '/sitemap.xml')
        return X(
            `<sitemapindex><sitemap><loc>https://other.host/sitemap_blogs_1.xml?a=1&amp;b=2</loc></sitemap><sitemap><loc>http://x/es/sitemap_blogs_1.xml</loc></sitemap></sitemapindex>`,
        );
    if (p == '/sitemap_blogs_1.xml')
        return X(
            '<urlset>' +
                ['news', 'news/a1', 'news/a2', 'news/old']
                    .map((b) => `<url><loc>https://other.host/blogs/${b}</loc></url>`)
                    .join('') +
                '</urlset>',
        );
    if (p == '/blogs/news.atom')
        return X(
            `<feed><title>My News</title>` +
                ['a1', 'a2']
                    .map(
                        (a) =>
                            `<entry><id>http://h/blogs/news/${a}</id><published>2025</published><updated>2026</updated><link rel="alternate" href="http://h/blogs/news/${a}"/><title>T &amp; ${a}</title><author><name>Ann</name></author><content type="html"><![CDATA[<h1><title>no</title>Body</h1>]]></content></entry>`,
                    )
                    .join('') +
                '</feed>',
        );
    if (p == '/policies/refund-policy')
        return H(
            '<div class="shopify-policy__container"><div class="shopify-policy__title"><h1>Refund &amp; more</h1></div><div class="shopify-policy__body"><div class="rte"><div>30 days</div></div></div></div>',
        );
    if (p == '/robots.txt') {
        r.setHeader('content-type', 'text/plain');
        return r.end('ok');
    }
    if (p == '/')
        return H(
            S.plain
                ? '<title>x</title>hello'
                : `<title>Mock</title><meta property="og:site_name" content="Mock Shop"><script>var Shopify=Shopify||{};Shopify.shop = "mock.myshopify.com";
Shopify.theme = {"name":"Live copy","id":123456789012,"schema_name":"Dawn","schema_version":"15.2","role":"main"};
Shopify.theme.handle="null";var x={"id":9999999999999};</script><script>(function(){function asyncLoad(){var urls=["https:\\/\\/cdn.judge.me\\/w.js"]}})()</script><h1>Hi</h1><a href="/dead">d</a><a href="/robots.txt">k</a>`,
        );
    H('nf', 404);
});
(async () => {
    await new Promise((r) => srv.listen(0, r));
    const base = `http://localhost:${srv.address().port}`;
    const { ctx, sw, id, errors, popup } = await L.launch();
    try {
        const store = await ctx.newPage();
        await store.goto(base + '/');
        let p = await popup(store);
        await p.waitForSelector('#extractBtn:visible');
        ok((await p.textContent('#messageTitle')) == 'Ready to extract', 'no auto-start; shows Ready');
        await p.screenshot({ path: L.shot('s-ready.png') });
        ok(
            !(await sw.evaluate(() => chrome.storage.local.get())) ||
                !Object.keys(await sw.evaluate(() => chrome.storage.local.get())).length,
            'nothing scraped before click',
        );
        await p.click('#extractBtn');
        await p.waitForSelector('#progressView:visible');
        await p.waitForTimeout(150);
        await p.screenshot({ path: L.shot('s-progress.png') });
        await p.close(); // popup closed mid-way
        p = await popup(store);
        await p.waitForSelector('#dataView:visible', { timeout: 40000 });
        await p.waitForTimeout(400);
        await p.screenshot({ path: L.shot('s-data.png') });
        const opts = (s) => p.$$eval(s + ' option', (o) => o.map((x) => x.textContent));
        const tiles = () => p.$$eval('.tile', (t) => t.map((x) => x.innerText.trim().split(/\s+/)[0]).join());
        const e = await tiles();
        ok(e == '260,35,3,40,1', 'all counts', e);
        const c = await opts('#collectionSelect');
        ok(
            c[0] == 'All products (260)' && c[1] == 'Col 0 (250)' && c[2] == 'Col 1 (20)' && c.length == 35,
            'collection counts',
            c.slice(0, 4),
        );
        ok(!(await p.isVisible('#notice')), 'no false warning after 429 retry', await p.textContent('#notice'));
        let d = await L.dl(p, '#downloadBtn');
        ok(new Set(d.rows.map((r) => r.Handle)).size == 260, 'products CSV = 260', d.name);
        const p0 = d.rows.filter((r) => r.Handle == 'p0');
        ok(
            p0.length == 3 &&
                p0[0]['Variant SKU'] == "'=1+1" &&
                p0[0]['Body (HTML)'] == '<p>b,"x"</p>' &&
                p0[2].Title === '' &&
                p0[2]['Image Src'] == 'https://cdn.shopify.com/i3.jpg' &&
                p0[0]['Product Category'] === '',
            'csv row shape',
            p0,
        );
        await p.selectOption('#collectionSelect', 'c1');
        d = await L.dl(p, '#downloadBtn');
        ok(
            (await p.textContent('#downloadLabel')) == 'Download 20 products' &&
                new Set(d.rows.map((r) => r.Handle)).size == 20 &&
                d.rows[0].Collection == 'Col 1',
            'collection CSV = shown count',
            d.name,
        );
        await p.click('.tile:has(input[value=collections])');
        ok(!(await p.isVisible('#collectionField')), 'filter hidden for non-products');
        d = await L.dl(p, '#downloadBtn');
        ok(d.rows.length == 35 && d.rows[1]['Body (HTML)'] == 'd', 'collections CSV');
        await p.click('.tile:has(input[value=blogs])');
        d = await L.dl(p, '#downloadBtn');
        ok(
            d.rows.length == 3 &&
                d.rows[0]['Article Title'] == 'T & a1' &&
                d.rows[0].Author == 'Ann' &&
                d.rows[0]['Blog Title'] == 'My News' &&
                d.rows[0]['Body (HTML)'].includes('Body') &&
                d.rows[2]['Article Handle'] == 'old',
            'blogs CSV',
            d.rows,
        );
        await p.click('.tile:has(input[value=policies])');
        d = await L.dl(p, '#downloadBtn');
        ok(d.rows[0].Title == 'Refund & more' && d.rows[0]['Body (HTML)'].includes('30 days'), 'policy CSV', d.rows);
        await p.click('.tile:has(input[value=pages])');
        d = await L.dl(p, '#downloadBtn');
        ok(d.rows.length == 40, 'pages CSV');
        // refresh up to date / changed / failure
        const refresh = async () => {
            await p.click('#refreshBtn');
            await p.waitForSelector('#progressView:visible');
            await p.waitForSelector('#dataView:visible', { timeout: 50000 });
            await p.waitForTimeout(100);
            return p.textContent('#notice');
        };
        let n = await refresh();
        ok(/Up to date/.test(n), 'refresh unchanged', n);
        S.n = 262;
        n = await refresh();
        ok(/2 new, 0 removed/.test(n), '2 new', n);
        S.n = 259;
        n = await refresh();
        ok(/0 new, 3 removed/.test(n), '3 removed', n);
        S.fail = true;
        S.n = 250;
        n = await refresh();
        ok(/Collection “Col 1”/.test(n), 'partial warning', n);
        ok((await tiles()).startsWith('259,'), 'partial refresh keeps old products', await tiles());
        await p.screenshot({ path: L.shot('s-warn.png') });
        S.fail = false;
        S.down = true;
        n = await refresh();
        ok(/Refresh failed/.test(n), 'refresh failure notice', n);
        ok((await tiles()).startsWith('259,'), 'failure keeps data');
        S.down = false;
        await refresh();
        // theme tab
        const g = (i) => p.textContent('#' + i);
        ok(
            (await g('themeName')) == 'Dawn' &&
                (await g('themeVersion')) == 'v15.2' &&
                (await g('storeName')) == 'Mock Shop' &&
                !(await p.$('#storeExtra,#apps,#contacts')),
            'store card',
            [await g('themeName'), await g('themeVersion'), await g('storeName')],
        );
        // results
        const [w] = await Promise.all([
            ctx.waitForEvent('page'),
            (async () => {
                await p.click('#viewResultsBtn');
            })(),
        ]);
        await w.waitForSelector('.product-card');
        await w.setViewportSize({ width: 1200, height: 800 });
        await w.waitForTimeout(400);
        const b = await w.$$eval('.tab', (t) => t.slice(0, 4).map((x) => x.innerText.replace(/\s+/g, ' ')));
        ok(/250/.test(b[0]) && /240/.test(b[1]) && /20/.test(b[2]) && b.length == 4, 'results tab counts', b);
        const cards = await w.$$eval('.product-card', (x) => x.length);
        ok(cards >= 60 && cards < 250, 'cards lazy', cards);
        await w.evaluate(async () => {
            const c = document.getElementById('tabContent');
            for (let i = 0; i < 30; i++) {
                c.scrollTop = 1e9;
                await new Promise((r) => setTimeout(r, 60));
            }
        });
        ok(
            (await w.$$eval('.product-card', (x) => x.length)) == 250,
            'scroll loads all',
            await w.$$eval('.product-card', (x) => x.length),
        );
        ok(
            (await w.textContent('.product-price')).includes('₹'),
            'store currency',
            await w.textContent('.product-price'),
        );
        await w.evaluate(() => (document.getElementById('tabContent').scrollTop = 0));
        await w.screenshot({ path: L.shot('s-results.png') });
        await w.click('.tab:nth-child(3)');
        d = await L.dl(w, '#downloadAllBtn');
        ok(new Set(d.rows.map((r) => r.Handle)).size == 20, 'results download = shown tab', d.name);
        ok(!(await p.$('.tab-btn')), 'no tabs');
        // history
        const h = await ctx.newPage();
        await h.setViewportSize({ width: 1100, height: 700 });
        await h.goto(`chrome-extension://${id}/history.html`);
        await h.waitForSelector('.h-card');
        await h.waitForTimeout(800);
        await h.screenshot({ path: L.shot('s-history.png') });
        await h.click('.h-action-share');
        await h.waitForTimeout(200);
        await h.screenshot({ path: L.shot('s-share.png') });
        await h.click('#shareModalClose');
        d = await L.dl(h, '.h-action-download');
        ok(new Set(d.rows.map((r) => r.Handle)).size == 250, 'history CSV');
        // old-version data
        await h.evaluate(async (o) => {
            await ShopifyDB.deleteScrapedStore(o);
            await chrome.storage.local.clear();
            await ShopifyDB.saveProducts(o, [
                { id: 1, title: 'a', handle: 'a', collection_handle: 'c0', variants: [], images: [] },
            ]);
            await ShopifyDB.saveScrapedStore(o, { collections: [{ handle: 'c0', title: 'Z' }], totalProducts: 1 });
        }, base);
        p = await popup(store);
        await p.waitForSelector('#dataView:visible');
        ok(/older version/.test(await p.textContent('#notice')), 'old data opens with hint');
        h.on('dialog', (x) => x.accept());
        await h.reload();
        await h.waitForSelector('.h-card');
        await h.click('.h-action-delete');
        await h.waitForSelector('.h-empty');
        ok(true, 'delete store');
        // unsupported + down + chrome page
        S.plain = true;
        p = await popup(store);
        await p.waitForSelector('#extractBtn:visible');
        ok((await p.textContent('#storeStatus')) == 'Online store', 'non-Shopify message');
        S.plain = false;
        S.down = true;
        p = await popup(store);
        await p.waitForFunction(() => document.getElementById('storeStatus').textContent == 'No answer');
        ok(true, 'site down message');
        S.down = false;
        const bl = await ctx.newPage();
        await bl.goto('about:blank');
        p = await popup(bl);
        await p.waitForFunction(() => /Open a store/.test(document.getElementById('messageTitle').textContent));
        ok(true, 'blank tab message');
    } catch (e) {
        ok(false, 'exception', e.stack.slice(0, 900));
    }
    ok(
        !errors.filter((e) => !/ERR_|Failed to load resource|Extraction failed: Error: The site did not/.test(e))
            .length,
        'no page errors',
        errors,
    );
    await L.finish(ctx);
})();
