export const LOCAL_LINK_CHANGED = "stillon-local-link-changed"

export function linkEmail(origin: string | null) {
  return fetch("/api/connect-local/enroll", {
    method: "POST",
    headers: origin ? { "X-StillOn-Service": origin } : {},
  })
}
