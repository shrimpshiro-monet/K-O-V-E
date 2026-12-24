import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ProjectSerializer } from "@kove-advanced/core/storage/project-serializer";

const repoRoot = `${import.meta.dirname}/../../..`;
const projectJsonPath = `${repoRoot}/evaluation-files/editorial-showcase/curry-sport-01-tiktok/project.json`;

describe("Curry showcase project.json schema validation", () => {
  it("validates against the real Project serializer", () => {
    const json = readFileSync(projectJsonPath, "utf8");
    const serializer = new ProjectSerializer({} as never);
    const validation = serializer.validateProjectJson(json);

    expect(validation.valid).toBe(true);
    if (!validation.valid) {
      // eslint-disable-next-line no-console
      console.log("validation errors:", validation.errors);
    }
  });

  it("imports into a Project with expected Curry settings", () => {
    const json = readFileSync(projectJsonPath, "utf8");
    const serializer = new ProjectSerializer({} as never);
    const project = serializer.importFromJson(json);

    expect(project.id).toBeDefined();
    expect(project.name).toBe("Curry — sport-01 TikTok showcase");
    expect(project.settings.width).toBe(1080);
    expect(project.settings.height).toBe(1920);
    expect(project.settings.frameRate).toBe(30);
    expect(project.mediaLibrary.items).toHaveLength(1);
    expect(project.mediaLibrary.items[0]!.id).toBe("curry-source");
    expect(project.mediaLibrary.items[0]!.analysisRole).toBe("source");
    expect(project.mediaLibrary.items[0]!.metadata.duration).toBeCloseTo(72.733333, 3);
    expect(project.timeline.tracks).toHaveLength(0);
    expect(project.directorPlanState?.revision).toBe(0);
    expect(project.directorPlanState?.commit).toBeNull();
  });
});
