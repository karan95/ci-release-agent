// Docs link checker and GitHub Pages bundle builder.
//   node tools/pages.ts check            every relative link in the docs and root markdown resolves (file, and #anchor in html)
//   node tools/pages.ts build <outDir>   copy docs/**/*.html to <outDir>; links that Pages cannot serve (md, specs, source)
//                                        are rewritten to github.com/<repo>/blob/main/... URLs; adds a root index + .nojekyll
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const REPO = process.env.GITHUB_REPOSITORY ?? 'karan95/ci-release-agent';
const BRANCH = process.env.PAGES_BRANCH ?? 'main';
const GH = `https://github.com/${REPO}`;
const SKIP_DIRS = new Set(['node_modules', '.git', 'examples', '.cra', '.runner', '.cra-keys', '.github', 'presentation']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const rel = (p: string): string => relative(ROOT, p).split(sep).join('/');
const isExternal = (l: string): boolean => /^(https?:|mailto:|data:|javascript:|tel:)/.test(l) || l.startsWith('//');

function linksOf(file: string, text: string): string[] {
  if (file.endsWith('.html')) return [...text.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
  return [...text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1]);
}
const anchorsOf = (html: string): Set<string> => new Set([...html.matchAll(/\b(?:id|name)="([^"]+)"/g)].map((m) => m[1]));

function check(): number {
  const all = walk(ROOT);
  const sources = all.filter((f) => /\.(html|md)$/.test(f) && (rel(f).startsWith('docs/') || rel(f).startsWith('specs/') || !rel(f).includes('/')));
  const anchorCache = new Map<string, Set<string>>();
  let bad = 0;
  let checked = 0;
  for (const f of sources) {
    const text = readFileSync(f, 'utf8');
    for (const l of linksOf(f, text)) {
      if (isExternal(l) || l === '') continue;
      const [path, hash] = l.split('#');
      const target = path === '' ? f : resolve(dirname(f), decodeURIComponent(path));
      checked++;
      if (!existsSync(target)) {
        console.error(`BROKEN  ${rel(f)} -> ${l}`);
        bad++;
        continue;
      }
      if (hash && target.endsWith('.html')) {
        if (!anchorCache.has(target)) anchorCache.set(target, anchorsOf(readFileSync(target, 'utf8')));
        if (!anchorCache.get(target)!.has(hash)) {
          console.error(`NO-ANCHOR  ${rel(f)} -> ${l}`);
          bad++;
        }
      }
    }
  }
  console.log(`link check: ${checked} relative links in ${sources.length} files, ${bad} broken`);
  return bad;
}

function rewrite(file: string, html: string): string {
  return html.replace(/\b(href|src)="([^"]+)"/g, (whole, attr: string, l: string) => {
    if (isExternal(l) || l.startsWith('#')) return whole;
    const [path, hash] = l.split('#');
    const target = resolve(dirname(file), decodeURIComponent(path));
    const inDocs = target.startsWith(join(ROOT, 'docs') + sep);
    if (inDocs && target.endsWith('.html')) return whole; // served by Pages, stays relative
    const r = rel(target);
    const kind = existsSync(target) && statSync(target).isDirectory() ? 'tree' : 'blob';
    return `${attr}="${GH}/${kind}/${BRANCH}/${r.replace(/\/$/, '')}${hash ? `#${hash}` : ''}"`;
  });
}

function build(out: string): void {
  const docs = join(ROOT, 'docs');
  let n = 0;
  for (const f of walk(docs).filter((p) => p.endsWith('.html'))) {
    const dest = join(out, relative(docs, f));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, rewrite(f, readFileSync(f, 'utf8')));
    n++;
  }
  writeFileSync(
    join(out, 'index.html'),
    `<!doctype html><meta charset="utf-8"><title>ci-release-agent</title><meta http-equiv="refresh" content="0; url=how-cra-works.html"><link rel="canonical" href="how-cra-works.html"><p><a href="how-cra-works.html">Open the interactive walkthrough</a> · <a href="${GH}">source on GitHub</a></p>\n`,
  );
  writeFileSync(join(out, '.nojekyll'), '');
  console.log(`pages: ${n} html files -> ${out}`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'check') process.exit(check() ? 1 : 0);
else if (cmd === 'build' && arg) {
  const bad = check();
  if (bad) process.exit(1);
  build(resolve(arg));
} else {
  console.error('usage: node tools/pages.ts check | build <outDir>');
  process.exit(2);
}
