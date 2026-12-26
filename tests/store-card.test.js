// Unusual store details: long names, hostile values, pages without a theme.
const http = require('http');
const L = require('./helper');
const { ok } = L;
const long = 'The Extraordinarily Long Handmade Jewellery & Homeware Company of Jaipur';
const pages = {
    '/long': `<meta property="og:site_name" content="${long}"><script>Shopify.theme = {"name":"x","id":123456789012,"schema_name":"${'Superlongthemename '.repeat(4)}","schema_version":"12.34.56-beta.internal.build.20250101","role":"main"};</script>
<a href="mailto:hello@example.com">m</a><a href="tel:+91%2098765%2043210">t</a>
<a href="https://www.instagram.com/a">i</a><a href="https://facebook.com/a">f</a><a href="https://twitter.com/a">x</a><a href="https://www.tiktok.com/@a">t</a><a href="https://youtube.com/a">y</a><a href="https://pinterest.com/a">p</a>
<script src="https://static.klaviyo.com/a.js"></script><script src="https://cdn.judge.me/a.js"></script><script src="https://staticw2.yotpo.com/a.js"></script><script src="https://config.gorgias.chat/a.js"></script>`,
    '/evil': `<meta property="og:site_name" content="<img src=x onerror=alert(1)>"><script>Shopify.theme = {"name":"<b>hack</b>","id":1,"schema_name":null,"schema_version":null};</script><script type="application/ld+json">{"@type":"Organization","telephone":{"a":1},"email":["x"],"sameAs":["javascript:alert(1)//facebook.com"]}</script><a href="tel:%E0%A4%A">bad</a>`,
    '/plain': '<title>x</title>hello',
};
const srv = http.createServer((q, r) => {
    const h = pages[q.url];
    r.statusCode = h ? 200 : 404;
    if (q.url.startsWith('/products.json') || q.url.startsWith('/collections.json')) {
        r.statusCode = 200;
        r.setHeader('content-type', 'application/json');
        return r.end(
            q.headers.host.startsWith('127')
                ? '{}'
                : '{"products":[{"id":1,"title":"a","handle":"a","variants":[],"images":[],"options":[]}],"collections":[]}',
        );
    }
    r.setHeader('content-type', 'text/html');
    r.end(h || 'nf');
});
(async () => {
    await new Promise((r) => srv.listen(0, r));
    const port = srv.address().port;
    const { ctx, errors, popup } = await L.launch();
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    const open = async (u, n) => {
        const s = await ctx.newPage();
        await s.goto(u);
        const p = await popup(s);
        await p.waitForSelector('#messageView:visible', { timeout: 15000 });
        await p.waitForFunction(() => !document.querySelector('.fa-spinner'));
        await p.waitForTimeout(400);
        await p.screenshot({ path: L.shot(n) });
        ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), n + ' no sideways overflow');
        return p;
    };
    try {
        let p = await open(`http://localhost:${port}/long`, 'e-long.png');
        ok((await p.textContent('#storeName')) == long, 'long name');
        ok(await p.isVisible('#themeBox'), 'theme visible');
        p = await open(`http://localhost:${port}/evil`, 'e-evil.png');
        ok(
            (await p.textContent('#storeName')) == '<img src=x onerror=alert(1)>' && !(await p.$('.store-main img')),
            'page html stays text',
        );
        ok(
            (await p.textContent('#themeName')) == '<b>hack</b>' && !(await p.isVisible('#themeVersion')),
            'no version hidden',
            await p.textContent('#themeName'),
        );
        p = await open(`http://127.0.0.1:${port}/plain`, 'e-plain.png');
        ok(!(await p.isVisible('#themeBox')), 'no theme: nothing shown');
    } catch (e) {
        console.log('FAIL', e.stack);
    }
    console.log('errors', errors);
    await L.finish(ctx);
})();
