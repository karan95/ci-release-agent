// ADR-0007 composed preview + SPEC-005 environment manifest (dev on main). Build once; previews reuse dev artifacts.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import type { Config } from './config.ts';
import type { ProjectInfo } from './graph/types.ts';
import type { S3Client } from './adapters/s3.ts';

export interface ManifestEntry { version: string; route: string; entryUrl: string; integrity: string | null }
export interface EnvManifest {
  schemaVersion: 1;
  environment: string;
  revision: number;
  updatedAt: string;
  updatedBy: string;
  components: Record<string, ManifestEntry>;
  previous: Record<string, string>;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.map': 'application/json',
};
const contentType = (f: string): string => TYPES[extname(f)] ?? 'application/octet-stream';
const sri = (b: Buffer): string => `sha384-${createHash('sha384').update(b).digest('base64')}`;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((e) => {
    const p = join(dir, e);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

async function uploadDir(s3: S3Client, bucket: string, prefix: string, dir: string): Promise<number> {
  const list = files(dir);
  await Promise.all(list.map((f) => s3.put(bucket, `${prefix}/${relative(dir, f)}`, readFileSync(f), contentType(f))));
  return list.length;
}

interface AppInfo { project: ProjectInfo; folder: string; dist: string; meta: { route: string } | null }
function appInfo(p: ProjectInfo, cfg: Config): AppInfo {
  const dist = join(p.root, cfg.apps.outputDir);
  const metaPath = join(p.root, cfg.apps.metadataFile);
  return { project: p, folder: basename(p.root), dist, meta: existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, 'utf8')) as { route: string }) : null };
}

async function readManifest(s3: S3Client, cfg: Config, env: string): Promise<EnvManifest | null> {
  const b = await s3.get(cfg.deploy.envBucket, `${env}/manifest.json`);
  return b ? (JSON.parse(b.toString()) as EnvManifest) : null;
}

export async function deployPreview(o: { s3: S3Client; cfg: Config; apps: ProjectInfo[]; previewId: string }): Promise<string> {
  const { s3, cfg } = o;
  const infos = o.apps.map((p) => appInfo(p, cfg));
  const shell = infos.find((a) => !a.meta);
  if (!shell) throw new Error('preview needs the shell app in --apps');
  const dev = await readManifest(s3, cfg, 'dev');
  const components: Record<string, ManifestEntry> = { ...(dev?.components ?? {}) };
  for (const a of infos) {
    if (!existsSync(a.dist)) throw new Error(`${a.project.name}: ${a.dist} missing (build first)`);
    const n = await uploadDir(s3, cfg.deploy.previewBucket, `${o.previewId}/${a.folder}`, a.dist);
    console.log(`  uploaded ${a.project.name}: ${n} files`);
    if (a.meta) {
      const entry = readFileSync(join(a.dist, cfg.apps.entry));
      components[a.folder] = { version: `preview-${o.previewId}`, route: a.meta.route, entryUrl: `../${a.folder}/${cfg.apps.entry}`, integrity: sri(entry) };
    }
  }
  const missing = readdirSync('apps').filter((f) => existsSync(join('apps', f, cfg.apps.metadataFile)) && !components[f]);
  if (missing.length) throw new Error(`no dev version for ${missing.join(', ')}: run the main pipeline once (it publishes dev), or build them here`);
  const manifest: EnvManifest = {
    schemaVersion: 1, environment: `preview-${o.previewId}`, revision: 1, updatedAt: new Date().toISOString(),
    updatedBy: `pipeline:${process.env.CI_PIPELINE_ID ?? 'local'}`, components, previous: {},
  };
  await s3.put(cfg.deploy.previewBucket, `${o.previewId}/${shell.folder}/manifest.json`, Buffer.from(JSON.stringify(manifest, null, 2)), 'application/json');
  const fromDev = Object.values(components).filter((c) => !c.version.startsWith('preview-')).length;
  const url = `${cfg.deploy.publicBaseUrl}/preview/${o.previewId}/${shell.folder}/index.html`;
  console.log(`preview: ${infos.length} built here, ${fromDev} reused from dev → ${url}`);
  return url;
}

export async function deployEnv(o: { s3: S3Client; cfg: Config; apps: ProjectInfo[]; env: string; version: string; key: string }): Promise<EnvManifest> {
  const { s3, cfg } = o;
  const current = await readManifest(s3, cfg, o.env);
  const next: EnvManifest = {
    schemaVersion: 1, environment: o.env, revision: (current?.revision ?? 0) + 1, updatedAt: new Date().toISOString(),
    updatedBy: `pipeline:${process.env.CI_PIPELINE_ID ?? 'local'}`, components: { ...(current?.components ?? {}) }, previous: { ...(current?.previous ?? {}) },
  };
  let shellFolder: string | null = null;
  for (const a of o.apps.map((p) => appInfo(p, cfg))) {
    if (!existsSync(a.dist)) throw new Error(`${a.project.name}: ${a.dist} missing (build first)`);
    if (!a.meta) {
      shellFolder = a.folder; // the shell is served from a stable path and reads ./manifest.json
      await uploadDir(s3, cfg.deploy.envBucket, `${o.env}/${a.folder}`, a.dist);
      continue;
    }
    const prefix = `${o.env}/${a.folder}/${o.key}`; // immutable path per version
    await uploadDir(s3, cfg.deploy.envBucket, prefix, a.dist);
    const old = next.components[a.folder];
    if (old) next.previous[a.folder] = old.version;
    next.components[a.folder] = {
      version: o.version, route: a.meta.route, entryUrl: `/envs/${prefix}/${cfg.apps.entry}`, integrity: sri(readFileSync(join(a.dist, cfg.apps.entry))),
    };
    console.log(`  ${o.env}: ${a.folder} ${old?.version ?? '(new)'} → ${o.version}`);
  }
  const body = Buffer.from(JSON.stringify(next, null, 2));
  await s3.put(cfg.deploy.envBucket, `${o.env}/manifest.json`, body, 'application/json');
  const shell = shellFolder ?? 'shell';
  await s3.put(cfg.deploy.envBucket, `${o.env}/${shell}/manifest.json`, body, 'application/json');
  console.log(`${o.env}: manifest revision ${next.revision} (${Object.keys(next.components).length} components) → ${cfg.deploy.publicBaseUrl}/envs/${o.env}/${shell}/index.html`);
  return next;
}
