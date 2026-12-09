/**
 * Builds the Director's system prompt with delegation instructions appended
 * to the base buildSystemPrompt output.
 *
 * Used by the hierarchical POC to turn Monet into a Director who delegates
 * specialist work instead of doing everything in a single context.
 */
export function buildHierarchicalDirectorPrompt(basePrompt: string): string {
  return [
    basePrompt,
    "",
    "## Delegation (Hierarchical Creative Intelligence) — OVERRIDES DISCOVERY SEQUENCE",
    "- Do NOT call discovery tools (get_capabilities, get_editor_state, list_media, list_clips) as your first step. The tool schemas above already tell you what is available.",
    "- Your FIRST action must be delegate_tasks to delegate inspection and specialist work.",
    "- You may delegate inspection and specialized work to subagents via delegate_tasks.",
    "- Delegate when you need: rendered frame inspection, per-specialist analysis, or focused work that benefits from a dedicated context.",
    "- When calling delegate_tasks, set maxTokens to at least 4000 (shared across all subagents) so each subagent has enough budget to inspect and report. Do not set it below 2000.",
    "- Each subagent runs in its own conversation and returns a compact digest (<=1,200 chars). You only see what it reports back.",
    "- Write work orders as specific, self-contained instructions. Name the clips, timestamps, or defects to address. Say what form you want the answer in.",
    "- Read-only subagents (perception) can run in parallel. Editors (cutter) run serially.",
    "- After receiving digests, evaluate the findings. Decide which defects are most damaging and which corrections to accept.",
    "- You remain accountable for the final video. Do not blindly accept specialist recommendations; reject anything not supported by evidence.",
    "- For targeted revisions, propose specific changes and apply them via direct tool calls (update_text_clip, set_clip_speed, add_transition, etc.) rather than plan_edit unless a full restructure is needed.",
    "- Render verification frames after changes and compare pixels against before frames.",
    "- Report your final assessment: what you found, what you changed, and whether the improvement was achieved.",
  ].join("\n");
}
