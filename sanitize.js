// Output-encoding helpers shared by the extension pages and the background worker.
//
// Trust boundary: everything fetched from a store (products.json, collections.json,
// blogs, pages, policies, page DOM, error text quoting a response body) is controlled
// by whoever owns that store. Never put it into innerHTML, an attribute, a URL or a
// CSV cell without going through one of these helpers.
(function (global) {
    'use strict';

    const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

    // Escape for HTML text content AND quoted attribute values.
    function escapeHtml(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[&<>"'`]/g, c => HTML_ESCAPES[c]);
    }

    // Returns a normalised http(s) URL, or `fallback` for anything else
    // (javascript:, data:, vbscript:, relative junk, unparsable strings).
    function safeHttpUrl(value, fallback = '') {
        if (value === null || value === undefined) return fallback;
        let s = String(value).trim();
        if (s.startsWith('//')) s = 'https:' + s; // Shopify CDN sometimes returns protocol-relative URLs
        try {
            const u = new URL(s);
            return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : fallback;
        } catch {
            return fallback;
        }
    }

    // True when `url` is http(s) and its host is `domain` or a subdomain of it.
    function urlHostMatches(url, domain) {
        try {
            const u = new URL(url);
            if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
            const host = u.hostname.toLowerCase();
            return host === domain || host.endsWith('.' + domain);
        } catch {
            return false;
        }
    }

    // ── CSV ────────────────────────────────────────────────────────────────────
    // Spreadsheet apps (Excel, Sheets, LibreOffice) execute cells that start with
    // = + - @ TAB CR as formulas (HYPERLINK exfiltration, DDE). A leading apostrophe
    // makes them literal text. Plain numbers such as "-5" or "+12.50" are left alone,
    // so prices/quantities/SKUs that are just numbers are unchanged.
    const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

    function neutralizeFormula(s) {
        if (/^[=@\t\r\n]/.test(s)) return "'" + s;
        if (/^[+-]/.test(s) && !PLAIN_NUMBER.test(s)) return "'" + s;
        return s;
    }

    // Value for INSIDE a double-quoted CSV cell (callers add the surrounding quotes).
    function csvEscape(value) {
        if (value === null || value === undefined) return '';
        return neutralizeFormula(String(value)).replace(/"/g, '""');
    }

    // Complete CSV cell for a field that should be numeric. Real numbers are written
    // bare (as before); anything else is quoted + neutralised so a store can't inject
    // extra columns, line breaks or formulas through e.g. "price".
    function csvNumber(value) {
        if (value === null || value === undefined || value === '') return '';
        const s = String(value).trim();
        return PLAIN_NUMBER.test(s) ? s : `"${csvEscape(value)}"`;
    }

    // Local "No Image" placeholder (replaces the third-party via.placeholder.com).
    const NO_IMAGE_SRC = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300">' +
        '<rect width="300" height="300" fill="#cccccc"/>' +
        '<text x="150" y="158" font-family="Arial,sans-serif" font-size="22" fill="#969696" text-anchor="middle">No Image</text>' +
        '</svg>'
    );

    global.Sanitize = Object.freeze({
        escapeHtml, safeHttpUrl, urlHostMatches, csvEscape, csvNumber, NO_IMAGE_SRC,
    });
})(globalThis);
