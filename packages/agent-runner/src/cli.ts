#!/usr/bin/env node
import process from "node:process";
import { runHeadlessEditFile } from "./run";
import { resolveLlmProvider, type LlmProvider } from "./node-llm";

interface CliArgs {
  project?: string;
  prompt?: string;
  provider: LlmProvider;
  error?: string;
  model?: string;
  out?: string;
  dryRun: boolean;
  media: string[];
  chromium?: string;
}

const PROVIDERS: readonly LlmProvider[] = ["auto", "groq", "omni", "cloudflare", "anthropic", "openai"];

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { provider: "auto", dryRun: false, media: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => argv[++i] ?? "";
    switch (arg) {
      case "--project":
      case "-p":
        args.project = next();
        break;
      case "--prompt":
      case "-m":
        args.prompt = next();
        break;
      case "--provider": {
        const value = next() as LlmProvider;
        if (PROVIDERS.includes(value)) {
          args.provider = value;
        } else {
          args.error = `Unknown provider '${value}'. Expected one of: ${PROVIDERS.join(", ")}.`;
        }
        break;
      }
      case "--model":
        args.model = next();
        break;
      case "--out":
      case "-o":
        args.out = next();
        break;
      case "--media":
        args.media.push(next());
        break;
      case "--chromium":
        args.chromium = next();
        break;
      case "--dry-run":
        args.dryRun = true;
        break;
      default:
        break;
    }
  }
  return args;
}

/** `--media <mediaId>=<path>` pairs bind project media to local files so the
 * headless run can render real timeline frames for visual inspection. */
function parseMediaPaths(entries: readonly string[]): Record<string, string> {
  const paths: Record<string, string> = {};
  for (const entry of entries) {
    const split = entry.indexOf("=");
    if (split <= 0 || split === entry.length - 1) {
      throw new Error(`Invalid --media '${entry}' — expected <mediaId>=<path>.`);
    }
    paths[entry.slice(0, split)] = entry.slice(split + 1);
  }
  return paths;
}

function resolveApiKey(provider: LlmProvider): string {
  return (
    process.env.KOVE_ADVANCED_API_KEY ??
    (provider === "openai"
      ? process.env.OPENAI_API_KEY
      : provider === "groq"
        ? process.env.GROQ_API_KEY
        : process.env.ANTHROPIC_API_KEY) ??
    ""
  );
}

const DEFAULT_MODEL: Partial<Record<LlmProvider, string>> = {
  groq: "openai/gpt-oss-120b",
  anthropic: "claude-sonnet-5",
  openai: "gpt-5.6-sol",
};

const USAGE = `kove-advanced-agent — headless project editing

Usage:
  kove-advanced-agent --project <file.json> --prompt "<instruction>" [options]

Options:
  -p, --project <path>   Project JSON to edit (required)
  -m, --prompt  <text>   Natural-language editing instruction (required)
      --provider <name>  auto | groq | omni | cloudflare | anthropic | openai (default: auto)
      --model <id>       Model id (default: provider default / gateway pin)
  -o, --out <path>       Output path (default: edit in place)
      --dry-run          Plan without applying mutations
      --media <id=path>  Bind a project media id to a local file so the agent can
                         render real timeline frames to inspect (repeatable).
      --chromium <path>  Chromium executable for timeline frame rendering.

Provider ladder (auto): Groq (GROQ_API_KEY) first, OmniRoute gateway
(.dev.vars/env) second, Cloudflare Workers AI third, direct anthropic/openai
endpoints last. 'omni' keeps Workers as its secondary; 'groq' | 'omni' |
'cloudflare' | 'anthropic' | 'openai' force a side.

API keys (never stored): OMNIROUTE_KEY / CLOUDFLARE_API_TOKEN come from env or
.dev.vars; groq uses GROQ_API_KEY; anthropic/openai use KOVE_ADVANCED_API_KEY,
ANTHROPIC_API_KEY, or OPENAI_API_KEY.`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project || !args.prompt) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(args.project || args.prompt ? 1 : 0);
  }
  if (args.error) {
    process.stderr.write(`${args.error}\n`);
    process.exit(1);
  }
  let mediaPaths: Record<string, string>;
  try {
    mediaPaths = parseMediaPaths(args.media);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
  const provider = resolveLlmProvider(args.provider);
  const keyless = provider === "omni" || provider === "cloudflare" || provider === "groq";
  const apiKey = keyless ? "" : resolveApiKey(provider);
  if (!keyless && !apiKey) {
    const keyEnv =
      provider === "anthropic"
        ? "ANTHROPIC_API_KEY"
        : provider === "openai"
          ? "OPENAI_API_KEY"
          : "GROQ_API_KEY";
    process.stderr.write(
      `No API key found. Set KOVE_ADVANCED_API_KEY (or ${keyEnv}).\n`,
    );
    process.exit(1);
  }

  const model = args.model ?? DEFAULT_MODEL[provider];
  const log = (error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Primary LLM failed (${message}) — falling back to Cloudflare Workers AI.\n`);
  };
  try {
    const { result, saved } = await runHeadlessEditFile({
      projectPath: args.project,
      prompt: args.prompt,
      provider,
      model,
      apiKey,
      outPath: args.out,
      dryRun: args.dryRun,
      onFallback: log,
      ...(args.media.length > 0
        ? {
            mirror: {
              referencePath: Object.values(mediaPaths)[0] ?? "",
              mediaPaths,
              chromiumExecutablePath: args.chromium,
            },
          }
        : {}),
    });
    const usage = `${result.usage.inputTokens} in / ${result.usage.outputTokens} out tokens`;
    process.stdout.write(
      `Done (${result.stoppedReason}). ${result.toolCalls} tool call(s), ${usage}.\n` +
        (saved
          ? `Saved to ${args.out ?? args.project}.\n`
          : `Not saved${args.dryRun ? " (dry-run)" : result.stoppedReason === "error" ? " (turn errored)" : ""}.\n`),
    );
    process.exit(result.stoppedReason === "error" ? 1 : 0);
  } catch (error) {
    process.stderr.write(
      `Headless run failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}
