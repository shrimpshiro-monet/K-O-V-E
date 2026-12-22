import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * Evaluation-only blind-review packet. Reviewer-facing files contain opaque
 * IDs, shuffled order, and prompt text — never arm labels or source paths.
 * The mapping key is written outside the packet directory.
 */

export interface PacketSource {
  readonly caseId: string;
  readonly promptText: string;
  readonly arm: string;
  readonly reviewPath: string;
}

export interface PacketOptions {
  readonly sources: readonly PacketSource[];
  readonly packetDir: string;
  readonly keyPath: string;
  readonly seed?: string;
}

export interface PacketItem {
  readonly caseId: string;
  readonly arm: string;
  readonly opaqueId: string;
  readonly sourcePath: string;
}

export interface PacketKey {
  readonly seed: string;
  readonly createdAt: string;
  readonly items: readonly PacketItem[];
}

function opaqueId(seed: string, caseId: string, arm: string): string {
  return `clip-${createHash("sha256").update(`${seed}:${caseId}:${arm}`).digest("hex").slice(0, 12)}`;
}

function shuffled<T>(items: readonly T[], seed: string): T[] {
  const result = [...items];
  let state = Number.parseInt(createHash("sha256").update(seed).digest("hex").slice(0, 8), 16) || 1;
  for (let index = result.length - 1; index > 0; index -= 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const swap = state % (index + 1);
    [result[index], result[swap]] = [result[swap]!, result[index]!];
  }
  return result;
}

function htmlEscape(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

export function createBlindPacket(options: PacketOptions): { packetPath: string; key: PacketKey } {
  const seed = options.seed ?? "creative-pilot-1";
  mkdirSync(resolve(options.packetDir, "media"), { recursive: true });

  const byCase = new Map<string, PacketSource[]>();
  for (const source of options.sources) {
    if (!existsSync(source.reviewPath)) throw new Error(`Missing review copy: ${source.reviewPath}`);
    const existing = byCase.get(source.caseId) ?? [];
    existing.push(source);
    byCase.set(source.caseId, existing);
  }

  const items: PacketItem[] = [];
  const sections: string[] = [];
  for (const [caseId, sources] of [...byCase.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const ordered = shuffled(sources, `${seed}:${caseId}`);
    const cards: string[] = [];
    for (const source of ordered) {
      const id = opaqueId(seed, caseId, source.arm);
      const fileName = `${id}.mp4`;
      copyFileSync(source.reviewPath, resolve(options.packetDir, "media", fileName));
      items.push({ caseId, arm: source.arm, opaqueId: id, sourcePath: source.reviewPath });
      cards.push(`
        <section class="card">
          <h3>${htmlEscape(id)}</h3>
          <video controls preload="metadata" src="media/${htmlEscape(fileName)}"></video>
          <label>Overall (1–5) <input type="number" min="1" max="5" name="${htmlEscape(id)}-overall"></label>
          <label>Hook <input type="number" min="1" max="5" name="${htmlEscape(id)}-hook"></label>
          <label>Coherence <input type="number" min="1" max="5" name="${htmlEscape(id)}-coherence"></label>
          <label>Rhythm <input type="number" min="1" max="5" name="${htmlEscape(id)}-rhythm"></label>
          <label>Payoff <input type="number" min="1" max="5" name="${htmlEscape(id)}-payoff"></label>
          <label>Restraint <input type="number" min="1" max="5" name="${htmlEscape(id)}-restraint"></label>
          <label>Technical <input type="number" min="1" max="5" name="${htmlEscape(id)}-technical"></label>
          <label>Notes <textarea name="${htmlEscape(id)}-notes"></textarea></label>
        </section>`);
    }
    const preferenceOptions = ordered
      .map((source) => `<option value="${htmlEscape(opaqueId(seed, caseId, source.arm))}">${htmlEscape(opaqueId(seed, caseId, source.arm))}</option>`)
      .join("");
    sections.push(`
      <section class="case">
        <h2>Case ${htmlEscape(caseId)}</h2>
        <p class="prompt">${htmlEscape(ordered[0]?.promptText ?? "")}</p>
        <p>Watch every clip in full, with sound. Then choose the edit that best serves the prompt.</p>
        <div class="grid">${cards.join("")}</div>
        <label>Which edit is better for the prompt?
          <select name="${htmlEscape(caseId)}-preference">
            <option value="">—</option>
            ${preferenceOptions}
            <option value="equivalent">equivalent</option>
          </select>
        </label>
        <label>Confidence (1–5) <input type="number" min="1" max="5" name="${htmlEscape(caseId)}-confidence"></label>
      </section>`);
  }

  const packetPath = resolve(options.packetDir, "packet.html");
  const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>K.O.V.E. blind review</title>
<style>
body{font:16px system-ui,sans-serif;max-width:1200px;margin:2rem auto;padding:0 1rem;background:#111;color:#eee}
video{width:100%;max-height:50vh;background:#000}.case{margin:3rem 0;padding:1rem;border:1px solid #444;border-radius:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:1rem}.card{padding:.75rem;border:1px solid #333;border-radius:8px}
label{display:block;margin:.5rem 0}textarea{width:100%;min-height:4rem}button{padding:.7rem 1rem;font-size:1rem}
</style>
<h1>Blind edit review</h1>
<p>All clips are anonymous. Arm labels and source paths are intentionally absent. Ties are allowed.</p>
${sections.join("\n")}
<button id="download">Download responses</button>
<p id="status" aria-live="polite"></p>
<script>
document.getElementById("download").addEventListener("click", () => {
  const data = {};
  for (const element of document.querySelectorAll("input, select, textarea")) {
    if (!element.name) continue;
    data[element.name] = element.value;
  }
  const blob = new Blob([JSON.stringify({seed:${JSON.stringify(seed)}, submittedAt:new Date().toISOString(), responses:data}, null, 2)], {type:"application/json"});
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(blob);
  anchor.download = "blind-review-responses.json";
  anchor.click();
  URL.revokeObjectURL(anchor.href);
  document.getElementById("status").textContent = "Responses downloaded.";
});
</script></html>`;
  writeFileSync(packetPath, html, "utf8");

  const csvHeader = ["caseId", "opaqueId", "overall", "hook", "coherence", "rhythm", "payoff", "restraint", "technical", "notes"];
  const csvRows = items.map((item) => [item.caseId, item.opaqueId, "", "", "", "", "", "", "", ""]);
  writeFileSync(
    resolve(options.packetDir, "ratings-template.csv"),
    `${[csvHeader, ...csvRows].map((row) => row.join(",")).join("\n")}\n`,
    "utf8",
  );

  const key: PacketKey = { seed, createdAt: new Date().toISOString(), items };
  mkdirSync(dirname(options.keyPath), { recursive: true });
  writeFileSync(options.keyPath, `${JSON.stringify(key, null, 2)}\n`, "utf8");
  return { packetPath, key };
}
