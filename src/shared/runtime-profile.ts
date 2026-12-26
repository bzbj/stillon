export const RUNTIME_PROFILE_ENV_VAR = "STILLON_RUNTIME_PROFILE"
export type RuntimeProfile = "dev" | "prod"

export type RuntimeEnv = Record<string, string | undefined> | undefined

export function getRuntimeEnv(): RuntimeEnv {
  const candidate = globalThis as typeof globalThis & {
    process?: {
      env?: Record<string, string | undefined>
    }
  }
  return candidate.process?.env
}

export function getRuntimeProfile(env: RuntimeEnv = getRuntimeEnv()): RuntimeProfile {
  const runtimeProfile = env?.[RUNTIME_PROFILE_ENV_VAR]
  return runtimeProfile?.trim().toLowerCase() === "dev" ? "dev" : "prod"
}
