import type { StillOnStatus } from "./types"

/** The sidebar spinner and the manual upgrade guard must agree. */
export function showsChatSpinner(status: StillOnStatus) {
  return status === "starting" || status === "running" || status === "stopping"
}
