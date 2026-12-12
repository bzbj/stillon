/** Public, data-only appearance API. Never interpret skin values as CSS or JS. */
export const APPEARANCE_API = 1
export const APPEARANCE_PALETTES = ["default", "cobalt", "clay", "iris", "moss"] as const
export type AppearancePalette = typeof APPEARANCE_PALETTES[number]
export interface AppearanceSettings {
  schemaVersion: 1
  palette: AppearancePalette
  accent: string | null
  lightBackground: string | null
  darkBackground: string | null
  font: "body" | "system" | "mono"
  fontSize: number
  cornerRadius: number
  density: "comfortable" | "compact" | "dense"
  surface: "solid" | "soft" | "glass"
  sidebarWidth: number | null
  chatWidth: "comfortable" | "wide" | "full"
  backgroundAsset: string | null
  backgroundOpacity: number
  skinName: string | null
}

export function defaultAppearance(): AppearanceSettings {
  return {
    schemaVersion: 1, palette: "default", accent: null, lightBackground: null, darkBackground: null,
    font: "body", fontSize: 14, cornerRadius: 8, density: "compact", surface: "solid",
    sidebarWidth: null, chatWidth: "comfortable", backgroundAsset: null, backgroundOpacity: 0.12, skinName: null,
  }
}

export const BACKGROUND_ASSET_PATTERN = /^[a-f0-9]{64}\.(png|jpg|webp)$/
export function isAppearanceColor(value: unknown): value is string {
  return typeof value === "string" && /^#[a-f\d]{6}$/i.test(value)
}
function bounded(value: unknown, fallback: number, min: number, max: number, step = 1) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return Math.round(Math.min(max, Math.max(min, value)) / step) * step
}

/** Shared normalization keeps server, optimistic updates and renderer identical. */
export function normalizeAppearance(value: unknown): AppearanceSettings {
  const d = defaultAppearance()
  if (!value || typeof value !== "object" || Array.isArray(value)) return d
  const v = value as Record<string, unknown>
  if (v.schemaVersion !== undefined && v.schemaVersion !== APPEARANCE_API) return d
  return {
    schemaVersion: 1,
    palette: parsePalette(v.palette) ?? d.palette,
    accent: isAppearanceColor(v.accent) ? v.accent.toLowerCase() : null,
    lightBackground: isAppearanceColor(v.lightBackground) ? v.lightBackground.toLowerCase() : null,
    darkBackground: isAppearanceColor(v.darkBackground) ? v.darkBackground.toLowerCase() : null,
    font: v.font === "system" || v.font === "mono" ? v.font : "body",
    fontSize: bounded(v.fontSize, d.fontSize, 13, 18),
    cornerRadius: bounded(v.cornerRadius, d.cornerRadius, 4, 20),
    density: v.density === "comfortable" || v.density === "dense" ? v.density : d.density,
    surface: v.surface === "soft" || v.surface === "glass" ? v.surface : "solid",
    sidebarWidth: typeof v.sidebarWidth === "number" ? bounded(v.sidebarWidth, 275, 220, 520) : null,
    chatWidth: v.chatWidth === "wide" || v.chatWidth === "full" ? v.chatWidth : "comfortable",
    backgroundAsset: typeof v.backgroundAsset === "string" && BACKGROUND_ASSET_PATTERN.test(v.backgroundAsset) ? v.backgroundAsset : null,
    backgroundOpacity: bounded(v.backgroundOpacity, d.backgroundOpacity, 0, 0.4, 0.01),
    skinName: typeof v.skinName === "string" && v.skinName.trim() ? v.skinName.trim().slice(0, 80) : null,
  }
}

export function mergeAppearance(current: AppearanceSettings | undefined, patch?: Partial<AppearanceSettings>) {
  return normalizeAppearance({ ...normalizeAppearance(current), ...patch })
}

export interface SkinPackage {
  format: "stillon-skin"
  themeApi: 1
  uiApi: 1
  name: string
  appearance: Omit<AppearanceSettings, "backgroundAsset" | "skinName">
  background?: { mimeType: "image/png" | "image/jpeg" | "image/webp"; base64: string }
}

export function parsePalette(value: unknown): AppearancePalette | undefined {
  switch (value) {
    case "celadon":
    case "ocean": return "cobalt"
    case "forest": return "moss"
    case "violet": return "iris"
    case "sand": return "clay"
    default: return APPEARANCE_PALETTES.find(id => id === value)
  }
}

const paletteColors = {
  default: { light: "#24334d", dark: "#b3c9ed" },
  cobalt: { light: "#165ce0", dark: "#79aaff" },
  clay: { light: "#a14e39", dark: "#eda28d" },
  iris: { light: "#6541d9", dark: "#b29aff" },
  moss: { light: "#068442", dark: "#06ad56" },
}
export const PALETTE_LABELS: Record<AppearancePalette, string> = {
  default: "StillOn", cobalt: "Cobalt", clay: "Clay", iris: "Iris", moss: "Jade",
}
export function paletteSwatch(palette: AppearancePalette, mode: "light" | "dark" = "light"): [string, string, string] {
  return [paletteColors[palette][mode], "#ffffff", "#202123"]
}
function rgb(hex: string) { return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) }
function mix(a: string, b: string, amount: number) {
  const first = rgb(a), second = rgb(b)
  return `#${first.map((n, i) => Math.round(n * (1 - amount) + second[i]! * amount).toString(16).padStart(2, "0")).join("")}`
}
function luminance(hex: string) {
  const channels = rgb(hex).map((n) => { const v = n / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722
}
export function contrastRatio(a: string, b: string) {
  const first = luminance(a), second = luminance(b)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}
export function readableForeground(background: string) {
  return contrastRatio(background, "#000000") >= contrastRatio(background, "#ffffff") ? "#000000" : "#ffffff"
}
export function hexToHsl(hex: string) {
  const [r, g, b] = rgb(hex).map((v) => v / 255) as [number, number, number]
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min, light = (max + min) / 2
  let hue = 0, saturation = 0
  if (delta) {
    saturation = delta / (1 - Math.abs(2 * light - 1))
    hue = max === r ? ((g - b) / delta + (g < b ? 6 : 0)) : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4
    hue *= 60
  }
  return `${hue.toFixed(2)} ${(saturation * 100).toFixed(2)}% ${(light * 100).toFixed(2)}%`
}

// Keep the original skin IDs for Medium and Spacious so saved lists retain their spacing.
const listSpacing = {
  dense: { height: "26px", padding: "1px", header: "0.25rem" },
  compact: { height: "30px", padding: "4px", header: "0.5rem" },
  comfortable: { height: "38px", padding: "8px", header: "0.5rem" },
} satisfies Record<AppearanceSettings["density"], Record<"height" | "padding" | "header", string>>

/** Map primitives onto the existing semantic tokens and stable component aliases. */
export function appearanceVariables(raw: AppearanceSettings, mode: "light" | "dark"): Record<string, string> {
  const a = normalizeAppearance(raw)
  const spacing = listSpacing[a.density]
  const [accent, light, dark] = paletteSwatch(a.palette, mode)
  const background = (mode === "dark" ? a.darkBackground : a.lightBackground) ?? (mode === "dark" ? dark : light)
  const foreground = readableForeground(background)
  let surface = mix(background, foreground, mode === "dark" ? 0.04 : 0.025)
  if (contrastRatio(surface, foreground) < 4.5) surface = background
  let mutedForeground = foreground
  for (let amount = 0.7; amount <= 1; amount += 0.05) {
    const candidate = mix(background, foreground, amount)
    if (Math.min(contrastRatio(background, candidate), contrastRatio(surface, candidate)) >= 4.5) { mutedForeground = candidate; break }
  }
  const primary = a.accent ?? accent
  let softSurface = mix(background, foreground, mode === "dark" ? 0.09 : 0.065)
  if (contrastRatio(softSurface, foreground) < 4.5) softSurface = background
  const glass = a.surface === "glass"
  const darkGlass = foreground === "#ffffff"
  // Only the opacity of the active accent varies across the glass.
  const glassLight = `linear-gradient(155deg, hsl(var(--primary) / ${darkGlass ? 0.19 : 0.16}), hsl(var(--primary) / 0.055) 48%, hsl(var(--primary) / 0.01))`
  const panelSurface = glass
    ? `${glassLight}, hsl(${hexToHsl(softSurface)} / ${darkGlass ? 0.56 : 0.44})`
    : `hsl(${hexToHsl(a.surface === "soft" ? softSurface : background)})`
  const variables: Record<string, string> = {
    "--radius": `${a.cornerRadius}px`,
    "--stillon-font": a.font === "system" ? "system-ui, -apple-system, 'Segoe UI', sans-serif" : a.font === "mono" ? "ui-monospace, SFMono-Regular, Consolas, monospace" : "'Body', sans-serif",
    "--stillon-font-size": `${a.fontSize}px`,
    "--stillon-chat-width": a.chatWidth === "full" ? "100%" : a.chatWidth === "wide" ? "1200px" : "800px",
    "--stillon-composer-width": a.chatWidth === "full" ? "100%" : a.chatWidth === "wide" ? "1200px" : "840px",
    "--stillon-row-height": spacing.height,
    "--stillon-row-padding": spacing.padding,
    "--stillon-header-padding": spacing.header,
    "--stillon-wallpaper": a.backgroundAsset ? `url('/api/appearance/assets/${a.backgroundAsset}')` : "none",
    "--stillon-wallpaper-opacity": String(a.backgroundOpacity),
    "--stillon-surface": panelSurface,
    "--stillon-sidebar-surface": "var(--stillon-surface)",
    "--stillon-workspace-surface": glass ? `rgb(255 255 255 / ${darkGlass ? 0.07 : 0.4})` : `hsl(${hexToHsl(background)})`,
    "--stillon-workspace-shadow": a.surface === "soft" ? "0 3px 12px rgb(0 0 0 / 0.08)" : glass ? "0 4px 14px rgb(0 0 0 / 0.07), inset 0 1px var(--stillon-glass-edge)" : "none",
    "--stillon-surface-shadow": a.surface === "solid" ? "none" : a.surface === "soft" ? "0 10px 30px rgb(0 0 0 / 0.10)" : "0 10px 32px rgb(0 0 0 / 0.14), inset 0 1px var(--stillon-glass-edge)",
    "--stillon-glass-edge": `rgb(255 255 255 / ${darkGlass ? 0.19 : 0.76})`,
  }
  if (a.sidebarWidth !== null) variables["--stillon-sidebar-width"] = `${a.sidebarWidth}px`
  variables["--primary"] = variables["--ring"] = hexToHsl(primary)
  variables["--primary-foreground"] = hexToHsl(readableForeground(primary))
  variables["--accent"] = hexToHsl(mix(background, primary, 0.1))
  // Keep the native neutral tokens unless the active background is customized.
  if (mode === "dark" ? a.darkBackground : a.lightBackground) {
    const colors = {
      background, foreground, card: surface, "card-foreground": foreground, popover: surface, "popover-foreground": foreground,
      secondary: surface, "secondary-foreground": foreground,
      muted: surface, "muted-foreground": mutedForeground,
      "accent-foreground": foreground, border: mix(background, foreground, 0.18), input: mix(background, foreground, 0.15),
      "muted-icon": mix(background, foreground, 0.55),
    }
    for (const [key, value] of Object.entries(colors)) variables[`--${key}`] = hexToHsl(value)
  }
  return variables
}
