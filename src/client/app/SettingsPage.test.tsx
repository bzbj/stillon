import { PhoneSignIn } from "./RemoteAccessSettings"
import { afterEach, describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { RefreshCw } from "lucide-react"
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom"
import { useWorkspaceSharingStore } from "../stores/workspaceSharingStore"
import {
  SettingsPage,
  EngineUsageLink,
  ChangelogSection,
  STILLON_UPDATE_PROMPT,
  getOnboardingCompletedTaskCount,
  ONBOARDING_TASK_COUNT,
  compareReleaseVersions,
  fetchGithubReleases,
  formatPublishedDate,
  getAvailableSourceRelease,
  getAvailablePackageRelease,
  getCachedChangelog,
  getKeybindingsSubtitle,
  getMachineNameEditorState,
  reconcileMachineNameDraft,
  getOnboardingProviderPendingLabel,
  isSubscriptionProviderReady,
  loadChangelog,
  OnboardingProviderStatusDetails,
  resetSettingsPageChangelogCache,
  resolveSettingsSectionId,
  setCachedChangelog,
  shouldPreviewChatSoundChange,
  SkillsSection,
  SubscriptionUsageSection,
  WelcomeChecklist,
} from "./SettingsPage"
import { SettingsHeaderButton } from "../components/ui/settings-header-button"
import type {
  SubscriptionUsageProviderSnapshot,
  SubscriptionUsageSnapshot,
} from "../../shared/types"

const SAMPLE_RELEASES = [
  {
    id: 1,
    name: "v0.8.1",
    tag_name: "v0.8.1",
    html_url: "https://github.com/bzbj/stillon/releases/tag/v0.8.1",
    published_at: "2026-03-19T16:53:08Z",
    body: "## Improvements\n- Better cursor color",
    prerelease: false,
    draft: false,
  },
  {
    id: 2,
    name: null,
    tag_name: "v0.9.0-beta.1",
    html_url: "https://github.com/bzbj/stillon/releases/tag/v0.9.0-beta.1",
    published_at: "2026-03-20T12:00:00Z",
    body: "",
    prerelease: true,
    draft: false,
  },
]

afterEach(() => {
  resetSettingsPageChangelogCache()
})

describe("machine-name editor", () => {
  test("late confirmation and cross-entry snapshots preserve an unsaved name draft", () => {
    expect(reconcileMachineNameDraft("", null, "Saved name")).toBe("Saved name")
    expect(reconcileMachineNameDraft("My edit", null, "Saved name")).toBe("My edit")
    expect(reconcileMachineNameDraft("Old name", "Old name", "Remote name")).toBe("Remote name")
    expect(reconcileMachineNameDraft("My edit", "Old name", "Remote name")).toBe("My edit")
    expect(reconcileMachineNameDraft("", "Old name", "Remote name")).toBe("")
  })

  test("keeps an edit local until it is meaningfully different from the confirmed name", () => {
    expect(getMachineNameEditorState("Office Mac", "Office Mac")).toEqual({
      canSave: false,
      hasUnsavedChanges: false,
    })
    expect(getMachineNameEditorState("Office Mac ", "Office Mac")).toEqual({
      canSave: false,
      hasUnsavedChanges: true,
    })
    expect(getMachineNameEditorState("Studio Mac", "Office Mac")).toEqual({
      canSave: true,
      hasUnsavedChanges: true,
    })
  })

  test("does not offer a save before the confirmed server name is ready", () => {
    expect(getMachineNameEditorState("Studio Mac", null)).toEqual({
      canSave: false,
      hasUnsavedChanges: false,
    })
  })
})

describe("fetchGithubReleases", () => {
  test("filters draft releases and sends the GitHub accept header", async () => {
    let requestedUrl = ""
    let requestedAcceptHeader = ""

    const releases = await fetchGithubReleases(async (input, init) => {
      requestedUrl = String(input)
      requestedAcceptHeader = String(new Headers(init?.headers).get("Accept"))

      return new Response(JSON.stringify([
        SAMPLE_RELEASES[0],
        { ...SAMPLE_RELEASES[1], draft: true },
      ]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    })

    expect(requestedUrl).toBe("https://api.github.com/repos/bzbj/stillon/releases")
    expect(requestedAcceptHeader).toBe("application/vnd.github+json")
    expect(releases).toEqual([SAMPLE_RELEASES[0]])
  })

  test("throws on non-200 responses", async () => {
    await expect(fetchGithubReleases(async () => new Response("nope", { status: 403 }))).rejects.toThrow(
      "GitHub releases request failed with status 403"
    )
  })
})

describe("changelog cache", () => {
  test("reuses cached releases inside the ttl window", () => {
    const originalNow = Date.now
    Date.now = () => 1_000

    setCachedChangelog([SAMPLE_RELEASES[0]])
    expect(getCachedChangelog()).toEqual([SAMPLE_RELEASES[0]])

    Date.now = () => 1_000 + 4 * 60 * 1000
    expect(getCachedChangelog()).toEqual([SAMPLE_RELEASES[0]])

    Date.now = originalNow
  })

  test("expires cached releases after the ttl window", () => {
    const originalNow = Date.now
    Date.now = () => 2_000

    setCachedChangelog([SAMPLE_RELEASES[0]])
    Date.now = () => 2_000 + 5 * 60 * 1000 + 1

    expect(getCachedChangelog()).toBeNull()

    Date.now = originalNow
  })

  test("force refresh bypasses the in-memory cache", async () => {
    setCachedChangelog([SAMPLE_RELEASES[0]])

    const releases = await loadChangelog({
      force: true,
      fetchImpl: async () => new Response(JSON.stringify([SAMPLE_RELEASES[1]]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    })

    expect(releases).toEqual([SAMPLE_RELEASES[1]])
  })
})

describe("resolveSettingsSectionId", () => {
  test("accepts known settings sections", () => {
    expect(resolveSettingsSectionId("welcome")).toBe("welcome")
    expect(resolveSettingsSectionId("general")).toBe("about")
    expect(resolveSettingsSectionId("network")).toBe("network")
    expect(resolveSettingsSectionId("providers")).toBe("providers")
    expect(resolveSettingsSectionId("changelog")).toBe("about")
    expect(resolveSettingsSectionId("keybindings")).toBe("keybindings")
    expect(resolveSettingsSectionId("quick-commands")).toBe("skills")
    expect(resolveSettingsSectionId("skills")).toBe("skills")
    expect(resolveSettingsSectionId("appearance")).toBe("appearance")
    expect(resolveSettingsSectionId("sound")).toBe("appearance")
    expect(resolveSettingsSectionId("advanced")).toBe("advanced")
  })

  test("rejects unknown settings sections", () => {
    expect(resolveSettingsSectionId("page-1")).toBeNull()
    expect(resolveSettingsSectionId("page-2")).toBeNull()
    expect(resolveSettingsSectionId("page-3")).toBeNull()
    expect(resolveSettingsSectionId("nope")).toBeNull()
    expect(resolveSettingsSectionId(undefined)).toBeNull()
  })
})

describe("WelcomeChecklist", () => {
  test("offers a single-Agent CLI setup without requiring test messages", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <WelcomeChecklist
          state={{
            appSettings: {},
            connectionStatus: "connected",
            localProjectsReady: true,
            localProjects: { projects: [] },
            machineName: "Lenovo",
            socket: { command: async () => ({ providers: [], generatedAt: 0 }) },
            handleOpenLocalProject: async () => {},
            handleWriteAppSettings: async () => ({}),
            openAddProjectModal: () => {},
          } as never}
        />
      </MemoryRouter>
    )

    expect(html).toContain('href="/settings/remote?computer=1"')
    expect(html).toContain("Open Agent Engines")
    expect(html).toContain('href="/settings/providers"')
    expect(html).not.toContain('id="onboarding-machine-name"')
    expect(html).toContain("Claude Code")
    expect(html).toContain("One signed-in CLI is enough")
    expect(html).not.toContain("Send your first messages")
    expect(html).not.toContain("test chat")
    expect(html).toContain("Finish setup")
    expect(html).toContain("1 of 3 ready")
  })

  test("counts name, service and either one ready Agent", () => {
    const emptyProgress = {
      nameConfirmed: false,
      codexChecked: false,
      claudeChecked: false,
    }
    const allCompleteProgress = {
      nameConfirmed: true,
      codexChecked: true,
      claudeChecked: true,
    }

    expect(ONBOARDING_TASK_COUNT).toBe(3)
    expect(getOnboardingCompletedTaskCount(emptyProgress, {
      localServiceReady: true,
      codexReady: true,
      claudeReady: true,
    })).toBe(1)
    expect(getOnboardingCompletedTaskCount(allCompleteProgress, {
      localServiceReady: true,
      codexReady: true,
      claudeReady: true,
    })).toBe(3)
    expect(getOnboardingCompletedTaskCount(allCompleteProgress, {
      localServiceReady: true,
      codexReady: false,
      claudeReady: true,
    })).toBe(3)
  })

  test("treats provider readiness independently from optional usage data", () => {
    const provider: SubscriptionUsageProviderSnapshot = {
      provider: "claude",
      label: "Claude Code",
      readinessStatus: "ready",
      readinessError: null,
      status: "error",
      planType: "pro",
      accountEmail: "claude@example.com",
      source: "claude /usage",
      updatedAt: null,
      error: "Usage probe failed",
      windows: [],
    }

    expect(isSubscriptionProviderReady(provider)).toBe(true)
    expect(getOnboardingProviderPendingLabel(true, provider)).toBe("Connected")
  })

  test("keeps unauthenticated, unavailable, failed, and unknown checks distinct", () => {
    const provider: SubscriptionUsageProviderSnapshot = {
      provider: "claude",
      label: "Claude Code",
      readinessStatus: "needs_setup",
      readinessError: null,
      status: "unavailable",
      source: "claude auth status",
      updatedAt: null,
      error: null,
      windows: [],
    }

    expect(getOnboardingProviderPendingLabel(true, provider)).toBe("Needs setup")
    expect(getOnboardingProviderPendingLabel(true, { ...provider, readinessStatus: "unavailable" })).toBe("Unavailable")
    expect(getOnboardingProviderPendingLabel(true, { ...provider, readinessStatus: "error" })).toBe("Check failed")
    expect(getOnboardingProviderPendingLabel(true, { ...provider, readinessStatus: "unknown" })).toBe("Not verified")
    expect(getOnboardingProviderPendingLabel(false, provider)).toBe("Not checked")
  })

  test("offers login guidance only for an explicit unauthenticated state", () => {
    const provider: SubscriptionUsageProviderSnapshot = {
      provider: "claude",
      label: "Claude Code",
      readinessStatus: "needs_setup",
      readinessError: null,
      status: "unavailable",
      source: "claude auth status",
      updatedAt: null,
      error: null,
      windows: [],
    }
    const props = {
      checked: true,
      providerLabel: "Claude Code",
      loginCommand: "claude login",
      copyStatus: "idle" as const,
      onCopyLoginCommand: () => {},
    }

    const needsSetupHtml = renderToStaticMarkup(
      <OnboardingProviderStatusDetails {...props} provider={provider} />
    )
    const unknownHtml = renderToStaticMarkup(
      <OnboardingProviderStatusDetails
        {...props}
        provider={{ ...provider, readinessStatus: "unknown" }}
      />
    )

    expect(needsSetupHtml).toContain("claude login")
    expect(needsSetupHtml).toContain("Copy login command")
    expect(unknownHtml).toContain("could not determine")
    expect(unknownHtml).not.toContain("claude login")
    expect(unknownHtml).not.toContain("Copy login command")
  })

  test("explains that usage failures do not block a ready provider", () => {
    const provider: SubscriptionUsageProviderSnapshot = {
      provider: "claude",
      label: "Claude Code",
      readinessStatus: "ready",
      readinessError: null,
      status: "error",
      source: "claude /usage",
      updatedAt: null,
      error: "Usage probe failed",
      windows: [],
    }

    const html = renderToStaticMarkup(
      <OnboardingProviderStatusDetails
        provider={provider}
        checked
        providerLabel="Claude Code"
        loginCommand="claude login"
        copyStatus="idle"
        onCopyLoginCommand={() => {}}
      />
    )

    expect(html).toContain("Connected")
    expect(html).toContain("does not block Claude Code conversations")
    expect(html).not.toContain("claude login")
  })
})

describe("SkillsSection", () => {
  test("renders installed and discover sections", () => {
    const html = renderToStaticMarkup(
      <SkillsSection
        state={{
          connectionStatus: "connected",
          socket: {
            command: async () => ({ skills: [] }),
          } as never,
        }}
      />
    )

    expect(html).toContain("Installed")
    expect(html).toContain("Discover")
    expect(html).toContain("Search skills")
  })
})

describe("SubscriptionUsageSection", () => {
  for (const provider of ["codex", "claude"] as const) {
    function renderQuota(usedPercent: number | null) {
      const snapshot: SubscriptionUsageSnapshot = {
        generatedAt: 1_783_000_000_000,
        providers: [{
          provider,
          label: provider === "codex" ? "Codex" : "Claude Code",
          readinessStatus: "ready",
          readinessError: null,
          status: "available",
          source: "test fixture",
          updatedAt: 1_783_000_000_000,
          error: null,
          windows: [{
            id: "five_hour",
            label: "5-hour window",
            usedPercent,
            windowMinutes: 300,
            resetsAt: null,
            resetsAtText: "in 2 hours",
          }],
        }],
      }

      const html = renderToStaticMarkup(
        <SubscriptionUsageSection snapshot={snapshot} status="success" error={null} onRetry={() => {}} />
      )
      expect(snapshot.providers[0]?.windows[0]?.usedPercent).toBe(usedPercent)
      return html
    }

    describe(`${provider} remaining quota`, () => {
      test.each([
        { used: 0, remaining: 100, color: "bg-emerald-500", warning: null },
        { used: 65, remaining: 35, color: "bg-emerald-500", warning: null },
        { used: 65.5, remaining: 34.5, color: "bg-emerald-500", warning: null },
        { used: 74.9, remaining: 25.1, color: "bg-emerald-500", warning: null },
        { used: 75, remaining: 25, color: "bg-amber-500", warning: "Low remaining quota" },
        { used: 94.9, remaining: 5.1, color: "bg-amber-500", warning: "Low remaining quota" },
        { used: 95, remaining: 5, color: "bg-destructive", warning: "Almost out of quota" },
        { used: 100, remaining: 0, color: "bg-destructive", warning: "Quota exhausted" },
        { used: -10, remaining: 100, color: "bg-emerald-500", warning: null },
        { used: 110, remaining: 0, color: "bg-destructive", warning: "Quota exhausted" },
      ])("renders $used% used as $remaining% left with matching bar and warning", ({ used, remaining, color, warning }) => {
        const html = renderQuota(used)
        const visibleText = html.replace(/<[^>]+>/g, " ")
        expect(visibleText).toContain(`${remaining}% left`)
        expect(visibleText).toContain(`${Math.max(0, Math.min(100, used))}% used`)
        expect(visibleText.match(/\d+(?:\.\d+)?%\s+\S+/g)).toEqual([
          `${remaining}% left`,
          `${Math.max(0, Math.min(100, used))}% used`,
        ])

        const bar = html.match(/<div[^>]*role="progressbar"[^>]*>/)?.[0] ?? ""
        const providerLabel = provider === "codex" ? "Codex" : "Claude Code"
        expect(bar).toContain(`aria-label="${providerLabel} 5-hour limit remaining quota"`)
        expect(bar).toContain('aria-valuemin="0"')
        expect(bar).toContain('aria-valuemax="100"')
        expect(bar).toContain(`aria-valuetext="${remaining}% left"`)
        expect(Number(bar.match(/aria-valuenow="([^"]+)"/)?.[1])).toBeCloseTo(remaining)
        const fill = html.match(/<div[^>]*class="h-full rounded-full [^"]+"[^>]*>/)?.[0] ?? ""
        expect(fill).toContain(`class="h-full rounded-full ${color}"`)
        expect(Number(fill.match(/width:([^%]+)%/)?.[1])).toBeCloseTo(remaining)

        for (const label of ["Low remaining quota", "Almost out of quota", "Quota exhausted"]) {
          expect(visibleText.includes(label)).toBe(label === warning)
        }
        expect(visibleText).toContain("Resets in 2 hours")
      })

      test.each([null, NaN, Infinity, -Infinity])("keeps unavailable usage (%s) distinct from an exhausted quota", (usedPercent) => {
        const html = renderQuota(usedPercent)
        const visibleText = html.replace(/<[^>]+>/g, " ")
        expect(visibleText).toContain("N/A")
        expect(visibleText).toContain("Usage unavailable")
        expect(visibleText).not.toMatch(/\d+(?:\.\d+)?%/)
        expect(visibleText).not.toContain("Quota exhausted")
        expect(html).not.toContain('role="progressbar"')
        expect(html).not.toContain("aria-valuenow")
        expect(html).not.toContain("aria-valuetext")
        expect(html).not.toContain("width:")
        expect(html).toContain('class="mt-3 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true"')
      })
    })
  }

  test("renders the Fable 5 model-scoped weekly limit", () => {
    const snapshot: SubscriptionUsageSnapshot = {
      generatedAt: 1_783_000_000_000,
      providers: [
        {
          provider: "claude",
          label: "Claude Code",
          readinessStatus: "ready",
          readinessError: null,
          status: "available",
          planType: "pro",
          accountEmail: "claude@example.com",
          source: "Claude Agent SDK /usage",
          updatedAt: 1_783_000_000_000,
          error: null,
          windows: [
            {
              id: "five_hour",
              label: "5-hour window",
              usedPercent: 12,
              windowMinutes: 300,
              resetsAt: 1_783_001_000_000,
              resetsAtText: null,
            },
            {
              id: "weekly",
              label: "Weekly window",
              usedPercent: 25,
              windowMinutes: 10_080,
              resetsAt: 1_783_600_000_000,
              resetsAtText: null,
            },
            {
              id: "fable_weekly",
              label: "Fable 5 limit",
              usedPercent: 42,
              windowMinutes: 10_080,
              resetsAt: 1_783_600_000_000,
              resetsAtText: null,
            },
          ],
        },
      ],
    }

    const html = renderToStaticMarkup(
      <SubscriptionUsageSection snapshot={snapshot} status="success" error={null} onRetry={() => {}} />
    )

    expect(html).toContain("Fable 5 limit")
    expect(html).toContain("58% left")
    expect(html).toContain("42% used")
    expect(html).toContain("lg:grid-cols-3")
    expect(html).toContain("Ready")
    expect(html).toContain("Usage available")
  })

  test("renders readiness separately when subscription usage fails", () => {
    const snapshot: SubscriptionUsageSnapshot = {
      generatedAt: 1_783_000_000_000,
      providers: [
        {
          provider: "claude",
          label: "Claude Code",
          readinessStatus: "ready",
          readinessError: null,
          status: "error",
          planType: "pro",
          accountEmail: "claude@example.com",
          source: "claude /usage",
          updatedAt: null,
          error: "Usage probe failed",
          windows: [],
        },
      ],
    }

    const html = renderToStaticMarkup(
      <SubscriptionUsageSection snapshot={snapshot} status="success" error={null} onRetry={() => {}} />
    )

    expect(html).toContain("Ready")
    expect(html).toContain("Usage error")
    expect(html).toContain("Usage probe failed")
    expect(html).not.toContain("Needs setup")
  })
})

describe("getKeybindingsSubtitle", () => {
  test("renders the active keybindings path", () => {
    expect(getKeybindingsSubtitle("~/.kanna-dev/keybindings.json")).toBe(
      "Edit global app shortcuts stored in ~/.kanna-dev/keybindings.json."
    )
  })
})

describe("shouldPreviewChatSoundChange", () => {
  test("previews only when the selected value actually changes", () => {
    expect(shouldPreviewChatSoundChange("always", "always")).toBe(false)
    expect(shouldPreviewChatSoundChange("always", "never")).toBe(true)
    expect(shouldPreviewChatSoundChange("never", "unfocused")).toBe(true)
    expect(shouldPreviewChatSoundChange("funk", "glass")).toBe(true)
  })
})

describe("SettingsHeaderButton", () => {
  test("renders shared header button content and icon", () => {
    const html = renderToStaticMarkup(
      <SettingsHeaderButton icon={<RefreshCw className="size-3.5" />}>
        Refresh
      </SettingsHeaderButton>
    )

    expect(html).toContain("Refresh")
    expect(html).toContain("lucide-refresh-cw")
    expect(html).toContain("gap-1.5")
  })

  test("supports the default variant", () => {
    const html = renderToStaticMarkup(
      <SettingsHeaderButton variant="default" >
        Update
      </SettingsHeaderButton>
    )

    expect(html).toContain("Update")
    expect(html).toContain("bg-primary")
  })
})

describe("ChangelogSection", () => {
  test("hides the legacy download marker and keeps the download section", () => {
    const release = { ...SAMPLE_RELEASES[0], body: "<!-- stillon-desktop-downloads -->\r\n## Desktop downloads\r\n\r\n[Setup guide](https://stillon.cc/setup/)" }
    const html = renderToStaticMarkup(
      <ChangelogSection status="success" releases={[release]} error={null} onRetry={() => {}} currentVersion="0.8.1" />
    )
    expect(html).not.toContain("stillon-desktop-downloads")
    expect(html).toContain("Desktop downloads")
    expect(html).toContain("https://stillon.cc/setup/")
  })

  test("renders release cards, markdown, links, and prerelease badges", () => {
    const html = renderToStaticMarkup(
      <ChangelogSection
        status="success"
        releases={SAMPLE_RELEASES}
        error={null}
        onRetry={() => {}}
        currentVersion="0.8.1"
      />
    )

    expect(html).not.toContain("You are currently running this version of StillOn.")
    expect(html).toContain("Current")
    expect(html).toContain("v0.8.1")
    expect(html).toContain("Better cursor color")
    expect(html).toContain('aria-label="View release on GitHub"')
    expect(html).toContain("https://github.com/bzbj/stillon/releases/tag/v0.8.1")
    expect(html).toContain("Previous releases")
    expect(html).toContain("<details>")
    expect(html).not.toContain("<details open")
    expect(html).toContain("Prerelease")
    expect(html).toContain("No release notes were provided.")
    expect(html).toContain(formatPublishedDate("2026-03-19T16:53:08Z"))
    expect(html).not.toContain("View on GitHub")
  })

  test("renders an error state with retry action", () => {
    const html = renderToStaticMarkup(
      <ChangelogSection
        status="error"
        releases={[]}
        error="GitHub said no"
        onRetry={() => {}}
        currentVersion="1.0.0"
      />
    )

    expect(html).toContain("Could not load changelog")
    expect(html).toContain("GitHub said no")
    expect(html).toContain("Retry")
  })

  test("does not render an install action", () => {
    const html = renderToStaticMarkup(
      <ChangelogSection
        status="success"
        releases={SAMPLE_RELEASES}
        error={null}
        onRetry={() => {}}
        currentVersion="1.0.0"
      />
    )

    expect(html).not.toContain(">Update<")
  })

  test("offers a coding-agent prompt only when a newer stable release exists", () => {
    const html = renderToStaticMarkup(
      <ChangelogSection
        status="success"
        releases={[
          ...SAMPLE_RELEASES,
          {
            ...SAMPLE_RELEASES[0],
            id: 3,
            name: "v0.8.2",
            tag_name: "v0.8.2",
            html_url: "https://github.com/bzbj/stillon/releases/tag/v0.8.2",
          },
        ]}
        error={null}
        onRetry={() => {}}
        currentVersion="0.8.1"
      />
    )

    expect(html).toContain("Upgrade available: v0.8.2")
    expect(html).toContain("Copy update prompt")
    expect(html).toContain("local/Connect connections")
    expect(html).not.toContain("Managed updates")
    expect(STILLON_UPDATE_PROMPT).toContain("docs/managed-updates.md#verification-contract")
    expect(STILLON_UPDATE_PROMPT).toContain("do not recreate a managed transaction")
    expect(STILLON_UPDATE_PROMPT).toContain("/ws and mutations are intentionally blocked")
    expect(STILLON_UPDATE_PROMPT).toContain("update settings-snapshot")
    expect(STILLON_UPDATE_PROMPT).toContain("/authorize")
    expect(STILLON_UPDATE_PROMPT).toContain("HTTP 200 on a login page does not prove workspace access")
    expect(STILLON_UPDATE_PROMPT).toContain("run `update request <tag> --wait-idle 12h` directly from this turn")
    expect(STILLON_UPDATE_PROMPT).toContain("do not create another scheduled task")
    expect(STILLON_UPDATE_PROMPT).toContain("use `--prepare-only` only for a separate dry run")
    expect(STILLON_UPDATE_PROMPT).toContain("active agent turns are never interrupted")
    expect(STILLON_UPDATE_PROMPT).toContain("revalidates the managed instance identity")
    expect(STILLON_UPDATE_PROMPT).toContain("force-terminates that lingering process before backing up")
    expect(STILLON_UPDATE_PROMPT).toContain("end this agent turn without waiting")
    expect(STILLON_UPDATE_PROMPT).toContain("idle check every 5 seconds for up to 12 hours")
    expect(STILLON_UPDATE_PROMPT).toContain("Do not poll the idle check yourself")
    expect(STILLON_UPDATE_PROMPT).toContain("If idle wait times out, StillOn keeps running")
    expect(STILLON_UPDATE_PROMPT).toContain("Only if the installed controller lacks `--wait-idle`")
    expect(STILLON_UPDATE_PROMPT).not.toContain("start about 5 seconds later")
    expect(html).not.toContain("Analyze this installation")
    expect(html).not.toContain("Let Codex inspect")
    expect(html).not.toContain("npm install")
  })

  test("does not offer a prompt for a prerelease or current release", () => {
    const html = renderToStaticMarkup(
      <ChangelogSection
        status="success"
        releases={SAMPLE_RELEASES}
        error={null}
        onRetry={() => {}}
        currentVersion="0.8.1"
      />
    )

    expect(html).not.toContain("Copy update prompt")
  })
})

describe("source release upgrades", () => {
  test("compares semantic versions without relying on release feed order", () => {
    expect(compareReleaseVersions("v0.10.0", "0.9.9")).toBe(1)
    expect(compareReleaseVersions("1.0.0-rc.1", "1.0.0")).toBe(-1)
    expect(compareReleaseVersions("not-a-version", "1.0.0")).toBeNull()

    expect(getAvailableSourceRelease([
      { ...SAMPLE_RELEASES[0], id: 4, tag_name: "v0.9.0", prerelease: false },
      { ...SAMPLE_RELEASES[0], id: 5, tag_name: "v0.10.0", prerelease: false },
      { ...SAMPLE_RELEASES[1], id: 6, tag_name: "v0.11.0-beta.1", prerelease: true },
    ], "0.8.1")?.tag_name).toBe("v0.10.0")
  })

})


test("release discovery compares four-part hotfix versions", () => {
  expect(compareReleaseVersions("v0.4.5.1", "0.4.5")).toBe(1)
  expect(compareReleaseVersions("v0.4.6", "0.4.5.1")).toBe(1)
  expect(compareReleaseVersions("v0.4.5.0", "0.4.5")).toBe(0)
})


describe("installer release availability", () => {
  test("package users skip source-only and partially uploaded releases", () => {
    const releases = [
      { ...SAMPLE_RELEASES[0], id: 11, tag_name: "v0.10.0", assets: [] },
      { ...SAMPLE_RELEASES[0], id: 12, tag_name: "v0.9.0", assets: [{ name: "stillon-release.json" }] },
      { ...SAMPLE_RELEASES[0], id: 13, tag_name: "v0.8.3", assets: [{ name: "stillon-release.json" }, { name: "stillon-v0.8.3-darwin-arm64.tar.gz" }] },
      { ...SAMPLE_RELEASES[0], id: 14, tag_name: "v0.8.2", assets: [{ name: "stillon-release.json" }, { name: "stillon-v0.8.2-darwin-x64.tar.gz" }] },
    ]
    expect(getAvailablePackageRelease(releases, "0.8.1", "darwin", "x64")?.tag_name).toBe("v0.8.2")
    expect(getAvailablePackageRelease(releases, "0.8.1", "darwin", "arm64")?.tag_name).toBe("v0.8.3")
    expect(getAvailablePackageRelease(releases, "0.8.1", "win32", "arm64")).toBeNull()
  })
})

test("shared workspace settings expose Remote access without owner settings", () => {
  const initial = useWorkspaceSharingStore.getInitialState()
  const previous = initial.view
  initial.view = { mode: "guest", workspaceId: "project-a", workspaces: [] }
  try {
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={["/settings/providers"]}><Routes><Route element={<Outlet context={{ openSidebar() {}, async handleSignOut() {} }} />}><Route path="/settings/:sectionId" element={<SettingsPage />} /></Route></Routes></MemoryRouter>)
    expect(html).toContain("Remote access")
    expect(html).not.toContain("Agent Engines")
    expect(html).not.toContain("Appearance")
    expect(html).not.toContain("Sound settings")
    expect(html).not.toContain("Default Agent Engine")
  } finally { initial.view = previous }
})

test("engine usage links to a focused Usage page and excludes unknown windows", () => {
  const html = renderToStaticMarkup(<MemoryRouter><EngineUsageLink engine="codex" snapshot={{
    generatedAt: 1, providers: [{
      provider: "codex", label: "Codex", readinessStatus: "ready", readinessError: null,
      status: "available", source: "fixture", updatedAt: 1, error: null,
      windows: [{ id: "weekly", label: "Week", usedPercent: 17 }, { id: "five_hour", label: "Unknown", usedPercent: null }],
    }],
  }} /></MemoryRouter>)
  expect(html).toContain("/settings/usage?provider=codex")
  expect(html).toContain("83% left")
  expect(html).not.toContain("Unknown")
})

test("phone sign-in QR encodes only the HTTPS portal origin", () => {
  const render = (origin: string) => renderToStaticMarkup(<PhoneSignIn origin={origin} />)
  const html = render("https://connect.example.com")
  expect(html).toContain("<svg")
  expect(render("https://connect.example.com/path?code=sample#fragment")).toBe(html)
  expect(render("http://connect.example.com")).toBe("")
  expect(render("invalid")).toBe("")
})
