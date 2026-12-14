// SPEC-003 GraphProvider. The planner only sees this interface (ADR-0002).
export interface ProjectInfo {
  name: string;
  root: string;
  tags: string[];
  targets: string[];
  deps: string[]; // direct project dependencies (incl. implicit)
}

export interface GraphProvider {
  projects(): ProjectInfo[];
  /** Projects affected between base and head (null if the provider can't tell → full plan). */
  affected(base: string, head: string): string[] | null;
  /** Local dry runs: affected projects for an explicit file list. */
  affectedFiles?(files: string[]): string[] | null;
  /** Shell command running `target` for `projects` (used by emitters). */
  runCommand(target: string, projects: string[], opts: { parallel: number; noDeps?: boolean; skipCache?: boolean; extraArgs?: string }): string;
}

/** Number of projects that depend on each project, transitively (risk scoring, ADR-0008). */
export function transitiveDependents(projects: ProjectInfo[]): Map<string, number> {
  const rev = new Map<string, string[]>();
  for (const p of projects) for (const d of p.deps) rev.set(d, [...(rev.get(d) ?? []), p.name]);
  const out = new Map<string, number>();
  for (const p of projects) {
    const seen = new Set<string>();
    const stack = [...(rev.get(p.name) ?? [])];
    while (stack.length) {
      const n = stack.pop()!;
      if (seen.has(n)) continue;
      seen.add(n);
      stack.push(...(rev.get(n) ?? []));
    }
    out.set(p.name, seen.size);
  }
  return out;
}

/** `tag:type:app` selector → matching projects. */
export function select(projects: ProjectInfo[], selector: string): ProjectInfo[] {
  if (selector.startsWith('tag:')) {
    const tag = selector.slice(4);
    return projects.filter((p) => p.tags.includes(tag));
  }
  const names = new Set(selector.split(',').map((s) => s.trim()));
  return projects.filter((p) => names.has(p.name));
}
