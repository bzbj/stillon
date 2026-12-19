export function formatQuotaNumber(value: number) {
  return Math.abs(value - Math.round(value)) < 0.05 ? String(Math.round(value)) : value.toFixed(1)
}

export function formatUsagePercent(value: number) {
  return `${formatQuotaNumber(value)}%`
}

export function getRemainingUsagePercent(usedPercent: number | null) {
  if (usedPercent === null || !Number.isFinite(usedPercent)) return null
  return 100 - Math.max(0, Math.min(100, usedPercent))
}
