// A desktop package can be a local Beta, a stable release or a historical
// four-part build. Only the stable channel may supply a download target.
const desktopVersion = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*)|-beta\.([1-9]\d*))?$/

function parse(value: string) {
  const parts = typeof value === "string" && desktopVersion.exec(value)
  if (!parts || !parts.slice(1).every(n => n === undefined || Number.isSafeInteger(Number(n)))) {
    throw new Error("Invalid desktop version. Expected 1.2.3 or 1.2.3-beta.1.")
  }
  const [, major, minor, patch, revision, beta] = parts
  // Beta precedes revision zero (the final release), then any old hotfix.
  return [Number(major), Number(minor), Number(patch), beta ? -1 : Number(revision ?? 0), Number(beta ?? 0)]
}

export function desktopTag(value: string) {
  parse(value)
  return `v${value.replace(/^v/, "")}`
}

export function releaseTag(value: string) {
  const tag = desktopTag(value)
  if (tag.includes("-")) throw new Error("Choose a stable release tag such as v0.2.15.")
  return tag
}

export function newerRelease(target: string, current: string) {
  const a = parse(target)
  const b = parse(current)
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return false
}
