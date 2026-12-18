import type { Project } from '@/lib/api/projects';

export const projectEntryHref = (project: Pick<Project, 'id' | 'mainBomId'>): string =>
  project.mainBomId
    ? `/projects/${project.id}/bom/${project.mainBomId}`
    : `/projects/${project.id}`;
