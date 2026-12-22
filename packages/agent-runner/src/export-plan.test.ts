import { describe, expect, it } from "vitest";
import { harnessExportSettings } from "./export-plan";

describe("harnessExportSettings", () => {
  it("preserves 1080x1920 vertical project settings", () => {
    const settings = harnessExportSettings({ width: 1080, height: 1920, frameRate: 30 });
    expect(settings.width).toBe(1080);
    expect(settings.height).toBe(1920);
    expect(settings.format).toBe("mp4");
    expect(settings.codec).toBe("h264");
  });

  it("preserves 1920x1080 landscape project settings", () => {
    const settings = harnessExportSettings({ width: 1920, height: 1080, frameRate: 30 });
    expect(settings.width).toBe(1920);
    expect(settings.height).toBe(1080);
    expect(settings.format).toBe("mp4");
    expect(settings.codec).toBe("h264");
  });
});
