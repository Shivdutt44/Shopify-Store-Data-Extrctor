// Turns what stores publish (Shopify product files, WooCommerce's public list, product pages)
// into one product shape: the one Shopify's products.json uses. Pure functions, no requests.
// The background worker has no DOM, so pages are read with patterns; nothing is ever executed.
(function (global) {
    'use strict';

    const NAMED = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', nbsp: ' ' };

    function decode(s) {
        s = String(s ?? '');
        const cdata = s.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
        if (cdata) return cdata[1].trim();
        return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp|nbsp));/gi, (m, hex, dec, name) => {
            if (name) return NAMED[name.toLowerCase()];
            const code = parseInt(hex || dec, hex ? 16 : 10);
            return code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : m;
        }).trim();
    }

    const first = (v) => (Array.isArray(v) ? v[0] : v);
    const list = (v) => (v === undefined || v === null ? [] : [].concat(v));
    const str = (v) => (typeof v === 'string' ? decode(v) : typeof v === 'number' ? String(v) : '');
    const nameOf = (v) => { const x = first(v); return x && typeof x === 'object' ? str(x.name) : str(x); };

    // "1,299.00", "1.299,00", "₹ 1 299" → "1299.00"; '' when there is no number
    function price(value) {
        let s = str(value).replace(/[^\d.,]/g, '').replace(/^[.,]+|[.,]+$/g, '');
        if (!s) return '';
        const dot = s.lastIndexOf('.'), comma = s.lastIndexOf(',');
        if (dot >= 0 && comma >= 0) s = dot > comma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
        else if (comma >= 0) s = /^\d{1,3}(,\d{2,3})*,\d{3}$/.test(s) ? s.replace(/,/g, '') : s.replace(/,(?=.*,)/g, '').replace(',', '.');
        else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, '');
        const n = Number(s);
        return Number.isFinite(n) ? n.toFixed(2) : '';
    }

    // Shopify allows three options; any further ones are joined into the third
    function threeOptions(names, valuesOf) {
        const join = (a) => (a.length <= 3 ? a : [a[0], a[1], a.slice(2).join(' / ')]);
        return {
            options: join(names).map((name, i) => ({ name, position: i + 1 })),
            values: (v) => { const [option1, option2, option3] = join(names.map(n => valuesOf(v, n) || '')); return { option1, option2, option3 }; },
        };
    }

    // ── Shopify: /products/<handle>.js (prices are in cents) ─────────────────

    function fromShopifyJs(p) {
        if (!p || !p.id || !Array.isArray(p.variants)) return null;
        const cents = (v) => (typeof v === 'number' ? (v / 100).toFixed(2) : null);
        const src = (u) => (typeof u === 'string' ? u.replace(/^\/\//, 'https://') : '');
        const media = new Map(list(p.media).filter(m => m && m.src).map(m => [src(m.src).split('?')[0], m.alt]));
        return {
            id: p.id, title: p.title, handle: p.handle, body_html: p.description || '', vendor: p.vendor,
            product_type: p.type, tags: p.tags, published_at: p.published_at || p.created_at, created_at: p.created_at,
            options: list(p.options).map((o, i) => (typeof o === 'string' ? { name: o, position: i + 1 } : o)),
            images: list(p.images).map(u => ({ src: src(u), alt: media.get(src(u).split('?')[0]) || null })),
            variants: p.variants.map(v => ({
                ...v, price: cents(v.price), compare_at_price: cents(v.compare_at_price), grams: v.weight || 0,
                featured_image: v.featured_image ? { src: src(v.featured_image.src) } : null,
            })),
        };
    }

    // ── WooCommerce: public Store API ────────────────────────────────────────

    function fromWoo(p, variations) {
        const money = (prices, key) => {
            const raw = prices && prices[key];
            return raw === undefined || raw === null || raw === '' ? null : (Number(raw) / 10 ** (prices.currency_minor_unit ?? 2)).toFixed(2);
        };
        const cost = (prices) => {
            const now = money(prices, 'price'), regular = money(prices, 'regular_price');
            return { price: now, compare_at_price: Number(regular) > Number(now) ? regular : null };
        };
        const base = { requires_shipping: true, taxable: true };
        const own = list(p.variations);
        const names = [...new Set(own.flatMap(v => list(v.attributes).map(a => decode(a.name))))];
        const opt = threeOptions(names, (v, n) => decode((list(v.attributes).find(a => decode(a.name) === n) || {}).value || 'Any'));
        // The parent lists term slugs; the readable names are in its attributes
        const terms = new Map(list(p.attributes).flatMap(a => list(a.terms).map(t => [`${decode(a.name)}|${t.slug}`, decode(t.name)])));
        const readable = (v) => ({ attributes: list(v.attributes).map(a => ({ name: a.name, value: terms.get(`${decode(a.name)}|${a.value}`) || a.value })) });
        const images = list(p.images).map(i => ({ src: i.src, alt: decode(i.alt) }));
        const variants = own.length && names.length
            ? own.map(v => {
                const full = variations.get(v.id) || {};
                const image = first(full.images);
                return { ...base, id: v.id, ...opt.values(readable(v)), sku: full.sku || '', ...cost(full.prices || p.prices), featured_image: image ? { src: image.src } : null };
            })
            : [{ ...base, id: p.id, option1: 'Default Title', sku: p.sku || '', ...cost(p.prices) }];
        return {
            id: p.id, title: decode(p.name), handle: slug(p.slug || p.name), body_html: p.description || p.short_description || '',
            vendor: nameOf(p.brands), product_type: decode((first(p.categories) || {}).name || ''),
            tags: list(p.tags).map(t => decode(t.name)), published_at: new Date().toISOString(),
            options: own.length && names.length ? opt.options : [{ name: 'Title', position: 1 }], images, variants,
        };
    }

    // ── Any product page ─────────────────────────────────────────────────────

    const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([\w:@-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)]
        .map(m => [m[1].toLowerCase(), decode(m[2] ?? m[3] ?? m[4])]));
    const isProduct = (n) => list(n['@type']).some(t => /(^|\/)(Product|ProductGroup|IndividualProduct|ProductModel|Vehicle|Book)$/i.test(String(t)) && (n.offers || n.hasVariant || !/Book$/i.test(String(t))));

    function jsonLdProducts(html) {
        const found = [];
        const walk = (n, depth) => {
            if (!n || typeof n !== 'object' || depth > 6) return;
            if (Array.isArray(n)) { n.forEach(x => walk(x, depth + 1)); return; }
            if (isProduct(n)) { found.push(n); return; }
            // Not itemListElement: those are the products of a listing page
            walk(n['@graph'], depth + 1); walk(n.mainEntity, depth + 1); walk(n.mainEntityOfPage, depth + 1);
        };
        for (const [, body] of html.matchAll(/<script[^>]*type\s*=\s*["']?application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
            const text = body.replace(/^\s*(?:<!--|\/\/\s*<!\[CDATA\[|<!\[CDATA\[)|(?:-->|\/\/\s*\]\]>|\]\]>)\s*$/g, '').trim();
            // Raw line breaks and trailing commas are the usual mistakes in hand-made JSON-LD
            for (const attempt of [text, text.replace(/[\u0000-\u001f]+/g, ' ').replace(/,\s*([}\]])/g, '$1')]) {
                try { walk(JSON.parse(attempt), 0); break; } catch { /* try the cleaned text */ }
            }
        }
        return found;
    }

    function offerOf(node) {
        let o = first(node.offers) || {};
        if (o.price === undefined && o.lowPrice === undefined && first(o.offers)) o = first(o.offers);
        const specs = list(o.priceSpecification).filter(s => s && typeof s === 'object');
        const listed = specs.find(s => /ListPrice|Strikethrough|SRP/i.test(String(s.priceType)));
        const spec = specs.find(s => s !== listed) || {};
        const now = price(o.price) || price(o.lowPrice) || price(spec.price);
        const was = listed ? price(listed.price) : '';
        return {
            price: now || null, compare_at_price: Number(was) > Number(now) ? was : null,
            currency: str(o.priceCurrency) || str(spec.priceCurrency),
        };
    }

    function imagesOf(node, pageUrl) {
        const urls = list(node.image).flatMap(i => (i && typeof i === 'object' ? list(i.url || i.contentUrl || i['@id']) : [i]));
        return [...new Set(urls.map(u => absolute(str(u), pageUrl)).filter(Boolean))].map(src => ({ src, alt: null }));
    }

    function absolute(u, base) {
        if (!u) return '';
        try { const x = new URL(u, base); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; }
    }

    function fromJsonLd(node, pageUrl) {
        const base = { requires_shipping: true, taxable: true };
        const sku = (n) => str(n.sku) || str(n.mpn);
        const barcode = (n) => str(n.gtin13) || str(n.gtin) || str(n.gtin12) || str(n.gtin14) || str(n.gtin8);
        const members = list(node.hasVariant).filter(v => v && typeof v === 'object' && (v.offers || v.name));
        const offers = list(node.offers).flatMap(o => (o && o.offers ? list(o.offers) : [o])).filter(o => o && typeof o === 'object');
        let options = [{ name: 'Title', position: 1 }], variants, currency;

        if (members.length) {
            const property = (v, n) => nameOf(v[n]) || nameOf(list(v.additionalProperty).filter(a => a && str(a.name).toLowerCase() === n.toLowerCase()).map(a => str(a.value)));
            let names = list(node.variesBy).map(n => str(n).split(/[/#]/).pop()).filter(n => members.some(v => property(v, n)));
            if (!names.length) names = ['color', 'size', 'material', 'pattern'].filter(n => members.some(v => property(v, n)));
            const opt = names.length ? threeOptions(names, property) : null;
            if (opt) options = opt.options.map(o => ({ ...o, name: o.name[0].toUpperCase() + o.name.slice(1) }));
            variants = members.map(v => {
                const o = offerOf(v.offers ? v : node);
                currency = currency || o.currency;
                return {
                    ...base, ...(opt ? opt.values(v) : { option1: str(v.name) || sku(v) }), sku: sku(v), barcode: barcode(v),
                    price: o.price, compare_at_price: o.compare_at_price, featured_image: imagesOf(v, pageUrl)[0] || null,
                };
            });
        } else if (offers.length > 1 && new Set(offers.map(o => str(o.name) || sku(o))).size === offers.length) {
            variants = offers.map(o => {
                const c = offerOf({ offers: o });
                currency = currency || c.currency;
                return { ...base, option1: str(o.name) || sku(o), sku: sku(o), barcode: barcode(o), price: c.price, compare_at_price: c.compare_at_price };
            });
        } else {
            const o = offerOf(node);
            currency = o.currency;
            variants = [{ ...base, option1: 'Default Title', sku: sku(node), barcode: barcode(node), price: o.price, compare_at_price: o.compare_at_price }];
        }
        return {
            title: str(node.name), body_html: str(node.description), vendor: nameOf(node.brand) || nameOf(node.manufacturer),
            product_type: nameOf(node.category).split(/\s*[>/]\s*/).pop(), images: imagesOf(node, pageUrl), options, variants, currency,
        };
    }

    function fromMicrodata(html, pageUrl) {
        const start = html.search(/itemtype\s*=\s*["']?https?:\/\/schema\.org\/Product["'\s>]/i);
        if (start < 0) return null;
        const part = html.slice(start);
        const all = (name) => [...part.matchAll(new RegExp(`<(\\w+)([^>]*\\bitemprop\\s*=\\s*["']?${name}["'\\s>][^>]*)>?`, 'gi'))].map(m => {
            const a = attrs(m[0]);
            if (a.content || a.src || a.href) return a.content || a.src || a.href;
            const inner = part.slice(m.index + m[0].length).split(new RegExp(`</${m[1]}>`, 'i'))[0];
            return decode(inner.replace(/^[^<]*?>/, s => (m[0].endsWith('>') ? s : '')).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ');
        }).filter(Boolean);
        return fromJsonLd({
            name: all('name')[0], description: all('description')[0], sku: all('sku')[0] || all('mpn')[0], brand: all('brand')[0],
            image: all('image'), offers: { price: all('price')[0] || all('lowPrice')[0], priceCurrency: all('priceCurrency')[0] },
        }, pageUrl);
    }

    function metaOf(html) {
        const meta = {};
        for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
            const a = attrs(tag), key = (a.property || a.name || '').toLowerCase();
            if (key && a.content && !meta[key]) meta[key] = a.content;
        }
        return meta;
    }

    // → product, or null when the page is not a product page.
    // expected: the store itself listed this page as a product, so a page title and image are enough.
    function fromPage(html, pageUrl, expected) {
        const nodes = jsonLdProducts(html);
        const path = (u) => { try { return decodeURI(new URL(u, pageUrl).pathname).replace(/\/$/, ''); } catch { return ''; } };
        const here = nodes.find(n => [n.url, n['@id']].some(u => typeof u === 'string' && path(u) === path(pageUrl)));
        // Several products and none is this page's: a listing
        const node = here || (nodes.length && (expected || new Set(nodes.map(n => str(n.name))).size === 1) ? nodes.find(n => n.hasVariant) || nodes[0] : null);
        const meta = metaOf(html);
        const fromMeta = {
            title: meta['og:title'] || '', body_html: meta['og:description'] || meta.description || '', vendor: meta['product:brand'] || meta['og:brand'] || '',
            price: price(meta['product:price:amount'] || meta['og:price:amount']), currency: meta['product:price:currency'] || meta['og:price:currency'] || '',
            image: absolute(meta['og:image'], pageUrl),
        };
        let p = node ? fromJsonLd(node, pageUrl) : nodes.length ? null : fromMicrodata(html, pageUrl);
        if (!p) {
            if (nodes.length && !expected) return null;
            if (!fromMeta.price && !/product/i.test(meta['og:type'] || '') && !(expected && fromMeta.image)) return null;
            p = fromJsonLd({}, pageUrl);
        }
        p.title = p.title || fromMeta.title;
        if (!p.title) return null;
        p.body_html = p.body_html || fromMeta.body_html;
        p.vendor = p.vendor || fromMeta.vendor;
        p.currency = p.currency || fromMeta.currency;
        if (!p.images.length && fromMeta.image) p.images = [{ src: fromMeta.image, alt: null }];
        if (fromMeta.price && p.variants.every(v => !v.price)) p.variants.forEach(v => { v.price = fromMeta.price; });

        // Several addresses of one product share its canonical address
        let url = pageUrl;
        for (const [tag] of html.matchAll(/<link\b[^>]*\brel\s*=\s*["']?canonical[^>]*>/gi)) {
            const c = absolute(attrs(tag).href, pageUrl);
            if (c && sameSite(c, pageUrl) && new URL(c).pathname.length > 1) url = c;
        }
        const u = new URL(url);
        const key = u.pathname.replace(/\/$/, '') + (/[?&](product_id|id|pid)=/i.test(u.search) ? u.search : '');
        const last = key.split('/').pop().replace(/\.\w{3,5}$/, '');
        return {
            ...p, id: `page:${key}`, handle: slug(/[?=]/.test(last) ? p.title : last) || slug(p.title), url,
            tags: [], published_at: new Date().toISOString(),
        };
    }

    // ── Addresses ────────────────────────────────────────────────────────────

    function slug(s) {
        try { s = decodeURIComponent(s); } catch { /* keep as is */ }
        return String(s).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
    }

    function sameSite(a, b) {
        try {
            const host = (u) => { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.host.toLowerCase().replace(/^www\./, '') : null; };
            return host(a) !== null && host(a) === host(b);
        } catch { return false; }
    }

    const locs = (xml) => [...xml.matchAll(/<loc>([\s\S]*?)<\/loc>/gi)].map(m => decode(m[1])).filter(Boolean);

    const PRODUCTISH = /\/(products?|produkte?|produits?|productos?|p|dp|item|items|shop|buy)\/[^/?#]+|\.html?(?:$|[?#])|product_id=/i;
    const NEVER = /\/(blogs?|news|cart|basket|checkout|account|login|register|search|author|wishlist|compare|wp-admin|wp-content|wp-json|cdn-cgi|feed|policies|privacy[^/]*|terms[^/]*)(\/|$|\?)/i;
    const LISTING = /\/(collections?|categor(?:y|ies)|product-category|product-tag|tags?|pages?|brands?)\/[^/]*\/?$/i;
    const LOCALE = /^\/[a-z]{2}(?:[-_][a-z]{2})?(?=\/)/i;

    // Product candidates of a sitemap: likely ones first, one language version of each
    function candidates(urls) {
        const byPath = new Map();
        for (const url of urls) {
            const { pathname, search } = new URL(url);
            if (pathname === '/' || NEVER.test(pathname) || LISTING.test(pathname)) continue;
            const key = pathname.replace(LOCALE, '') + search;
            if (!byPath.has(key) || !LOCALE.test(pathname)) byPath.set(key, url);
        }
        const all = [...byPath.values()];
        return [...all.filter(u => PRODUCTISH.test(u)), ...all.filter(u => !PRODUCTISH.test(u))];
    }

    // Links worth following when a site has no sitemap. Only harmless query fields are kept, so
    // filter combinations and "add to cart" links are never requested.
    const QUERY_KEYS = /^(page|p|paged|product_id|id|pid|route|path|cat|category|category_id)$/i;
    function links(html, pageUrl) {
        const out = new Set();
        for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
            const href = absolute(decode(m[1] ?? m[2]), pageUrl);
            if (!href || !sameSite(href, pageUrl)) continue;
            const u = new URL(href);
            u.hash = '';
            if (NEVER.test(u.pathname) || /\.(?!html?$|php$|aspx?$)[a-z0-9]{2,5}$/i.test(u.pathname)) continue;
            if ([...u.searchParams].some(([k, v]) => !QUERY_KEYS.test(k) || /cart|account|checkout|login/i.test(v))) continue;
            out.add(u.href);
        }
        return [...out];
    }

    global.Reader = Object.freeze({ decode, price, slug, sameSite, locs, candidates, links, fromShopifyJs, fromWoo, fromPage, isProductUrl: (u) => PRODUCTISH.test(u) });
})(globalThis);
