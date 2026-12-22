import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createBlindPacket } from "./blind-packet";

describe("blind packet", () => {
  it("keeps arm labels in the key, not in reviewer files", () => {
    const root = mkdtempSync(join(tmpdir(), "kove-blind-"));
    try {
      const media = ["a.mp4", "b.mp4", "c.mp4"].map((name, index) => {
        const path = join(root, name);
        writeFileSync(path, `video-${index}`);
        return path;
      });
      const { packetPath, key } = createBlindPacket({
        packetDir: join(root, "packet"),
        keyPath: join(root, "key.json"),
        seed: "test-seed",
        sources: [
          { caseId: "sport-01", promptText: "make a hype edit", arm: "A", reviewPath: media[0]! },
          { caseId: "sport-01", promptText: "make a hype edit", arm: "B", reviewPath: media[1]! },
          { caseId: "sport-01", promptText: "make a hype edit", arm: "C", reviewPath: media[2]! },
        ],
      });
      const html = readFileSync(packetPath, "utf8");
      expect(html).not.toContain("reviewPath");
      expect(html).not.toContain(media[0]!);
      expect(html).not.toContain(">A<");
      expect(html).not.toContain(">B<");
      expect(key.items.map((item) => item.arm).sort()).toEqual(["A", "B", "C"]);
      expect(new Set(key.items.map((item) => item.opaqueId)).size).toBe(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("produces the same opaque order for the same seed", () => {
    const root = mkdtempSync(join(tmpdir(), "kove-blind-"));
    try {
      const sources = ["A", "B", "C"].map((arm) => {
        const path = join(root, `${arm}.mp4`);
        writeFileSync(path, arm);
        return { caseId: "pod-01", promptText: "clip", arm, reviewPath: path };
      });
      const first = createBlindPacket({
        packetDir: join(root, "one"),
        keyPath: join(root, "one-key.json"),
        seed: "same",
        sources,
      });
      const second = createBlindPacket({
        packetDir: join(root, "two"),
        keyPath: join(root, "two-key.json"),
        seed: "same",
        sources,
      });
      expect(first.key.items.map((item) => item.opaqueId)).toEqual(
        second.key.items.map((item) => item.opaqueId),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
