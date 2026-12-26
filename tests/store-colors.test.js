// The popup's logo and colours, and that text stays readable on every colour.
const http = require('http');
const L = require('./helper');
const { ok } = L;
const fs = require('fs');
const svg = (b) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${b}</svg>`;
const icons = {
    red: svg('<rect width="64" height="64" fill="#fff"/><circle cx="32" cy="32" r="22" fill="#e11d2e"/>'),
    yellow: svg('<rect width="64" height="64" rx="12" fill="#ffd400"/><path d="M20 20h24v24H20z" fill="#111"/>'),
    blue: svg('<circle cx="32" cy="32" r="30" fill="#1d4ed8"/>'),
    black: svg('<path d="M10 10h44v44H10z" fill="#111"/>'),
    white: svg('<path d="M10 10h44v44H10z" fill="#fff"/>'),
    pink: svg('<circle cx="32" cy="32" r="30" fill="#ff8ac4"/>'),
    mono: null,
    anim: null,
    low: null,
    badge: svg(
        '<ellipse cx="32" cy="32" rx="31" ry="24" fill="#312883"/><ellipse cx="32" cy="32" rx="24" ry="17" fill="#ffee00"/>',
    ),
    none: null,
};
const extra = {
    low: '<link rel="icon" href="/32.png"><header><a href="/"><img src="/a.gif"></a></header>',
    anim: '<link rel="icon" href="/b.svg"><header><a href="/"><img src="/a.gif"></a></header>',
    mono: '<link rel="icon" href="/b.svg"><header><a href="/"><img src="/o.svg"></a><a href="/x"><img class="logo" src="/i.svg"></a></header>',
};
const srv = http.createServer((q, r) => {
    const n = q.headers.host.split('.')[0];
    if (q.url.startsWith('/products.json')) {
        r.setHeader('content-type', 'application/json');
        return r.end('{"products":[]}');
    }
    if (q.url == '/32.png') {
        r.setHeader('content-type', 'image/png');
        return r.end(fs.readFileSync(L.EXT + '/icons/icon32.png'));
    }
    if (q.url == '/a.gif') {
        r.setHeader('content-type', 'image/gif');
        return r.end(fs.readFileSync(require('path').join(__dirname, 'fixtures/animated-logo.gif')));
    }
    if (q.url == '/b.svg' || q.url == '/o.svg') {
        r.setHeader('content-type', 'image/svg+xml');
        return r.end(q.url == '/b.svg' ? icons.yellow : svg('<path d="M0 20h64v20H0z" fill="#2d1f83"/>'));
    }
    if (q.url == '/i.svg' && icons[n]) {
        r.setHeader('content-type', 'image/svg+xml');
        return r.end(icons[n]);
    }
    if (q.url != '/') {
        r.statusCode = 404;
        return r.end('x');
    }
    r.setHeader('content-type', 'text/html');
    r.end(
        `<meta property="og:site_name" content="${n} store">${icons[n] ? '<link rel="icon" href="/i.svg">' : ''}${extra[n] || ''}hi`,
    );
});
(async () => {
    await new Promise((r) => srv.listen(0, r));
    const port = srv.address().port;
    const { ctx, errors, popup } = await L.launch();
    await Promise.all(
        Object.keys(icons).map(async (n) => {
            try {
                const o = `http://${n}.localhost:${port}`;
                const s = await ctx.newPage();
                await s.goto(o + '/');
                let p = await popup(s);
                await p.waitForSelector('#extractBtn:visible');
                await p.waitForTimeout(700);
                // show the data view with invented numbers
                await p.evaluate(async (o) => {
                    const ps = [...Array(12).keys()].map((i) => ({
                        id: i,
                        title: 'P' + i,
                        handle: 'p' + i,
                        variants: [{ price: '1' }],
                        images: [],
                    }));
                    await ShopifyDB.saveProducts(o, ps);
                    await ShopifyDB.saveScrapedStore(o, {
                        dataVersion: 3,
                        totalProducts: 12,
                        collections: [{ id: 1, handle: 'c', title: 'C' }],
                        pages: [{ title: 'x' }],
                    });
                }, o);
                await p.close();
                p = await popup(s);
                await p.waitForSelector('#dataView:visible');
                await p.evaluate(() => showNotice('good', 'Up to date.'));
                await p.bringToFront();
                await p.waitForTimeout(600);
                await p.screenshot({ path: L.shot(`l-${n}.png`) });
                const has = !!(await p.$('.has-logo img'));
                ok(has == (n != 'none'), n + ' logo shown');
                const nat = await p.evaluate(() => {
                    const i = document.querySelector('.has-logo img');
                    return i && [i.naturalWidth, i.naturalHeight];
                });
                if (n == 'low') ok(nat[0] > 90, 'small icon replaced by the sharper header logo', nat);
                const c = await p.evaluate(() => {
                    const rgb = (s) =>
                        s
                            .match(/[\d.]+/g)
                            .slice(0, 3)
                            .map(Number);
                    const st = (q, k) => rgb(getComputedStyle(document.querySelector(q))[k]);
                    const T = Look.contrast;
                    const hero = getComputedStyle(document.querySelector('.hero'))
                        .backgroundImage.match(/rgb\([^)]*\)/g)
                        .map(rgb);
                    return {
                        button: T(st('#downloadBtn', 'color'), st('#downloadBtn', 'backgroundColor')),
                        hero: Math.min(...hero.map((h) => T(h, [255, 255, 255]))),
                        tile: T(
                            st('.tile:has(input:checked) .tile-label', 'color'),
                            st('.tile:has(input:checked)', 'backgroundColor'),
                        ),
                        notice: T(st('.notice', 'color'), st('.notice', 'backgroundColor')),
                        muted: T(st('.saved-meta', 'color'), st('body', 'backgroundColor')),
                        btn: st('#downloadBtn', 'backgroundColor'),
                    };
                });
                ok(
                    [c.button, c.hero, c.tile, c.notice, c.muted].every((x) => x >= 4.5),
                    n + ' readable everywhere',
                    c,
                );
                if (n == 'mono') ok(c.btn.join() == '45,31,131', 'colour from the header logo, not the icon', c.btn);
                if (n == 'anim' || n == 'badge')
                    ok(c.btn[2] > c.btn[0] && c.btn[2] > c.btn[1], n + ': blue chosen', c.btn);
                console.log('   ', n, 'button', c.btn.join());
            } catch (e) {
                ok(false, n, e.message);
            }
        }),
    );
    ok(!errors.filter((e) => /chrome-ext/.test(e) && !/404/.test(e)).length, 'no errors', errors);
    await L.finish(ctx);
})();
