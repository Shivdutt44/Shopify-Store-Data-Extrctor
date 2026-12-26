// Uploads a package to the Chrome Web Store and submits it for review.
//   node tools/publish.js path/to/package.zip
// Environment: CWS_SERVICE_ACCOUNT (the service account's JSON key), CWS_PUBLISHER_ID, CWS_EXTENSION_ID
// API: https://developer.chrome.com/docs/webstore/using-api
const crypto = require('crypto');
const fs = require('fs');

const { CWS_SERVICE_ACCOUNT, CWS_PUBLISHER_ID, CWS_EXTENSION_ID } = process.env;
const API = 'https://chromewebstore.googleapis.com';

async function request(what, url, options) {
    const resp = await fetch(url, { ...options, signal: AbortSignal.timeout(120000) });
    const text = await resp.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* shown below */ }
    if (!resp.ok) {
        throw new Error(`${what} failed (HTTP ${resp.status}): ${data.error?.message || data.error_description || text.slice(0, 500)}`);
    }
    return data;
}

// The service account signs a short statement with its key and gets a one-hour token for it
async function accessToken() {
    const account = JSON.parse(CWS_SERVICE_ACCOUNT);
    const audience = 'https://oauth2.googleapis.com/token';
    const now = Math.floor(Date.now() / 1000);
    const encode = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const claim = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
        iss: account.client_email, scope: 'https://www.googleapis.com/auth/chromewebstore', aud: audience, iat: now, exp: now + 3600,
    })}`;
    const signature = crypto.sign('RSA-SHA256', Buffer.from(claim), account.private_key).toString('base64url');
    const { access_token } = await request('Signing in', audience, {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${signature}` }),
    });
    return access_token;
}

async function main() {
    const file = process.argv[2];
    if (!file || !fs.existsSync(file)) throw new Error('Give the path of the package (.zip).');
    for (const [name, value] of Object.entries({ CWS_SERVICE_ACCOUNT, CWS_PUBLISHER_ID, CWS_EXTENSION_ID })) {
        if (!value) throw new Error(`${name} is not set. See RELEASING.md.`);
    }
    const item = `publishers/${CWS_PUBLISHER_ID}/items/${CWS_EXTENSION_ID}`;
    const headers = { Authorization: `Bearer ${await accessToken()}` };

    let { uploadState: state } = await request('Upload', `${API}/upload/v2/${item}:upload`, {
        method: 'POST', headers, body: fs.readFileSync(file),
    });
    for (let i = 0; /IN_PROGRESS/.test(state) && i < 30; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        state = (await request('Checking the upload', `${API}/v2/${item}:fetchStatus`, { headers })).lastAsyncUploadState;
    }
    if (!/SUCCEEDED/.test(state)) throw new Error(`The store did not accept the package (${state}). The Developer Dashboard shows why.`);
    console.log('Uploaded.');

    const result = await request('Submitting', `${API}/v2/${item}:publish`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}',
    });
    console.log(`Submitted for review (${result.state}).`);
    if (result.warningInfo) console.log('Warnings:', JSON.stringify(result.warningInfo, null, 2));
}

main().catch((e) => {
    console.error(e.message);
    process.exit(1);
});
