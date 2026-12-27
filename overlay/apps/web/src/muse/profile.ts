import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BrowserProfile } from "@t3tools/contracts/browserProfile";

export function profileFor(
  choice: { environmentId: EnvironmentId; profileId: string } | null,
  environmentId: EnvironmentId | null,
  profiles: readonly BrowserProfile[],
) {
  if (!choice || choice.environmentId !== environmentId) return undefined;
  return profiles.find((p) => p.kind === "persistent" && p.id === choice.profileId);
}
