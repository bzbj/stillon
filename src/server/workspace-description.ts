import type { EventStore } from "./event-store"
import { sidebarProjects } from "./read-models"
import type { ProjectRecord } from "./events"

export function catalogEntry(project: ProjectRecord) {
  return {
    id: project.id,
    title: project.sidebarTitle || project.title,
    ...(project.description ? { description: project.description } : {}),
  }
}

export function workspaceCatalog(store: EventStore) {
  return sidebarProjects(store.state, store.getSidebarProjectOrder()).map(catalogEntry)
}
