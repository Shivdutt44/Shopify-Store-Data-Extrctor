// Stores without an open Shopify list: missing products, WooCommerce, product pages, links, limits, Stop.
const http = require('http'),
    zlib = require('zlib');
const L = require('./helper');
const { ok } = L;
const ld = (o) =>
    `<html><head><script type="application/ld+json">${JSON.stringify(o)}</script></head><body>x</body></html>`;
const J = (o, c = 200) => ({ c, t: 'application/json', b: JSON.stringify(o) }),
    H = (b, c = 200) => ({ c, t: 'text/html', b }),
    X = (u) => ({
        c: 200,
        t: 'application/xml',
        b: `<urlset>${u.map((x) => `<url><loc>${x}</loc></url>`).join('')}</urlset>`,
    }),
    I = (u) => ({
        c: 200,
        t: 'application/xml',
        b: `<sitemapindex>${u.map((x) => `<sitemap><loc>${x}</loc></sitemap>`).join('')}</sitemapindex>`,
    });
const hits = {};
const sites = {
    // products.json has 3 of 5; the sitemap knows the rest; one of them is gone (404)
    gap: (p, o) => {
        const js = (n) => ({
            id: n,
            title: 'P' + n,
            handle: 'p' + n,
            description: 'd',
            type: 'T',
            vendor: 'V',
            tags: ['a'],
            published_at: '2025',
            options: [{ name: 'Size', position: 1, values: ['S'] }],
            images: ['//cdn.shopify.com/a.jpg'],
            variants: [
                {
                    id: n * 10,
                    option1: 'S',
                    price: 123450,
                    compare_at_price: 200000,
                    weight: 5,
                    sku: 's',
                    barcode: 'b',
                },
            ],
        });
        if (p == '/meta.json') return J({ currency: 'INR' });
        if (p == '/collections.json') return J({ collections: [] });
        if (p == '/products.json')
            return J({ products: [1, 2, 3].map((n) => ({ ...js(n), variants: [{ price: '1.00' }], images: [] })) });
        if (p == '/sitemap.xml') return I([o + '/sitemap_products_1.xml?from=1&amp;to=2']);
        if (p == '/sitemap_products_1.xml')
            return X([o + '/', ...[1, 2, 3, 4, 5, 6].map((n) => o + '/products/p' + n)]);
        if (p == '/products/p4.js') return J(js(4));
        if (p == '/products/p5.json')
            return J({
                product: {
                    ...js(5),
                    body_html: 'x',
                    tags: 'a, b',
                    variants: [{ option1: 'S', price: '9.00' }],
                    images: [],
                },
            });
    },
    closed: (p, o) => {
        if (['/products.json', '/collections.json'].includes(p)) return H('no', 403);
        return sites.gap(p, o);
    },
    woo: (p, o, q) => {
        if (p != '/wp-json/wc/store/v1/products') return;
        const pr = (a, b) => ({ price: a, regular_price: b || a, currency_minor_unit: 2, currency_code: 'GBP' });
        if (+q.get('page') > 1) return J([]);
        if (q.get('type') == 'variation')
            return J([
                { id: 21, sku: 'RS', prices: pr('1500', '2000'), images: [{ src: 'https://x/rs.jpg' }] },
                { id: 22, sku: 'RM', prices: pr('1600') },
            ]);
        return J([
            {
                id: 1,
                name: 'Mug &#8211; Blue',
                slug: 'mug',
                description: '<p>m</p>',
                prices: pr('999'),
                images: [{ src: 'https://x/m.jpg', alt: '' }],
                categories: [{ id: 5, name: 'Home &amp; Co', slug: 'home' }],
                tags: [{ name: 't' }],
                variations: [],
                attributes: [],
            },
            {
                id: 2,
                name: 'Tee',
                slug: 'tee',
                description: '',
                prices: pr('1500'),
                images: [],
                categories: [
                    { id: 5, name: 'Home &amp; Co', slug: 'home' },
                    { id: 6, name: 'Wear', slug: 'wear' },
                ],
                tags: [],
                attributes: [
                    {
                        name: 'Size',
                        terms: [
                            { name: 'Small', slug: 's' },
                            { name: 'Medium', slug: 'm' },
                        ],
                    },
                ],
                variations: [
                    { id: 21, attributes: [{ name: 'Size', value: 's' }] },
                    { id: 22, attributes: [{ name: 'Size', value: 'm' }] },
                ],
            },
        ]);
    },
    // gz product sitemap, one flaky page, one without a price, language copies, same last path part twice
    pages: (p, o) => {
        if (p == '/robots.txt') return { c: 200, t: 'text/plain', b: `Sitemap: ${o}/sm/index.xml` };
        if (p == '/sm/index.xml') return I([o + '/sm/products-1.xml.gz', o + '/sm/categories.xml']);
        if (p == '/sm/products-1.xml.gz')
            return {
                c: 200,
                t: 'application/gzip',
                b: zlib.gzipSync(
                    X(
                        [...Array(30).keys()]
                            .map((i) => o + '/item-' + i)
                            .concat(o + '/fr/item-1', o + '/a/lamp', o + '/b/lamp', o + '/noprice'),
                    ).b,
                ),
            };
        if (p == '/item-7' && (hits.x = (hits.x || 0) + 1) < 6) return H('err', 500);
        const m = p.match(/^\/(item-\d+|a\/lamp|b\/lamp)$/);
        if (m)
            return H(
                ld({
                    '@type': 'Product',
                    name: m[1],
                    sku: m[1],
                    brand: { name: 'B' },
                    image: ['/i.jpg'],
                    offers: { '@type': 'Offer', price: '1,234.50', priceCurrency: 'EUR' },
                }),
            );
        if (p == '/noprice')
            return H('<meta property="og:title" content="NP"><meta property="og:image" content="/n.jpg">');
    },
    // no sitemap: only links
    crawl: (p, o, q) => {
        if (p == '/')
            return H(
                '<a href="/category/one">c</a><a href="/about">a</a><a href="/cart?add-to-cart=1">x</a><a href="https://other.example/p">o</a>',
            );
        if (p == '/about') return H('<meta property="og:title" content="About">');
        if (p == '/category/one') {
            const n = +(q.get('page') || 1);
            return H(
                [0, 1, 2]
                    .map((i) => `<a href="/deep/thing-${n}${i}?utm=1">bad</a><a href='/deep/thing-${n}${i}'>t</a>`)
                    .join('') + (n < 3 ? `<a href="/category/one?page=${n + 1}">n</a>` : ''),
            );
        }
        if (p.startsWith('/deep/'))
            return H(
                `<div itemscope itemtype="https://schema.org/Product"><h1 itemprop="name">${p.slice(6)}</h1><span itemprop="price">$12.00</span></div>`,
            );
        if (p.startsWith('/cart')) hits.cart = 1;
    },
    busy: (p, o) => {
        const n = Date.now();
        if (p != '/' && p != '/favicon.ico') {
            hits.b = hits.b || [];
            hits.b.push(n);
            if (hits.b.length > 8 && n - hits.b[8] < 9000) return H('slow down', 429);
        }
        return sites.gap(p, o);
    },
    locked: (p) => (p == '/password' ? H('pw') : { c: 302, h: { location: '/password' } }),
    blocked: () => H('<title>Just a moment</title>', 403),
    none: (p, o) => (p == '/' ? H('hello <a href="/x">x</a>') : p == '/x' ? H('x') : undefined),
    slow: (p, o) => {
        if (p == '/sitemap.xml') return X([...Array(400).keys()].map((i) => o + '/product/s' + i));
        if (p.startsWith('/product/'))
            return { ...H(ld({ '@type': 'Product', name: p, offers: { price: 1, priceCurrency: 'USD' } })), d: 200 };
    },
};
const start = async (n) => {
    const s = http.createServer((q, r) => {
        const u = new URL(q.url, 'http://x');
        const a = sites[n](u.pathname, `http://localhost:${s.address().port}`, u.searchParams) || H('nf', 404);
        setTimeout(() => {
            r.writeHead(a.c, { 'content-type': a.t || 'text/html', ...a.h });
            r.end(a.b);
        }, a.d || 0);
    });
    await new Promise((r) => s.listen(0, r));
    return s;
};
(async () => {
    const { ctx, errors, popup } = await L.launch();
    const srv = [];
    const run = async (n, after) => {
        try {
            const s = await start(n);
            srv.push(s);
            const o = `http://localhost:${s.address().port}`;
            const t = await ctx.newPage();
            await t.goto(o + '/').catch(() => {});
            const p = await popup(t);
            if (n == 'locked') {
                await p.waitForFunction(() => /locked/.test(messageTitle.textContent));
                ok(true, 'locked store explained');
                return;
            }
            await p.waitForSelector('#extractBtn:visible', { timeout: 15000 });
            if (n == 'pages') await p.screenshot({ path: L.shot('u-ready.png') });
            await p.click('#extractBtn');
            if (n == 'slow') {
                await p.waitForFunction(() => +productsCount.textContent > 10);
                await p.screenshot({ path: L.shot('u-progress.png') });
                await p.click('#stopBtn');
            }
            await p.waitForFunction(() => !dataView.hidden || /failed/.test(messageTitle.textContent), null, {
                timeout: 75000,
            });
            const has = await p.isVisible('#dataView');
            const x = {
                p,
                has,
                notice: await p.textContent('#notice'),
                msg: await p.textContent('#messageText'),
                tiles: await p.$$eval('.tile-count', (e) => e.map((y) => y.textContent).join()),
                rows: has ? (await L.dl(p, '#downloadBtn')).rows : [],
            };
            await after(x);
        } catch (e) {
            ok(false, n + ' exception', e.message.slice(0, 300));
        }
    };
    const H1 = (x) => new Set(x.rows.map((r) => r.Handle)).size;
    await Promise.all([
        run('gap', async (x) => {
            ok(H1(x) == 5 && x.notice == '', 'gap: 5 of 5, gone one ignored', [H1(x), x.notice]);
            const r = x.rows.find((r) => r.Handle == 'p4');
            ok(
                r['Variant Price'] == '1234.50' &&
                    r['Variant Compare At Price'] == '2000.00' &&
                    r['Image Src'] == 'https://cdn.shopify.com/a.jpg' &&
                    r['Option1 Name'] == 'Size',
                'gap: .js mapped',
                r,
            );
        }),
        run('closed', async (x) =>
            ok(H1(x) >= 2 && !/Full product/.test(x.notice), 'closed list: read through sitemap', [H1(x), x.notice]),
        ),
        run('woo', async (x) => {
            ok(H1(x) == 2 && x.tiles.startsWith('2,2,') && x.notice == '', 'woo products + categories', [
                x.tiles,
                x.notice,
            ]);
            const t = x.rows.filter((r) => r.Handle == 'tee');
            ok(
                t.length == 2 &&
                    t[0]['Option1 Value'] == 'Small' &&
                    t[0]['Variant Price'] == '15.00' &&
                    t[0]['Variant Compare At Price'] == '20.00' &&
                    t[1]['Variant SKU'] == 'RM',
                'woo variants',
                t,
            );
            ok(x.rows.find((r) => r.Handle == 'mug').Title == 'Mug – Blue', 'woo title');
        }),
        run('pages', async (x) => {
            ok(x.rows.length == 33 && H1(x) == 33, 'pages: all 33 incl. flaky + same-name', [x.rows.length, H1(x)]);
            ok(/price of 1 products/.test(x.notice), 'pages: missing price reported', x.notice);
            ok(x.rows[0]['Variant Price'] == '1234.50' && x.rows[0].Published == 'true', 'pages: price');
            await x.p.screenshot({ path: L.shot('u-data.png') });
        }),
        run('crawl', async (x) => {
            ok(H1(x) == 9 && !hits.cart, 'crawl: 9 products over 3 listing pages, no cart request', [H1(x), hits.cart]);
            ok(x.rows[0]['Variant Price'] == '12.00', 'crawl price', x.rows[0]);
        }),
        run('locked'),
        run('busy', async (x) =>
            ok(H1(x) == 5 && x.notice == '' && hits.b.length < 60, '429 for 9 s: nothing lost', [
                H1(x),
                x.notice,
                hits.b.length,
            ]),
        ),
        run('blocked', async (x) => ok(!x.has && /does not allow/.test(x.msg), 'blocked explained', x.msg)),
        run('none', async (x) => ok(!x.has && /No products were found/.test(x.msg), 'no products explained', x.msg)),
        run('slow', async (x) =>
            ok(
                x.has && /^Stopped\. \d+ products are saved/.test(x.notice) && H1(x) > 10 && H1(x) < 200,
                'stop keeps data',
                [x.notice, H1(x)],
            ),
        ),
    ]);
    ok(!errors.filter((e) => /^chrome-ext/.test(e)).length, 'no popup errors', errors);
    await L.finish(ctx);
})();
