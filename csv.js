// CSV builders shared by the popup, results, history and background pages, so every
// screen exports exactly the same file. Depends on sanitize.js.
(function (global) {
    'use strict';

    // Shopify rejects product CSVs over 15 MB, so larger exports are split below that.
    const MAX_CSV_BYTES = 14 * 1024 * 1024;

    const PRODUCT_HEADERS = [
        'Handle', 'Title', 'Body (HTML)', 'Vendor', 'Product Category', 'Type', 'Tags',
        'Published', 'Option1 Name', 'Option1 Value', 'Option2 Name', 'Option2 Value',
        'Option3 Name', 'Option3 Value', 'Variant SKU', 'Variant Grams',
        'Variant Inventory Tracker', 'Variant Inventory Qty', 'Variant Inventory Policy',
        'Variant Fulfillment Service', 'Variant Price', 'Variant Compare At Price',
        'Variant Requires Shipping', 'Variant Taxable', 'Variant Barcode',
        'Image Src', 'Image Position', 'Image Alt Text', 'Gift Card',
        'SEO Title', 'SEO Description',
        'Google Shopping / Google Product Category', 'Google Shopping / Gender',
        'Google Shopping / Age Group', 'Google Shopping / MPN',
        'Google Shopping / Condition', 'Google Shopping / Custom Product',
        'Google Shopping / Custom Label 0', 'Google Shopping / Custom Label 1',
        'Google Shopping / Custom Label 2', 'Google Shopping / Custom Label 3',
        'Google Shopping / Custom Label 4', 'Variant Image', 'Variant Weight Unit',
        'Variant Tax Code', 'Cost per item', 'Price / International',
        'Compare At Price / International', 'Status', 'Collection',
    ];

    const text = (v) => (v === null || v === undefined || v === '' ? '' : `"${Sanitize.csvEscape(v)}"`);
    const bool = (v) => (v ? 'true' : 'false');
    const byteLength = (s) => new TextEncoder().encode(s).length;

    // Shopify CDN thumbnail URL → original image
    function fullSizeImage(url) {
        if (!url) return '';
        return String(url).replace(/_(?:[0-9]+x[0-9]+|pico|icon|thumb|small|compact|medium|large|grande)(?=\.[a-zA-Z0-9]+(?:\?.*)?$)/i, '');
    }

    // One product → its CSV lines. Rows that only carry an extra image contain just
    // the handle and the image columns, as in Shopify's own export.
    function productRows(product) {
        const variants = product.variants && product.variants.length ? product.variants : [{}];
        const images = product.images || [];
        const options = product.options || [];
        const optionName = (i) => (options[i] ? options[i].name : '');
        const rows = [];

        for (let i = 0; i < Math.max(variants.length, images.length); i++) {
            const v = variants[i];
            const image = images[i];
            const row = Object.fromEntries(PRODUCT_HEADERS.map(h => [h, '']));
            row['Handle'] = text(product.handle);

            if (v) {
                row['Title'] = text(product.title);
                row['Body (HTML)'] = text(product.body_html);
                row['Vendor'] = text(product.vendor);
                row['Type'] = text(product.product_type);
                row['Tags'] = text(Array.isArray(product.tags) ? product.tags.join(', ') : product.tags);
                row['Published'] = bool(product.published_at);
                row['Option1 Name'] = text(optionName(0));
                row['Option1 Value'] = text(v.option1);
                row['Option2 Name'] = text(optionName(1));
                row['Option2 Value'] = text(v.option2);
                row['Option3 Name'] = text(optionName(2));
                row['Option3 Value'] = text(v.option3);
                row['Variant SKU'] = text(v.sku);
                row['Variant Grams'] = Sanitize.csvNumber(v.grams ?? 0);
                row['Variant Inventory Tracker'] = text(v.inventory_management);
                row['Variant Inventory Qty'] = Sanitize.csvNumber(v.inventory_quantity ?? 0);
                row['Variant Inventory Policy'] = text(v.inventory_policy || 'deny');
                row['Variant Fulfillment Service'] = text(v.fulfillment_service || 'manual');
                row['Variant Price'] = Sanitize.csvNumber(v.price ?? '0.00');
                row['Variant Compare At Price'] = Sanitize.csvNumber(v.compare_at_price);
                row['Variant Requires Shipping'] = bool(v.requires_shipping);
                row['Variant Taxable'] = bool(v.taxable);
                row['Variant Barcode'] = text(v.barcode);
                row['Gift Card'] = bool(product.gift_card);
                row['Variant Image'] = text(fullSizeImage(v.featured_image && v.featured_image.src));
                row['Variant Weight Unit'] = text(v.weight_unit || 'kg');
                row['Status'] = text(product.status || 'active');
                row['Collection'] = text(product.collection_title);
            }
            if (image) {
                row['Image Src'] = text(fullSizeImage(image.src));
                row['Image Position'] = String(i + 1);
                row['Image Alt Text'] = text(image.alt || product.title);
            }
            rows.push(PRODUCT_HEADERS.map(h => row[h]).join(','));
        }
        return rows;
    }

    // Bytes this product adds to the CSV (used for the size shown in History)
    const productBytes = (product) => productRows(product).reduce((s, r) => s + byteLength(r) + 1, 0);

    // Products → one or more files. A product is never split across two files.
    function productFiles(products, baseName) {
        const header = PRODUCT_HEADERS.join(',');
        const parts = [];
        let lines = [header], size = byteLength(header);
        for (const product of products) {
            const rows = productRows(product);
            const bytes = rows.reduce((s, r) => s + byteLength(r) + 1, 0);
            if (lines.length > 1 && size + bytes > MAX_CSV_BYTES) {
                parts.push(lines);
                lines = [header];
                size = byteLength(header);
            }
            for (const r of rows) lines.push(r);
            size += bytes;
        }
        parts.push(lines);
        return parts.map((l, i) => ({
            name: parts.length === 1 ? `${baseName}.csv` : `${baseName}_part${i + 1}of${parts.length}.csv`,
            blob: toBlob(l),
        }));
    }

    function table(headers, records, toCells, baseName) {
        const lines = [headers.join(','), ...records.map(r => toCells(r).join(','))];
        return [{ name: `${baseName}.csv`, blob: toBlob(lines) }];
    }

    const collectionFiles = (collections, baseName) => table(
        ['Handle', 'Title', 'Body (HTML)', 'Published', 'Image Src', 'Image Alt Text', 'Products Count'],
        collections,
        c => [text(c.handle), text(c.title), text(c.description || c.body_html), bool(c.published_at),
            text(c.image && c.image.src), text(c.image && c.image.alt), Sanitize.csvNumber(c.products_count)],
        baseName);

    const articleFiles = (articles, baseName) => table(
        ['Blog Title', 'Blog Handle', 'Article Title', 'Article Handle', 'Author', 'Body (HTML)',
            'Summary (HTML)', 'Tags', 'Published At', 'Updated At', 'Url'],
        articles,
        a => [text(a.blog_title), text(a.blog_handle), text(a.title), text(a.handle), text(a.author),
            text(a.body_html), text(a.summary_html), text(a.tags), text(a.published_at), text(a.updated_at), text(a.url)],
        baseName);

    const pageFiles = (pages, baseName) => table(
        ['Title', 'Handle', 'Body (HTML)', 'Published', 'Published At', 'Created At', 'Updated At'],
        pages,
        p => [text(p.title), text(p.handle), text(p.body_html), bool(p.published_at),
            text(p.published_at), text(p.created_at), text(p.updated_at)],
        baseName);

    const policyFiles = (policies, baseName) => table(
        ['Title', 'Body (HTML)', 'Url'],
        policies, p => [text(p.title), text(p.body), text(p.url)], baseName);

    function toBlob(lines) {
        return new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    }

    // example.com + "products" → example_com_products_2026-01-31
    function baseName(storeUrl, label) {
        let host = 'store';
        try { host = new URL(storeUrl).hostname.replace(/\./g, '_'); } catch { /* keep default */ }
        const slug = String(label).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '') || 'export';
        return `${host}_${slug}_${new Date().toISOString().slice(0, 10)}`;
    }

    // Saves files one after another (several at once can be dropped by the browser)
    async function download(files) {
        for (let i = 0; i < files.length; i++) {
            if (i) await new Promise(r => setTimeout(r, 600));
            const url = URL.createObjectURL(files[i].blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = files[i].name;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
        }
    }

    // Products of one collection. collectionProductIds is the exact membership list; a
    // product can be in many collections but stores only one collection_handle.
    function productsInCollection(products, handle, collectionProductIds, title) {
        const ids = collectionProductIds && collectionProductIds[handle];
        const list = ids
            ? (set => products.filter(p => set.has(String(p.id))))(new Set(ids.map(String)))
            : products.filter(p => p.collection_handle === handle);
        return title === undefined ? list : list.map(p => ({ ...p, collection_title: title, collection_handle: handle }));
    }

    global.Csv = Object.freeze({
        productFiles, productRows, productBytes, collectionFiles, articleFiles, pageFiles, policyFiles,
        baseName, download, productsInCollection, PRODUCT_HEADERS,
    });
})(globalThis);
