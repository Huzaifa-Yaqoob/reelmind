import { describe, expect, it } from "vitest";

import { resolveDbPath } from "./paths.js";

const home = "/home/sam";

describe("database path resolver", () => {
  it("matches the app on Linux, including XDG_DATA_HOME", () => {
    expect(resolveDbPath({ platform: "linux", home, env: {} })).toBe(
      "/home/sam/.local/share/com.reelmind.client/reelmind.db",
    );
    expect(
      resolveDbPath({ platform: "linux", home, env: { XDG_DATA_HOME: "/data" } }),
    ).toBe("/data/com.reelmind.client/reelmind.db");
  });

  it("matches the app on macOS", () => {
    expect(resolveDbPath({ platform: "darwin", home, env: {} })).toBe(
      "/home/sam/Library/Application Support/com.reelmind.client/reelmind.db",
    );
  });

  it("matches the app on Windows", () => {
    expect(
      resolveDbPath({
        platform: "win32",
        home: "C:\\Users\\Sam",
        env: { APPDATA: "C:\\Users\\Sam\\AppData\\Roaming" },
      }),
    ).toBe("C:\\Users\\Sam\\AppData\\Roaming\\com.reelmind.client\\reelmind.db");
  });

  it("lets REELMIND_DB_PATH win anywhere", () => {
    expect(
      resolveDbPath({ platform: "linux", home, env: { REELMIND_DB_PATH: "/tmp/copy.db" } }),
    ).toBe("/tmp/copy.db");
  });
});
