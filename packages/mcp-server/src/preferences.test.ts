import { afterEach, describe, expect, it } from "vitest";

import type { Db } from "./db.js";
import { getPreferences, setPreference } from "./preferences.js";
import { getTasteProfile } from "./taste.js";
import { createTempDb, removeTempDb, seedTitle } from "./test-helpers.js";

let db: Db | null = null;

afterEach(() => {
  if (db) removeTempDb(db);
  db = null;
});

describe("taste preferences", () => {
  it("stores and reads the global taxonomy in the settings table", () => {
    const conn = createTempDb();
    db = conn;
    seedTitle(conn, {
      id: "tmdb:movie:438631",
      title: "Dune",
      kind: "movie",
      year: 2021,
      genres: ["Science Fiction"],
    });

    setPreference(conn, "dubSub", "sub");
    setPreference(conn, "pacing", "slow-ok");
    setPreference(conn, "eras", ["1990s", "2000s"]);
    setPreference(conn, "studios", ["Ghibli", "MAPPA"]);
    setPreference(conn, "notes", "No horror, please.");

    expect(getPreferences(conn)).toEqual({
      dubSub: "sub",
      pacing: "slow-ok",
      eras: ["1990s", "2000s"],
      studios: ["ghibli", "mappa"],
      notes: "No horror, please.",
    });

    expect(getTasteProfile(conn).preferences.dubSub).toBe("sub");
  });

  it("rejects a value outside the closed preference sets", () => {
    const conn = createTempDb();
    db = conn;
    expect(() => setPreference(conn, "dubSub", "original")).toThrow(/not a valid dubSub/);
    expect(() => setPreference(conn, "eras", ["1890s"])).toThrow(/not a valid eras/);
    expect(() => setPreference(conn, "studios", "Ghibli")).toThrow(/array of strings/);
  });
});
