// SPEC-003 GraphProvider: Nx implementation (ADR-0002). Uses the nx CLI only (no Nx internals).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphProvider, ProjectInfo } from './types.ts';

interface NxGraphFile {
  graph: {
    nodes: Record<string, { name: string; data: { root: string; tags?: string[]; targets?: Record<string, unknown> } }>;
    dependencies: Record<string, { source: string; target: string }[]>;
  };
}

const nxEnv = { ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true', DO_NOT_TRACK: '1' };
const nx = (args: string[]): string => execFileSync('pnpm', ['exec', 'nx', ...args], { encoding: 'utf8', env: nxEnv, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

export function nxGraph(): GraphProvider {
  let cache: ProjectInfo[] | null = null;
  return {
    projects() {
      if (cache) return cache;
      const file = join(mkdtempSync(join(tmpdir(), 'cra-')), 'graph.json');
      nx(['graph', `--file=${file}`]);
      const g = (JSON.parse(readFileSync(file, 'utf8')) as NxGraphFile).graph;
      cache = Object.values(g.nodes)
        .map((n) => ({
          name: n.name,
          root: n.data.root,
          tags: n.data.tags ?? [],
          targets: Object.keys(n.data.targets ?? {}),
          deps: (g.dependencies[n.name] ?? []).map((d) => d.target).filter((t) => t in g.nodes),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return cache;
    },
    affected(base, head) {
      try {
        return (JSON.parse(nx(['show', 'projects', '--affected', `--base=${base}`, `--head=${head}`, '--json'])) as string[]).sort();
      } catch {
        return null;
      }
    },
    affectedFiles(files) {
      try {
        return (JSON.parse(nx(['show', 'projects', '--affected', `--files=${files.join(',')}`, '--json'])) as string[]).sort();
      } catch {
        return null;
      }
    },
    runCommand(target, projects, { parallel, noDeps, skipCache, extraArgs }) {
      const p = projects.length ? ` -p ${projects.join(',')}` : '';
      const flags = `${noDeps ? ' --exclude-task-dependencies' : ''}${skipCache ? ' --skip-nx-cache' : ''}`;
      return `pnpm exec nx run-many -t ${target}${p} --parallel=${parallel}${flags} --output-style=stream${extraArgs ? ` -- ${extraArgs}` : ''}`;
    },
  };
}
