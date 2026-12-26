// Dresses the popup in the open store's colours: finds its logo, takes the logo's main
// colour and derives every accent from it, dark or light enough to stay readable.
(function (global) {
    'use strict';

    const MAX_SIZE = 256;             // larger logos are reduced to this; smaller ones are never enlarged
    const SHARP_SIZE = 128;           // enough for the avatar on high-resolution screens
    const MAX_ASPECT = 2.2;           // wider logos would be unreadably small in the square avatar
    const MAX_BYTES = 2 * 1024 * 1024;
    const BLACK_AND_WHITE = [43, 47, 46]; // accent for logos without a colour

    // ── Colour arithmetic ────────────────────────────────────────────────────

    const css = (rgb) => `rgb(${rgb.map(Math.round).join(' ')})`;
    const mix = (a, b, share) => a.map((v, i) => v * (1 - share) + b[i] * share);
    const WHITE = [255, 255, 255], INK = [20, 22, 21];

    function luminance(rgb) {
        const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    function contrast(a, b) {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    }
    // Darkens a colour until it stands out from the background. The hue is kept, except that
    // yellow turns towards brown: dark yellow looks like mud.
    function darkenFor(rgb, background, ratio) {
        const hue = hueOf(rgb);
        const step = hue > 38 && hue < 75 ? [0.965, 0.94, 0.93] : [0.96, 0.96, 0.96];
        let c = rgb;
        for (let i = 0; i < 100 && contrast(c, background) < ratio; i++) c = c.map((v, k) => v * step[k]);
        return c;
    }
    function hueOf([r, g, b]) {
        const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
        if (!d) return 0;
        const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        return (h * 60 + 360) % 360;
    }

    // Main colour of RGBA pixels, or null when the logo is black, white or grey.
    // → { color, pale } (pale: the logo would be invisible on white)
    function mainColor(data) {
        const BINS = 24;
        const bins = Array.from({ length: BINS }, () => ({ weight: 0, vivid: 0, sum: [0, 0, 0] }));
        let opaque = 0, colored = 0, light = 0;
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 128) continue;
            opaque++;
            const rgb = [data[i], data[i + 1], data[i + 2]];
            const max = Math.max(...rgb), chroma = max - Math.min(...rgb);
            if (Math.min(...rgb) > 215) light++;
            if (chroma < 38 || chroma / max < 0.2) continue;
            colored++;
            const bin = bins[Math.floor(hueOf(rgb) / (360 / BINS)) % BINS];
            const strength = chroma / max;
            bin.weight += strength;
            // Blurred edges are paler than the real colour, so they count little in its average
            const vivid = strength ** 5;
            bin.vivid += vivid;
            rgb.forEach((v, k) => { bin.sum[k] += v * vivid; });
        }
        const pale = opaque > 0 && light / opaque > 0.9;
        if (!opaque || colored / opaque < 0.04) return { color: null, pale };
        // Neighbouring hues count together, so a gradient is not split between two bins
        const near = (i) => [bins[(i + BINS - 1) % BINS], bins[i], bins[(i + 1) % BINS]];
        const weight = (i) => near(i).reduce((s, b) => s + b.weight, 0);
        const average = (i) => [0, 1, 2].map(k => near(i).reduce((s, b) => s + b.sum[k], 0) / near(i).reduce((s, b) => s + b.vivid, 0));
        // Of a yellow and blue logo, blue makes the better buttons and headings
        const score = (i) => (weight(i) ? (weight(i) + bins[i].weight) * (luminance(average(i)) > 0.5 ? 0.3 : 1) : 0);
        let best = 0;
        for (let i = 1; i < BINS; i++) if (score(i) > score(best)) best = i;
        return { color: average(best), pale };
    }

    // One brand colour → every accent used in popup.css
    function palette(brand) {
        const tint = mix(brand, WHITE, 0.88);
        const accent = darkenFor(brand, tint, 4.6);              // text and icons, also on the tint
        const darkText = contrast(brand, WHITE) < 2.6;           // yellow, lime…: keep the colour, use dark text
        const button = darkText ? brand : darkenFor(brand, WHITE, 4.6);
        return {
            '--accent': css(accent), '--accent-dark': css(accent.map(v => v * 0.85)), '--accent-tint': css(tint),
            '--button': css(button), '--button-hover': css(button.map(v => v * 0.88)), '--on-button': css(darkText ? INK : WHITE),
            '--hero': `linear-gradient(125deg, ${css(darkenFor(brand, WHITE, 12))}, ${css(darkenFor(brand, WHITE, 6.5))})`,
            '--bg': css(mix(brand, [244, 244, 244], 0.96)),
        };
    }

    // ── The logo ─────────────────────────────────────────────────────────────

    // Several moments of an animated logo (the first is often blank); [] for a still picture
    async function animationFrames(blob) {
        if (!global.ImageDecoder || !(await ImageDecoder.isTypeSupported(blob.type))) return [];
        const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type });
        try {
            await decoder.tracks.ready;
            await decoder.completed; // the frame count is only final now
            const count = decoder.tracks.selectedTrack.frameCount;
            if (count < 2) return [];
            const frames = [];
            for (const at of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
                frames.push((await decoder.decode({ frameIndex: Math.round(at * (count - 1)) })).image);
            }
            return frames;
        } catch {
            return [];
        } finally {
            decoder.close();
        }
    }

    // The part of a picture that shows something: empty and white margins only make a logo smaller
    function contentBox(data, width, height) {
        for (const visible of [
            (i) => data[i + 3] >= 128 && Math.min(data[i], data[i + 1], data[i + 2]) < 235,
            (i) => data[i + 3] >= 128, // a white logo
        ]) {
            let left = width, right = -1, top = height, bottom = -1, drawn = 0;
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    if (!visible((y * width + x) * 4)) continue;
                    drawn++;
                    left = Math.min(left, x); right = Math.max(right, x);
                    top = Math.min(top, y); bottom = Math.max(bottom, y);
                }
            }
            const opaqueWhite = drawn === width * height && visible(0) && Math.min(data[0], data[1], data[2]) >= 235;
            if (drawn > width * height * 0.02 && !opaqueWhite) return { x: left, y: top, w: right - left + 1, h: bottom - top + 1, drawn };
        }
        return null;
    }

    // Shopify's image server shrinks pictures to the size in the address; ask for a large one
    function largeVersion(address) {
        const url = new URL(address);
        if (!/\/cdn\/shop\/|^\/s\/files\//.test(url.pathname)) return address;
        for (const name of ['crop', 'height', 'width']) url.searchParams.delete(name);
        url.searchParams.set('width', String(MAX_SIZE * 2));
        return url.href;
    }

    async function readLogo(url) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        let blobUrl;
        try {
            const resp = await fetch(url, { signal: ctrl.signal, credentials: 'omit' });
            if (!resp.ok) return null;
            const blob = await resp.blob();
            if (!/^image\//.test(blob.type) || blob.size < 50 || blob.size > MAX_BYTES) return null;
            blobUrl = URL.createObjectURL(blob);
            if (/w-logo-blue/.test(resp.url)) return null; // WordPress's own icon, not the store's
            let frames = await animationFrames(blob);
            if (!frames.length) {
                const img = new Image();
                img.src = blobUrl;
                await img.decode();
                frames = [img];
            }
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            const datas = [];
            let best = null;
            for (const frame of frames) {
                const vector = /svg/.test(blob.type);
                const w = frame.naturalWidth || frame.displayWidth || MAX_SIZE, h = frame.naturalHeight || frame.displayHeight || MAX_SIZE;
                const scale = Math.min(vector ? Infinity : 1, MAX_SIZE / Math.max(w, h));
                canvas.width = Math.max(1, Math.round(w * scale));
                canvas.height = Math.max(1, Math.round(h * scale));
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
                if (frame.close) frame.close();
                const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
                datas.push(data);
                const box = contentBox(data, canvas.width, canvas.height);
                if (!box) continue; // an empty moment or placeholder
                const aspect = Math.max(box.w / box.h, box.h / box.w);
                const score = box.drawn * (aspect <= MAX_ASPECT ? 3 : 1);
                if (best && best.score >= score) continue;
                const cropped = Object.assign(document.createElement('canvas'), { width: box.w, height: box.h });
                cropped.getContext('2d').drawImage(canvas, -box.x, -box.y);
                best = { score, aspect, size: Math.max(box.w, box.h), logo: cropped.toDataURL('image/png') };
            }
            if (!best) return null;
            const pixels = new Uint8ClampedArray(datas.reduce((n, d) => n + d.length, 0));
            datas.reduce((at, d) => { pixels.set(d, at); return at + d.length; }, 0);
            return { ...best, ...mainColor(pixels) };
        } catch {
            return null; // not an image, or no answer: try the next one
        } finally {
            clearTimeout(timer);
            if (blobUrl) URL.revokeObjectURL(blobUrl);
        }
    }

    function apply(look) {
        for (const [name, value] of Object.entries(palette(look.color))) document.documentElement.style.setProperty(name, value);
        const img = new Image();
        img.src = look.logo;
        img.alt = '';
        const avatar = document.getElementById('storeAvatar');
        avatar.classList.add('has-logo');
        avatar.classList.toggle('dark', look.pale);
        avatar.replaceChildren(img);
    }

    // The look is remembered until the browser closes, so the popup opens in its colours
    const key = (origin) => `look2:${origin}`;

    async function restore(origin) {
        const saved = (await chrome.storage.session.get(key(origin)))[key(origin)];
        if (saved) apply(saved);
        return Boolean(saved);
    }

    // icons: square, best for showing. logos: from the page header, best for the colour; an icon
    // is often old or simplified. themeColor: what the site tells browsers to use.
    async function find(origin, { icons, logos, themeColor }) {
        const read = async (urls) => (await Promise.all(
            [...new Set(urls.map(u => Sanitize.safeHttpUrl(u)).filter(Boolean).map(largeVersion))].map(readLogo))).filter(Boolean);
        const [squares, headers] = await Promise.all([read(icons), read(logos)]);
        const fits = (l) => l.aspect <= MAX_ASPECT;
        // The site's own icon when it is sharp, otherwise the sharpest picture there is
        const look = squares.find(l => fits(l) && l.size >= SHARP_SIZE)
            || [...squares, ...headers].filter(fits).sort((a, b) => b.size - a.size)[0]
            || squares[0] || headers[0];
        if (!look) return; // the store's initial and the extension's own green stay
        const color = [...headers, look, ...squares].map(l => l.color).find(Boolean) || colorOf(themeColor) || BLACK_AND_WHITE;
        const chosen = { logo: look.logo, pale: look.pale, color };
        apply(chosen);
        await chrome.storage.session.set({ [key(origin)]: chosen });
    }

    // Any CSS colour → its RGB, or null for none, black, white and grey
    function colorOf(value) {
        if (!value || !CSS.supports('color', value)) return null;
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.fillStyle = value;
        ctx.fillRect(0, 0, 1, 1);
        return mainColor(ctx.getImageData(0, 0, 1, 1).data).color;
    }

    global.Look = Object.freeze({ restore, find, mainColor, palette, contrast });
})(globalThis);
