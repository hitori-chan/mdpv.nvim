// Vendor the Inter subsets the page needs: their woff2 files, one stylesheet
// of the matching @font-face rules, and the license.
//
//   node scripts/inter.mjs <@fontsource-variable/inter package dir> <outdir>

import fs from 'node:fs';
import path from 'node:path';

const [pkg, outDir] = process.argv.slice(2);
if (!pkg || !outDir) {
  console.error('usage: node scripts/inter.mjs <package dir> <outdir>');
  process.exit(2);
}

const SUBSETS = {
  'index.css': ['latin', 'latin-ext', 'vietnamese', 'cyrillic', 'greek'],
  'wght-italic.css': ['latin', 'latin-ext', 'vietnamese'],
};

fs.mkdirSync(outDir, { recursive: true });
const rules = [];
for (const [sheet, subsets] of Object.entries(SUBSETS)) {
  const css = fs.readFileSync(path.join(pkg, sheet), 'utf8');
  for (const subset of subsets) {
    const rule = css.match(/@font-face\s*{[^}]*}/g).find((r) => r.includes(`/inter-${subset}-wght-`));
    if (!rule) throw new Error(`no ${subset} in ${sheet}`);
    const file = /inter-[\w-]+\.woff2/.exec(rule)[0];
    fs.copyFileSync(path.join(pkg, 'files', file), path.join(outDir, file));
    rules.push(rule.replace(/url\([^)]*\)/, `url(${file})`));
  }
}
fs.writeFileSync(path.join(outDir, 'inter.css'), `${rules.join('\n')}\n`);
fs.copyFileSync(path.join(pkg, 'LICENSE'), path.join(outDir, 'LICENSE'));
