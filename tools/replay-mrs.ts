// SPEC-010 R-8: replay the typical-MR mix (requirements §5) against acme-ui.
// Creates one branch per MR from main, one small real change each, and pushes with GitLab push options
// so GitLab opens the MR (no API token needed).
// Run inside the acme-ui repo: node ../../tools/replay-mrs.ts [--count 20] [--tag baseline] [--push] [--remote origin]
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (n: string, d: string): string => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const COUNT = Number(opt('count', '20'));
const TAG = opt('tag', 'run');
const REMOTE = opt('remote', 'origin');
const PUSH = args.includes('--push');
const FROM = opt('from', ''); // branch the MRs from this commit (e.g. the last baseline commit)
const ONLY = opt('only', ''); // comma list of 1-based indexes to create (e.g. waves)
const git = (...a: string[]): string => execFileSync('git', a, { encoding: 'utf8' }).trim();

type Kind = 'leaf' | 'shared' | 'hub' | 'docs';
interface Change { kind: Kind; target: string }

// Mix: 60% leaf, 25% shared, 10% hub/global, 5% docs (per 20 MRs: 12 / 5 / 2 / 1).
const leaf = ['apps/checkout', 'apps/orders', 'apps/support', 'apps/admin', 'apps/cart', 'apps/catalog', 'apps/search',
  'libs/feature-product-card', 'libs/feature-support-chat', 'libs/feature-admin-tables', 'libs/feature-order-history', 'libs/feature-search-bar'];
const shared = ['libs/client-catalog', 'libs/utils-http', 'libs/client-orders', 'libs/utils-format', 'libs/feature-flags'];
const hub = ['libs/design-tokens', 'tsconfig.base.json'];
const docs = ['README.md'];
const plan: Change[] = [];
const per20: [Kind, string[], number][] = [['leaf', leaf, 12], ['shared', shared, 5], ['hub', hub, 2], ['docs', docs, 1]];
for (let round = 0; plan.length < COUNT; round++) {
  for (const [kind, pool, n] of per20) for (let i = 0; i < n && plan.length < COUNT; i++) plan.push({ kind, target: pool[(i + round * n) % pool.length] });
}
// Interleave so a partial run still has the right mix.
plan.sort((a, b) => ((plan.indexOf(a) * 7) % COUNT) - ((plan.indexOf(b) * 7) % COUNT));

function apply(c: Change, n: number): void {
  if (c.target === 'tsconfig.base.json') {
    const j = JSON.parse(readFileSync(c.target, 'utf8'));
    j.compilerOptions.forceConsistentCasingInFileNames = !(j.compilerOptions.forceConsistentCasingInFileNames ?? false);
    writeFileSync(c.target, JSON.stringify(j, null, 2) + '\n');
  } else if (c.target.endsWith('.md')) {
    appendFileSync(c.target, `\nReplay note ${TAG}-${n}.\n`);
  } else {
    appendFileSync(`${c.target}/src/index.ts`, `\nexport const REPLAY_${n} = ${n};\n`);
  }
}

const base = git('rev-parse', '--abbrev-ref', 'HEAD'); // MR target branch
const start = FROM || base;
const only = new Set(ONLY.split(',').filter(Boolean).map(Number));
if (git('status', '--porcelain')) throw new Error('working tree not clean');
const branches: string[] = [];
plan.forEach((c, i) => {
  const n = i + 1;
  const name = `replay/${TAG}-${String(n).padStart(2, '0')}-${c.kind}-${c.target.split('/').pop()?.replace('.json', '').replace('.md', '')}`;
  if (only.size && !only.has(n)) return;
  git('checkout', '-q', '-B', name, start);
  apply(c, n);
  git('add', '-A');
  git('commit', '-q', '-m', `replay(${c.kind}): touch ${c.target} [${TAG} #${n}]`);
  branches.push(name);
  if (PUSH) {
    execFileSync('git', ['push', '-q', '-f', REMOTE, `${name}:${name}`,
      '-o', 'merge_request.create', '-o', `merge_request.target=${base}`,
      '-o', `merge_request.title=replay ${TAG} #${n}: ${c.kind} ${c.target}`, '-o', 'merge_request.label=replay'], { stdio: 'inherit' });
  }
  console.log(`${String(n).padStart(2)} ${c.kind.padEnd(6)} ${c.target.padEnd(28)} ${name}${PUSH ? ' (pushed, MR opened)' : ''}`);
});
git('checkout', '-q', base);
const mix = plan.reduce<Record<string, number>>((m, c) => ({ ...m, [c.kind]: (m[c.kind] ?? 0) + 1 }), {});
console.log(`\n${branches.length} MRs: ${JSON.stringify(mix)}${PUSH ? '' : '  (dry run: add --push to open MRs)'}`);
