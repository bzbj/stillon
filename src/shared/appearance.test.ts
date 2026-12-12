import { describe, expect, test } from "bun:test"
import { APPEARANCE_PALETTES, appearanceVariables, contrastRatio, defaultAppearance, mergeAppearance, normalizeAppearance, paletteSwatch, readableForeground } from "./appearance"

describe("appearance API", () => {
  test("Jade preserves the Moss skin ID and uses readable button labels", () => {
    for (const [mode, color] of [["light", "#068442"], ["dark", "#06ad56"]] as const) {
      expect(paletteSwatch("moss", mode)[0]).toBe(color)
      expect(contrastRatio(color, readableForeground(color))).toBeGreaterThanOrEqual(4.5)
    }
  })
  test("Cobalt replaces Ocean and Celadon while preserving custom accents", () => {
    for (const palette of ["ocean", "celadon", "cobalt"]) {
      expect(normalizeAppearance({ palette, accent: "#123456" })).toMatchObject({ palette: "cobalt", accent: "#123456" })
    }
    expect(paletteSwatch("cobalt", "light")[0]).toBe("#165ce0")
    expect(paletteSwatch("cobalt", "dark")[0]).toBe("#79aaff")
  })
  test("old installations and unsupported schemas use built-in defaults", () => {
    for (const value of [undefined, null, [], "custom", { schemaVersion: 2, palette: "forest" }]) expect(normalizeAppearance(value)).toEqual(defaultAppearance())
  })
  test("normalizes bounded values and excludes CSS, paths and executable values", () => {
    expect(normalizeAppearance({ accent: "url(javascript:x)", lightBackground: "red; display:none", font: "evil", fontSize: 99, cornerRadius: -10, sidebarWidth: Infinity, backgroundAsset: "../../secret.png", backgroundOpacity: 99 })).toMatchObject({
      accent: null, lightBackground: null, font: "body", fontSize: 18, cornerRadius: 4, sidebarWidth: 275, backgroundAsset: null, backgroundOpacity: 0.4,
    })
    expect(normalizeAppearance({ fontSize: NaN, sidebarWidth: null }).sidebarWidth).toBeNull()
  })
  test("only accent tokens change across presets with native and custom backgrounds", () => {
    for (const mode of ["light", "dark"] as const) {
      for (const surface of ["solid", "soft", "glass"] as const) {
        for (const colors of [{}, { lightBackground: "#ffffff", darkBackground: "#121212" }]) {
          const settings = { ...defaultAppearance(), ...colors, surface }
          const baseline = appearanceVariables(settings, mode)
          const primaries = new Set<string>()
          for (const palette of APPEARANCE_PALETTES) {
            const vars = appearanceVariables({ ...settings, palette }, mode)
            primaries.add(vars["--primary"]!)
            expect(vars["--ring"]).toBe(vars["--primary"])
            for (const key of ["--primary", "--primary-foreground", "--ring", "--accent"]) delete vars[key]
            const neutral = { ...baseline }
            for (const key of ["--primary", "--primary-foreground", "--ring", "--accent"]) delete neutral[key]
            expect(vars).toEqual(neutral)
          }
          expect(primaries.size).toBe(5)
        }
      }
    }
  })
  test("Glass lighting uses only the active accent and stays off cards and opaque panels", () => {
    for (const mode of ["light", "dark"] as const) {
      for (const palette of APPEARANCE_PALETTES) {
        const settings = { ...defaultAppearance(), palette }
        const glass = appearanceVariables({ ...settings, surface: "glass" }, mode)
        const panel = glass["--stillon-surface"]!
        expect(panel).toStartWith("linear-gradient(")
        expect(panel.match(/hsl\(var\(--primary\) \/ [\d.]+\)/g)).toHaveLength(3)
        expect(glass["--stillon-workspace-surface"]).not.toContain("gradient(")
        for (const surface of ["solid", "soft"] as const) {
          expect(appearanceVariables({ ...settings, surface }, mode)["--stillon-surface"]).not.toContain("gradient(")
        }
      }
    }
  })
  test("Medium is the default and saved list spacing survives normalization", () => {
    expect(defaultAppearance().density).toBe("compact")
    expect(normalizeAppearance({ density: "unknown" }).density).toBe("compact")
    for (const [density, height, padding] of [["dense", "26px", "1px"], ["compact", "30px", "4px"], ["comfortable", "38px", "8px"]] as const) {
      const vars = appearanceVariables(normalizeAppearance({ density }), "light")
      expect(vars["--stillon-row-height"]).toBe(height)
      expect(vars["--stillon-row-padding"]).toBe(padding)
    }
  })
  test("partial changes preserve the rest of the skin", () => {
    const current = normalizeAppearance({ palette: "ocean", accent: "#12ABCD", density: "compact", backgroundAsset: `${"a".repeat(64)}.png` })
    expect(mergeAppearance(current, { sidebarWidth: 333 })).toEqual({ ...current, sidebarWidth: 333 })
  })
  test("all palette modes and custom accent colors select readable foregrounds", () => {
    for (const palette of APPEARANCE_PALETTES) {
      for (const color of paletteSwatch(palette)) expect(contrastRatio(color, readableForeground(color))).toBeGreaterThanOrEqual(4.5)
      for (const mode of ["light", "dark"] as const) {
        const variables = appearanceVariables({ ...defaultAppearance(), palette }, mode)
        expect(variables["--stillon-wallpaper"]).toBe("none")
        expect(variables["--stillon-row-height"]).toBe("30px")
      }
    }
    for (const color of ["#777777", "#888888", "#f4eeff", "#000000", "#cc6677", "#ffffff"]) expect(contrastRatio(color, readableForeground(color))).toBeGreaterThanOrEqual(4.5)
  })
  test("default appearance preserves built-in semantic colors; local assets have a fixed route", () => {
    expect(appearanceVariables(defaultAppearance(), "light")["--background"]).toBeUndefined()
    const a = normalizeAppearance({ palette: "forest", density: "compact", font: "mono", chatWidth: "full", backgroundAsset: `${"b".repeat(64)}.webp` })
    const variables = appearanceVariables(a, "dark")
    expect(variables["--stillon-wallpaper"]).toBe(`url('/api/appearance/assets/${a.backgroundAsset}')`)
    expect(variables["--stillon-chat-width"]).toBe("100%")
    expect(variables["--stillon-row-height"]).toBe("30px")
    expect(variables["--stillon-font"]).toContain("Consolas")
  })
})
