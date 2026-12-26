// Quick checks that need no browser: every script parses, and the version is one Chrome accepts.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const problems = [];
for (const dir of ['.', 'tests', 'tools']) {
    for (const file of fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.js'))) {
        try {
            execFileSync(process.execPath, ['--check', path.join(root, dir, file)], { stdio: 'pipe' });
        } catch (e) {
            problems.push(String(e.stderr));
        }
    }
}
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
if (!/^\d+(\.\d+){1,3}$/.test(version)) problems.push(`manifest.json: "${version}" is not a valid version, use e.g. 1.2 or 1.2.3`);

if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
}
console.log(`Checks passed (version ${version})`);
