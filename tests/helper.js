// Shared by the browser tests: loads the built extension into Chromium and opens its popup as a page.
const { chromium } = require('playwright');
const os = require('os'),
    fs = require('fs'),
    path = require('path');
exports.EXT = require('path').join(__dirname, '..', 'dist', 'extension');
const OUTPUT = path.join(__dirname, 'output');
fs.mkdirSync(OUTPUT, { recursive: true });
exports.shot = (name) => path.join(OUTPUT, name);
exports.launch = async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-'));
    const ctx = await chromium.launchPersistentContext(dir, {
        channel: 'chromium',
        headless: true,
        acceptDownloads: true,
        viewport: null,
        args: [`--disable-extensions-except=${exports.EXT}`, `--load-extension=${exports.EXT}`],
    });
    const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
    const id = sw.url().split('/')[2];
    const errors = [];
    const watch = (p) => {
        p.on('pageerror', (e) => errors.push(p.url().slice(0, 80) + ' ' + e.message));
        p.on('console', (m) => {
            if (m.type() === 'error' && p.url().startsWith('chrome-ext'))
                errors.push('console ' + m.text() + ' ' + (m.location().url || ''));
        });
    };
    ctx.on('page', watch);
    sw.on('console', (m) => {
        if (['error', 'warning'].includes(m.type())) console.log('  [sw]', m.text().slice(0, 200));
    });
    const popup = async (storePage, w = 350, h = 600) => {
        const tabId = await sw.evaluate(
            async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id,
            storePage.url(),
        );
        const url = storePage.url();
        const p = await ctx.newPage();
        await p.setViewportSize({ width: w, height: h });
        await p.addInitScript(
            ([id, url]) => {
                chrome.tabs.query = async () => [{ id, url }];
            },
            [tabId, url],
        );
        await p.goto(`chrome-extension://${id}/popup.html`);
        return p;
    };
    return { ctx, sw, id, errors, popup };
};
let fails = 0;
exports.ok = (c, m, x = '') => {
    console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : ' → ' + JSON.stringify(x)));
    if (!c) fails++;
};
// Ends the test program; the exit code tells the runner whether it passed
exports.finish = async (ctx) => {
    console.log('failures', fails);
    await ctx.close();
    process.exit(fails ? 1 : 0);
};
exports.csv = (t) => {
    t = t.replace(/^\uFEFF/, '');
    const R = [];
    let r = [],
        c = '',
        q = false;
    for (let i = 0; i < t.length; i++) {
        const x = t[i];
        if (q) {
            if (x == '"') {
                if (t[i + 1] == '"') {
                    c += '"';
                    i++;
                } else q = false;
            } else c += x;
        } else if (x == '"') q = true;
        else if (x == ',') {
            r.push(c);
            c = '';
        } else if (x == '\n') {
            r.push(c);
            R.push(r);
            r = [];
            c = '';
        } else c += x;
    }
    r.push(c);
    R.push(r);
    const h = R.shift();
    return R.map((a) => Object.fromEntries(h.map((k, i) => [k, a[i]])));
};
exports.dl = async (p, sel) => {
    const [d] = await Promise.all([p.waitForEvent('download'), p.click(sel)]);
    return { name: d.suggestedFilename(), rows: exports.csv(fs.readFileSync(await d.path(), 'utf8')) };
};
