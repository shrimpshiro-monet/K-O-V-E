import { describe, expect, it } from "vitest";
import {
  MAX_SEGMENTS_PER_VIDEO,
  buildSegmentsFromBoundaries,
  frameCountForDuration,
  frameTimestamps,
} from "./frames";

describe("deterministic frame sampling", () => {
  it("uses a 10s grid with a 12-frame floor and a 32-frame cap", () => {
    expect(frameCountForDuration(5)).toBe(12);
    expect(frameCountForDuration(72)).toBe(12);
    expect(frameCountForDuration(120)).toBe(12);
    expect(frameCountForDuration(300)).toBe(30);
    expect(frameCountForDuration(457)).toBe(32);
  });

  it("spreads timestamps inside the source and keeps them strictly increasing", () => {
    const timestamps = frameTimestamps(10, 12);
    expect(timestamps).toHaveLength(12);
    expect(timestamps[0]).toBeGreaterThan(0);
    expect(timestamps[timestamps.length - 1]).toBeLessThan(10);
    expect(timestamps.every((value, index) => index === 0 || value > timestamps[index - 1]!)).toBe(true);
  });
});

describe("deterministic scene map", () => {
  it("covers the whole source contiguously and drops sub-second fragments", () => {
    const segments = buildSegmentsFromBoundaries("video-1", "clip.mp4", 10, [2, 4, 4.2, 6]);
    expect(segments[0]?.startTime).toBe(0);
    expect(segments[segments.length - 1]?.endTime).toBe(10);
    for (let index = 1; index < segments.length; index += 1) {
      expect(segments[index]?.startTime).toBe(segments[index - 1]?.endTime);
      expect((segments[index]?.endTime ?? 0) - (segments[index]?.startTime ?? 0)).toBeGreaterThanOrEqual(1);
    }
    expect(new Set(segments.map((segment) => segment.id)).size).toBe(segments.length);
  });

  it("falls back to 10s windows when detection produces no usable cut", () => {
    const segments = buildSegmentsFromBoundaries("video-1", "clip.mp4", 25, []);
    expect(segments).toHaveLength(3);
    expect(segments.map((segment) => [segment.startTime, segment.endTime])).toEqual([
      [0, 10],
      [10, 20],
      [20, 25],
    ]);
  });

  it("caps segment count on a heavily cut source", () => {
    const boundaries = Array.from({ length: 300 }, (_, index) => index * 0.5 + 1);
    const segments = buildSegmentsFromBoundaries("video-1", "clip.mp4", 200, boundaries);
    expect(segments.length).toBeLessThanOrEqual(MAX_SEGMENTS_PER_VIDEO);
    expect(segments[segments.length - 1]?.endTime).toBe(200);
  });

  it("uses generic descriptions rather than editorial labels", () => {
    const [segment] = buildSegmentsFromBoundaries("video-1", "clip.mp4", 10, []);
    expect(segment?.description).toBe("clip.mp4 — 0.0s–10.0s");
    expect(segment?.sceneType).toBe("b-roll");
    expect(segment?.hasDialogue).toBe(false);
  });
});
