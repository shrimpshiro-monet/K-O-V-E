import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LLMClient, LoopUserBlock } from "@kove-advanced/agent/llm";
import { makeClientFromSend, withRetry } from "@kove-advanced/agent/llm";
import { makeWorkersAISend } from "@kove-advanced/agent/providers/workers-ai";
import { loadGroqConfig, loadWorkersAIConfig } from "@kove-advanced/agent/providers/dev-vars";
import { makeOpenAiCompatSend } from "@kove-advanced/agent/providers/openai-compat";
import { parseJsonObject } from "@kove-advanced/agent/providers/diagnostics";
import { probeMp4 } from "./export-plan";

/**
 * Supplementary vision judges. Frames-only, no audio, no motion. Their
 * preferences are not human preferences and never pass or fail 4A/4B.
 */

const DIMENSIONS = [
  "hookStrength",
  "storytellingCoherence",
  "rhythm",
  "payoffClarity",
  "visualRestraint",
  "technicalReliability",
  "overallPreference",
] as const;

export interface JudgeClip {
  readonly caseId: string;
  readonly promptText: string;
  readonly opaqueId: string;
  readonly reviewPath: string;
}

export interface JudgeModel {
  readonly label: string;
  readonly provider: string;
  readonly model: string;
  readonly client: LLMClient;
}

export interface JudgeOptions {
  readonly clips: readonly JudgeClip[];
  readonly outputDir: string;
  readonly secretsRoot: string;
  readonly frameCount?: number;
  readonly onProgress?: (message: string) => void;
}

export interface JudgeResult {
  readonly models: readonly { label: string; provider: string; model: string }[];
  readonly ratings: readonly {
    caseId: string;
    opaqueId: string;
    model: string;
    ratings: Record<string, number> | null;
    notes: string;
  }[];
  readonly rankings: readonly {
    caseId: string;
    model: string;
    ranking: readonly string[];
    ties: readonly string[];
    notes: string;
  }[];
}

function judgeClient(label: string, provider: string, model: string, send: Parameters<typeof withRetry>[0]): JudgeModel {
  return {
    label,
    provider,
    model,
    client: makeClientFromSend({ provider: "openai", model, maxTokens: 2048, send: withRetry(send, { retries: 2 }) }),
  };
}

export function loadJudgeModels(secretsRoot: string): JudgeModel[] {
  const models: JudgeModel[] = [];
  const workers = loadWorkersAIConfig(secretsRoot);
  if (workers) {
    models.push(judgeClient("cloudflare-gemma", "cloudflare-ai", workers.model, makeWorkersAISend(workers)));
  }
  const groq = loadGroqConfig(secretsRoot);
  if (groq) {
    models.push(judgeClient(
      "groq-qwen",
      "groq",
      process.env.GROQ_MODEL || "qwen/qwen3.8-27b",
      makeOpenAiCompatSend({
        label: "groq",
        baseUrl: groq.baseUrl,
        apiKey: groq.apiKey,
        model: process.env.GROQ_MODEL || "qwen/qwen3.8-27b",
        timeoutMs: 180_000,
      }),
    ));
  }
  return models;
}

function sampleFrames(reviewPath: string, outputDir: string, count: number): LoopUserBlock[] {
  if (!existsSync(reviewPath)) throw new Error(`Missing review copy: ${reviewPath}`);
  mkdirSync(outputDir, { recursive: true });
  const probe = probeMp4(reviewPath);
  const duration = typeof probe.durationSec === "number" ? probe.durationSec : 0;
  if (!(duration > 0)) throw new Error(`Cannot sample a review copy with no duration: ${reviewPath}`);
  const fps = Math.min(1, count / duration);
  execFileSync("ffmpeg", [
    "-y", "-v", "error", "-i", reviewPath,
    "-vf", `fps=${fps},scale=480:-2`,
    "-frames:v", String(count),
    join(outputDir, "frame-%02d.jpg"),
  ], { maxBuffer: 16 * 1024 * 1024 });
  const files = readdirSync(outputDir).filter((name) => /^frame-\d+\.jpg$/.test(name)).sort();
  return files.map((file) => ({
    type: "image" as const,
    mediaType: "image/jpeg",
    base64: readFileSync(join(outputDir, file)).toString("base64"),
  }));
}

async function requestJson(
  model: JudgeModel,
  system: string,
  content: readonly LoopUserBlock[],
): Promise<Record<string, unknown>> {
  const response = await model.client.complete({
    system,
    messages: [{ role: "user", content: [...content] }],
    tools: [],
  });
  const parsed = parseJsonObject(response.text);
  if (!parsed) throw new Error(`${model.label} returned no JSON object: ${response.text.slice(0, 300)}`);
  return parsed;
}

function ratingsFrom(raw: Record<string, unknown>): Record<string, number> | null {
  const ratings = raw.ratings;
  if (!ratings || typeof ratings !== "object" || Array.isArray(ratings)) return null;
  const values: Record<string, number> = {};
  for (const dimension of DIMENSIONS) {
    const value = (ratings as Record<string, unknown>)[dimension];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > 5) continue;
    values[dimension] = value;
  }
  return Object.keys(values).length > 0 ? values : null;
}

async function judgeClip(clip: JudgeClip, model: JudgeModel, frames: readonly LoopUserBlock[]): Promise<{
  ratings: Record<string, number> | null;
  notes: string;
}> {
  const system = [
    "You are a supplementary evaluator for a video-editing experiment.",
    "You see only anonymous still frames; you cannot see motion or hear audio.",
    "Rate what the frames support. Do not guess the editor, model, or arm.",
    `User request: ${clip.promptText}`,
    `Clip ID: ${clip.opaqueId}`,
    `Return only JSON with "ratings" containing 1-5 numbers for: ${DIMENSIONS.join(", ")}.`,
    'Also return "notes": one short sentence on the strongest and weakest visible decision.',
  ].join("\n");
  const raw = await requestJson(model, system, frames);
  return {
    ratings: ratingsFrom(raw),
    notes: typeof raw.notes === "string" ? raw.notes : "",
  };
}

async function rankClips(
  clips: readonly JudgeClip[],
  model: JudgeModel,
  framesByClip: ReadonlyMap<string, readonly LoopUserBlock[]>,
): Promise<{ ranking: readonly string[]; ties: readonly string[]; notes: string }> {
  const content: LoopUserBlock[] = [{
    type: "text" as const,
    text: [
      "Compare these anonymous edits for the same user request.",
      `User request: ${clips[0]?.promptText ?? ""}`,
      `Clip IDs: ${clips.map((clip) => clip.opaqueId).join(", ")}.`,
      "Each clip's frames follow its ID in order. You cannot see motion or hear audio.",
      'Return only JSON: {"ranking":[best,middle,worst],"ties":[ids],"notes":"one sentence"}.',
    ].join("\n"),
  }];
  for (const clip of clips) {
    const frames = framesByClip.get(clip.opaqueId) ?? [];
    content.push({ type: "text" as const, text: `Clip ${clip.opaqueId}: ${frames.length} frames follow.` });
    content.push(...frames);
  }
  const raw = await requestJson(model, "You are a supplementary, anonymous edit-ranking evaluator.", content);
  const valid = new Set(clips.map((clip) => clip.opaqueId));
  const ranking = Array.isArray(raw.ranking)
    ? raw.ranking.filter((value): value is string => typeof value === "string" && valid.has(value))
    : [];
  const ties = Array.isArray(raw.ties)
    ? raw.ties.filter((value): value is string => typeof value === "string" && valid.has(value))
    : [];
  return { ranking, ties, notes: typeof raw.notes === "string" ? raw.notes : "" };
}

export async function runJudges(options: JudgeOptions): Promise<JudgeResult> {
  const models = loadJudgeModels(options.secretsRoot);
  if (models.length < 2) {
    throw new Error("Two independent vision judges are required (Cloudflare and Groq).");
  }
  const frameCount = options.frameCount ?? 8;
  const ratings: JudgeResult["ratings"][number][] = [];
  const rankings: JudgeResult["rankings"][number][] = [];

  const byCase = new Map<string, JudgeClip[]>();
  for (const clip of options.clips) {
    const existing = byCase.get(clip.caseId) ?? [];
    existing.push(clip);
    byCase.set(clip.caseId, existing);
  }

  for (const [caseId, clips] of [...byCase.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const framesByClip = new Map<string, readonly LoopUserBlock[]>();
    for (const clip of clips) {
      const frames = sampleFrames(
        clip.reviewPath,
        resolve(options.outputDir, "frames", caseId, clip.opaqueId),
        frameCount,
      );
      framesByClip.set(clip.opaqueId, frames);
      for (const model of models) {
        options.onProgress?.(`judging ${caseId}/${clip.opaqueId} with ${model.label}`);
        try {
          const result = await judgeClip(clip, model, frames);
          ratings.push({
            caseId,
            opaqueId: clip.opaqueId,
            model: model.label,
            ratings: result.ratings,
            notes: result.notes,
          });
          mkdirSync(resolve(options.outputDir, "clips", caseId), { recursive: true });
          writeFileSync(
            resolve(options.outputDir, "clips", caseId, `${clip.opaqueId}.${model.label}.json`),
            `${JSON.stringify(result, null, 2)}\n`,
            "utf8",
          );
        } catch (error) {
          ratings.push({
            caseId,
            opaqueId: clip.opaqueId,
            model: model.label,
            ratings: null,
            notes: `judge failed: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
    }
    for (const model of models) {
      const rankFrames = new Map(
        clips.map((clip) => [clip.opaqueId, (framesByClip.get(clip.opaqueId) ?? []).slice(0, 3)]),
      );
      try {
        const result = await rankClips(clips, model, rankFrames);
        rankings.push({ caseId, model: model.label, ...result });
      } catch (error) {
        rankings.push({
          caseId,
          model: model.label,
          ranking: [],
          ties: [],
          notes: `judge failed: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
  }

  const result: JudgeResult = {
    models: models.map(({ label, provider, model }) => ({ label, provider, model })),
    ratings,
    rankings,
  };
  mkdirSync(options.outputDir, { recursive: true });
  writeFileSync(resolve(options.outputDir, "judge.json"), `${JSON.stringify(result, null, 2)}\n`, "utf8");
  return result;
}

export function judgesEnabled(): boolean {
  return process.env.KOVE_EVAL_CREATIVE_JUDGES === "1";
}
