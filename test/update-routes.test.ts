import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerTools } from "../src/tools.js";

const mocks = vi.hoisted(() => ({ homedir: vi.fn() }));
vi.mock("node:os", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:os")>(),
  homedir: mocks.homedir,
}));

const routes = {
  "cheap-code": { model: "p/cheap" },
  balanced: { model: "p/balanced" },
  powerful: { model: "p/powerful" },
};
let home: string;
let configPath: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "smart-router-update-routes-"));
  mocks.homedir.mockReturnValue(home);
  await mkdir(join(home, ".pi", "agent"), { recursive: true });
  configPath = join(home, ".pi", "agent", "pi-smart-router.json");
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function updateTool() {
  const tools: any[] = [];
  registerTools({ registerTool: (tool: unknown) => tools.push(tool) } as never);
  return tools.find((tool) => tool.name === "smart-router-update-routes");
}

function update(proposed: Record<string, { model: string }>) {
  return updateTool().execute("test", { routes: proposed }, undefined, undefined, {
    cwd: home,
    modelRegistry: { find: () => ({}) },
  });
}

describe("smart-router-update-routes", () => {
  it("accepts and writes exactly the three tiers on fresh setup", async () => {
    const schema = updateTool().parameters.properties.routes;
    expect(schema.required).toEqual(Object.keys(routes));
    expect(Object.keys(schema.properties)).toEqual(Object.keys(routes));
    await update(routes);
    expect(JSON.parse(await readFile(configPath, "utf8")).routes).toEqual(routes);
  });

  it("maps legacy references to the approved cheap route when updating", async () => {
    await writeFile(configPath, JSON.stringify({
      version: 1,
      routes: { fast: { model: "p/legacy" } },
      defaultRoute: "fast",
      fallbacks: ["fast"],
      rules: [{ id: "legacy", match: {}, route: "fast" }],
      classifier: { model: "p/judge", thresholds: { simpleMax: 0.3 } },
      $comment: "keep this setting",
    }));
    await update(routes);
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      version: 1,
      routes,
      defaultRoute: "cheap-code",
      fallbacks: ["cheap-code"],
      rules: [{ id: "legacy", match: {}, route: "cheap-code" }],
      classifier: { model: "p/judge", thresholds: { cheapMax: 0.3 } },
      $comment: "keep this setting",
    });
  });

  it("remaps references to the previous cheap alias during legacy setup", async () => {
    await writeFile(configPath, JSON.stringify({
      version: 1,
      routes: { fast: { model: "p/legacy" }, "low-cost": { model: "p/old-cheap" }, balanced: { model: "p/old-balanced" } },
      defaultRoute: "low-cost",
      fallbacks: ["low-cost", "balanced"],
      rules: [{ id: "alias", match: {}, route: "low-cost" }, { id: "legacy", match: {}, route: "fast" }],
    }));
    await update(routes);
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      version: 1,
      routes,
      defaultRoute: "cheap-code",
      fallbacks: ["cheap-code", "balanced"],
      rules: [{ id: "alias", match: {}, route: "cheap-code" }, { id: "legacy", match: {}, route: "cheap-code" }],
    });
  });

  it.each([undefined, { thresholds: { simpleMax: 0.6 } }])(
    "remaps prior cheap aliases without a fast route (classifier: %j)",
    async (classifier) => {
      await writeFile(configPath, JSON.stringify({
        version: 1,
        routes: { "low-cost": { model: "p/old-cheap" }, balanced: { model: "p/old-balanced" } },
        defaultRoute: "low-cost",
        rules: [{ id: "alias", match: {}, route: "low-cost" }, { id: "other", match: {}, route: "balanced" }],
        fallbacks: ["balanced", "low-cost"],
        ...(classifier ? { classifier } : {}),
      }));
      await update(routes);
      expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
        version: 1,
        routes,
        defaultRoute: "cheap-code",
        rules: [{ id: "alias", match: {}, route: "cheap-code" }, { id: "other", match: {}, route: "balanced" }],
        fallbacks: ["balanced", "cheap-code"],
        ...(classifier ? { classifier: { thresholds: { cheapMax: 0.6 } } } : {}),
      });
    },
  );

  it("leaves the file untouched when the replacement would invalidate an unrelated route", async () => {
    const original = JSON.stringify({
      version: 1,
      routes: { "low-cost": { model: "p/old-cheap" }, custom: { model: "p/custom" } },
      defaultRoute: "low-cost",
      rules: [{ id: "custom", match: {}, route: "custom" }],
    });
    await writeFile(configPath, original);
    await expect(update(routes)).rejects.toThrow(/custom/);
    expect(await readFile(configPath, "utf8")).toBe(original);
  });

  it("allows approved routes to repair a missing route in a legacy config", async () => {
    await writeFile(configPath, JSON.stringify({
      version: 1,
      routes: { fast: { model: "p/legacy" } },
      defaultRoute: "balanced",
      fallbacks: ["fast"],
    }));
    await update(routes);
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      version: 1,
      routes,
      defaultRoute: "balanced",
      fallbacks: ["cheap-code"],
    });
  });

  it("refuses proposed legacy routes without writing the config", async () => {
    await writeFile(configPath, "original config");
    await expect(update({ ...routes, fast: { model: "p/legacy" } })).rejects.toThrow(/unsupported.*fast/i);
    expect(await readFile(configPath, "utf8")).toBe("original config");
  });
});
