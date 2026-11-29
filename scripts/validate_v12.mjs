import { loadProjectFile } from "../packages/agent-runner/src/project-io.ts";

const p = await loadProjectFile(
  "evaluation-files/wow-reviews/curry-hero-montage/curry-project-v12.json",
);
const t = p.timeline;
const v = t.tracks.find((tr) => tr.type === "video" && tr.name === "Video 1");
const a = t.tracks.find((tr) => tr.type === "audio");
console.log("duration", t.duration, "settings", JSON.stringify(p.settings));
console.log(
  "video clips",
  v.clips.map((c) => [c.id, c.startTime, c.duration].join(",")),
);
console.log(
  "video transitions",
  v.transitions.map((x) =>
    [x.type, x.clipAId.slice(-6), x.clipBId.slice(-6)].join(":"),
  ),
);
console.log(
  "audio clips",
  a.clips.map((c) => [c.id, c.startTime].join(",")),
);
console.log(
  "text clips",
  p.textClips.map((c) =>
    [c.id, c.text.slice(0, 20), c.startTime, c.duration].join("|"),
  ),
);
const textTrack = t.tracks[0];
console.log(
  "track0 clips",
  textTrack.clips.map((c) => [c.id, c.mediaId, c.startTime, c.duration].join(",")),
);
console.log(
  "track3 clips",
  (t.tracks.find((tr) => tr.name === "Video 3") || { clips: [] }).clips.length,
);
const replay = p.directorPlanState.lastReplay.data;
console.log(
  "replay: segments",
  replay.editPlan.segments.length,
  "transitions",
  replay.transitionCount,
  "audio",
  replay.audioCount,
  "clipIds",
  replay.clipIds.length,
);
