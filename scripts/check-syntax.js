const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const roots = ['src', 'tests', 'scripts'].map((dir) => path.resolve(process.cwd(), dir));

/**
 * Recursively collects .js files from target directories.
 * @param {string} dirPath
 * @returns {string[]}
 */
function collectFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push(full);
    }
  }
  return results;
}

const files = roots.flatMap(collectFiles);
for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

console.log(`Syntax check passed for ${files.length} JavaScript file(s).`);
