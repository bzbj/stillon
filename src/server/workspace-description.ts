import type { ProjectRecord } from "./events"

export function catalogEntry(project: ProjectRecord) {
  return {
    id: project.id,
    title: project.sidebarTitle || project.title,
    ...(project.description ? { description: project.description } : {}),
  }
}
