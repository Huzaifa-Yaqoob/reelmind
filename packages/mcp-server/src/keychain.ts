import { execFileSync } from "node:child_process";

const SERVICE = "com.reelmind.client";
const USER = "tmdb_api_key";

/**
 * Read the TMDB key the desktop app stored in the OS keychain. Every call is
 * best-effort and short: a missing helper, a locked keychain or a declined
 * prompt falls through to the settings table or REELMIND_TMDB_KEY.
 */
export function keychainKey(): string | null {
  if (process.env.REELMIND_DISABLE_KEYCHAIN === "1") return null;

  try {
    let output = "";

    if (process.platform === "linux") {
      output = execFileSync("secret-tool", ["lookup", "service", SERVICE, "username", USER], {
        encoding: "utf8",
        timeout: 2000,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } else if (process.platform === "darwin") {
      output = execFileSync(
        "security",
        ["find-generic-password", "-s", SERVICE, "-a", USER, "-w"],
        { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] },
      );
    } else if (process.platform === "win32") {
      output = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `[Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null; (New-Object Windows.Security.Credentials.PasswordVault).Retrieve('${SERVICE}','${USER}').Password`,
        ],
        { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] },
      );
    } else {
      return null;
    }

    const trimmed = output.trim();
    return trimmed || null;
  } catch {
    return null;
  }
}
