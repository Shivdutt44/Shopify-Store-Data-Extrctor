// Runs every *.test.js in its own browser, all at the same time, against dist/extension (run build.py first).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const TIME_LIMIT_MS = 4 * 60 * 1000;

if (!fs.existsSync(path.join(__dirname, '..', 'dist', 'extension', 'manifest.json'))) {
    console.error('dist/extension is missing. Run "python build.py" first.');
    process.exit(1);
}

function run(file) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [path.join(__dirname, file)], { cwd: __dirname, timeout: TIME_LIMIT_MS });
        let output = '';
        child.stdout.on('data', (d) => { output += d; });
        child.stderr.on('data', (d) => { output += d; });
        child.on('close', (code, signal) => resolve({ file, ok: code === 0, signal, output }));
    });
}

(async () => {
    const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js'));
    const results = await Promise.all(files.map(run));
    for (const { file, ok, signal, output } of results) {
        const passed = (output.match(/^PASS /gm) || []).length;
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${file}: ${passed} passed${signal ? ` (stopped: ${signal})` : ''}`);
        if (!ok) console.log(output);
    }
    process.exit(results.every((r) => r.ok) ? 0 : 1);
})();
