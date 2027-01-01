import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Rpc } from '../codex/desktop/session';

const project = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  roots: z.array(z.object({ path: z.string().min(1) })),
});
export type Project = z.infer<typeof project>;
const page = z.object({ data: z.array(project), nextCursor: z.string().nullish() });

// The desktop's ordered catalog includes projects with no threads. Folders alone
// are not identities: two projects can legitimately share a working directory.
export async function listProjects(rpc: Rpc, cursor?: string) {
  return page.parse(await rpc.request('project/list', { cursor, limit: 8, sortKey: 'position' }));
}

export async function checkProject(rpc: Rpc, selected: Project, cwd: string) {
  const { project: current } = z
    .object({ project })
    .parse(await rpc.request('project/read', { projectId: selected.id }));
  if (
    current.id !== selected.id ||
    current.name !== selected.name ||
    !selected.roots.some((r) => r.path === cwd) ||
    !current.roots.some((r) => r.path === cwd) ||
    !path.isAbsolute(cwd) ||
    !(await fs.stat(cwd).catch(() => undefined))?.isDirectory()
  )
    throw Error('Project changed');
}
