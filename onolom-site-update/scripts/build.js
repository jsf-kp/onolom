#!/usr/bin/env node
'use strict';
// Copies the Claude artifact into public/, ready for the server.
//   node scripts/build.js <folder with the artifact's index.html, content.json and img/>
// It adds the data shim, loads three.js from this site if the page uses it,
// and copies only the images content.json actually uses.
const fs = require('node:fs');
const path = require('node:path');

const src = path.resolve(process.argv[2] || 'artifact');
const pub = path.resolve(__dirname, '..', 'public');
if (!fs.existsSync(path.join(src, 'index.html'))) { console.error(`No index.html in ${src}`); process.exit(1); }

let html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');
// three.js, when the page uses it, comes from this site instead of the CDN
const cdn = /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/three@[^"]+\/build\/three\.min\.js"><\/script>/;
const usesThree = cdn.test(html);
if (usesThree) html = html.replace(cdn, '<script src="/vendor/three.min.js"></script>');
// the data shim loads before the page's own script
html = html.replace('</head>', '<script src="/claude-shim.js"></script>\n</head>');
fs.writeFileSync(path.join(pub, 'index.html'), html);

const content = fs.readFileSync(path.join(src, 'content.json'), 'utf8');
JSON.parse(content); // fail early on a broken file
fs.writeFileSync(path.join(pub, 'content.json'), content);

const used = new Set((content + html).match(/img\/[A-Za-z0-9_\-./]+\.(?:jpe?g|png|webp|svg)/g) || []);
fs.rmSync(path.join(pub, 'img'), { recursive: true, force: true });
let n = 0;
for (const rel of used) {
  const from = path.join(src, rel);
  if (!fs.existsSync(from)) { console.warn(`missing: ${rel}`); continue; }
  fs.mkdirSync(path.dirname(path.join(pub, rel)), { recursive: true });
  fs.copyFileSync(from, path.join(pub, rel)); n++;
}
if (!usesThree) fs.rmSync(path.join(pub, 'vendor'), { recursive: true, force: true });
console.log(`Built public/: index.html, content.json, ${n} images${usesThree ? ', three.js' : ''}`);
