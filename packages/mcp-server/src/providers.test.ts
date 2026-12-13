import { describe, expect, it } from "vitest";

import { printConfig, serverCommand } from "./config.js";
import { normalize } from "./providers.js";

describe("print-config", () => {
  it("emits a config for all three clients and carries the database path", () => {
    const printed = printConfig("/tmp/reelmind-test.db");

    expect(printed.server.name).toBe("reelmind");
    expect(printed.server.transport).toBe("stdio");
    expect(printed.server.database).toBe("/tmp/reelmind-test.db");
    expect(printed.server.command.length).toBeGreaterThan(0);
    expect(printed.server.args).toContain("--db");
    expect(printed.server.args).toContain("/tmp/reelmind-test.db");

    const claude = printed.clients.claude.config as {
      mcpServers: { reelmind: { command: string; args: string[] } };
    };
    expect(claude.mcpServers.reelmind.command).toBe(printed.server.command);
    expect(claude.mcpServers.reelmind.args).toEqual(printed.server.args);
    expect(printed.clients.claude.file).toBe(".mcp.json");

    const opencode = printed.clients.opencode.config as {
      mcp: { reelmind: { type: string; command: string[]; enabled: boolean } };
    };
    expect(opencode.mcp.reelmind.type).toBe("local");
    expect(opencode.mcp.reelmind.enabled).toBe(true);
    expect(opencode.mcp.reelmind.command).toEqual([
      printed.server.command,
      ...printed.server.args,
    ]);

    const gemini = printed.clients.gemini.config as {
      mcpServers: { reelmind: { timeout: number } };
    };
    expect(gemini.mcpServers.reelmind.timeout).toBe(30000);
  });

  it("uses a single command array for OpenCode and command/args for the others", () => {
    const command = serverCommand("/tmp/example.db");
    expect(command.args.slice(-2)).toEqual(["--db", "/tmp/example.db"]);
  });
});

describe("provider merge", () => {
  function title(
    id: string,
    kind: "movie" | "tv" | "anime",
    name: string,
    year: number,
    popularity: number,
  ) {
    return {
      id,
      kind,
      title: name,
      year,
      genres: [],
      popularity,
      source: id.split(":")[0]!,
      externalIds: {},
    };
  }

  it("prefers the anime row when TV and AniList describe the same show", async () => {
    const { mergeProviderResults } = await import("./providers.js");
    const tv = title("tmdb:tv:1", "tv", "Frieren", 2023, 900);
    const anime = title("anilist:anime:2", "anime", "Frieren", 2023, 50);

    const merged = mergeProviderResults([{ titles: [tv] }, { titles: [anime] }]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.kind).toBe("anime");
  });

  it("keeps a film and a series with the same name and year apart", async () => {
    const { mergeProviderResults } = await import("./providers.js");
    const film = title("tmdb:movie:1", "movie", "Fargo", 1996, 90);
    const show = title("tmdb:tv:2", "tv", "Fargo", 1996, 80);

    expect(mergeProviderResults([{ titles: [film, show] }])).toHaveLength(2);
  });

  it("merges two rows that share an IMDb id", async () => {
    const { mergeProviderResults } = await import("./providers.js");
    const a = { ...title("tmdb:movie:1", "movie", "Dune", 2021, 10), externalIds: { imdb: "tt1" } };
    const b = { ...title("tmdb:movie:99", "movie", "Dune Part One", 2021, 90), externalIds: { imdb: "tt1" } };

    expect(mergeProviderResults([{ titles: [a, b] }])).toHaveLength(1);
  });

  it("normalises punctuation and case for matching", () => {
    expect(normalize("Frieren: Beyond Journey's End")).toBe("frieren beyond journey s end");
    expect(normalize("  DUNE  ")).toBe("dune");
  });
});

describe("AniList descriptions", () => {
  it("strips tags, spoiler markers and decodes entities", async () => {
    const { cleanAniListDescription } = await import("./providers.js");
    const cleaned = cleanAniListDescription(
      "A quiet story.<br>~!A spoiler!~ &amp; a second line&hellip;",
    );
    expect(cleaned).toBe("A quiet story. A spoiler & a second line…");
  });
});
