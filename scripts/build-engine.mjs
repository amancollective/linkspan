// Makes site/shared/engine.js: the files in src/ joined for the browser, so the
// demo on GitHub Pages runs Linkspan's real code against a pretend QuickBooks,
// all inside the browser tab. Don't edit the copy; run "npm run build".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULES = ['xml', 'qbxml', 'store', 'validate', 'sync', 'qbwc', 'sim', 'api'];

export function browserEngine() {
  const parts = MODULES.map((name) => {
    let src = fs.readFileSync(path.join(root, 'src', `${name}.js`), 'utf8');
    const names = [...src.matchAll(/^export (?:const|async function|function|class) (\w+)/gm)].map((m) => m[1]);
    src = src
      .replace(/^import \{([^}]+)\} from '\.\/(\w+)\.js';$/gm, (_, list, mod) => `const {${list}} = mods.${mod};`)
      .replace(/^export \{[^}]*\};$/gm, '')
      .replace(/^export /gm, '');
    if (/^\s*(import|export)\b/m.test(src)) throw new Error(`src/${name}.js has an import or export that this build can't join.`);
    return `mods.${name} = (function () {\n${src}\nreturn { ${names.join(', ')} };\n})();`;
  });
  return `// Made from src/ by scripts/build-engine.mjs. Don't edit this copy; run "npm run build".\n(function () {\n'use strict';\nvar mods = {};\n${parts.join('\n')}\nwindow.LinkspanEngine = mods;\n})();\n`;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.mkdirSync(path.join(root, 'site/shared'), { recursive: true });
  fs.writeFileSync(path.join(root, 'site/shared/engine.js'), browserEngine());
  console.log('site/shared/engine.js');
}
