import { useState, type JSX } from "react";
import { ToolcraftButton as Button, ToolcraftText as Text } from "@kove-advanced/ui";
import {
  FIRST_CLASS_PROVIDERS,
  PROVIDER_REGISTRY,
  type ProviderProbeReport,
} from "@kove-advanced/agent";
import { useSettingsStore, type LlmProvider } from "../../../stores/settings-store";
import { getSecret, isSessionUnlocked } from "../../../services/secure-storage";
import {
  probeConfiguredChatProvider,
  type ChatProbeInput,
} from "../../../services/agent/provider-diagnostics";

/**
 * Live status for the configured chat model, plus the models this build has
 * actually verified. A model only appears as capable after a real request
 * proved it; the registry never promotes a vendor claim into a capability.
 */
const PRESETS: ReadonlyArray<{
  readonly label: string;
  readonly provider: LlmProvider;
  readonly baseUrl: string;
  readonly model: string;
}> = [
  {
    label: "Cloudflare · Gemma 4 26B",
    provider: "cloudflare",
    baseUrl: "",
    model: "@cf/google/gemma-4-26b-a4b-it",
  },
  {
    label: "Groq · GPT-OSS 120B",
    provider: "openai-compatible",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
  },
  {
    label: "NVIDIA NIM · Nemotron 3.5 VL",
    provider: "openai-compatible",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
  },
];

type ProbeState =
  | { readonly status: "idle" }
  | { readonly status: "running" }
  | { readonly status: "done"; readonly report: ProviderProbeReport }
  | { readonly status: "error"; readonly message: string };

async function configuredProbeInput(): Promise<ChatProbeInput | { reason: string }> {
  const settings = useSettingsStore.getState();
  const provider = settings.defaultLlmProvider;
  if (!provider) return { reason: "Choose an API format first." };

  if (provider === "cloudflare") {
    const env = import.meta.env as unknown as Record<string, string | undefined>;
    return {
      provider,
      baseUrl: env.VITE_CLOUDFLARE_ACCOUNT_ID ?? "",
      model:
        settings.llmModel.trim() ||
        env.VITE_CLOUDFLARE_AI_MODEL ||
        "@cf/google/gemma-4-26b-a4b-it",
      apiKey: env.VITE_CLOUDFLARE_API_TOKEN ?? "",
    };
  }

  let apiKey = "";
  if (settings.configuredServices.includes(provider)) {
    if (!isSessionUnlocked()) return { reason: "Unlock API keys before testing." };
    apiKey = (await getSecret(provider)) ?? "";
  }
  return {
    provider,
    baseUrl: settings.llmBaseUrl,
    model: settings.llmModel,
    apiKey,
  };
}

function checkTone(status: ProviderProbeReport["status"]): string {
  return status === "PASS"
    ? "text-emerald-400"
    : status === "BLOCKED"
      ? "text-amber-400"
      : "text-red-400";
}

export function ProviderStatusPanel(): JSX.Element {
  const provider = useSettingsStore((s) => s.defaultLlmProvider);
  const model = useSettingsStore((s) => s.llmModel);
  const setProvider = useSettingsStore((s) => s.setDefaultLlmProvider);
  const setBaseUrl = useSettingsStore((s) => s.setLlmBaseUrl);
  const setModel = useSettingsStore((s) => s.setLlmModel);
  const [probe, setProbe] = useState<ProbeState>({ status: "idle" });

  const runTest = async (): Promise<void> => {
    setProbe({ status: "running" });
    try {
      const input = await configuredProbeInput();
      if ("reason" in input) {
        setProbe({ status: "error", message: input.reason });
        return;
      }
      const result = await probeConfiguredChatProvider(input);
      if ("reason" in result) {
        setProbe({ status: "error", message: result.reason });
        return;
      }
      setProbe({ status: "done", report: result });
    } catch (error) {
      setProbe({
        status: "error",
        message: error instanceof Error ? error.message : "The probe failed.",
      });
    }
  };

  return (
    <div className="space-y-3">
      <div>
        <Text type="supporting" color="secondary" className="text-sm font-medium">
          Presets
        </Text>
        <Text type="supporting" color="secondary" className="mt-0.5 block text-[11px]">
          Fills the endpoint and model. Add the key under API Keys; NIM and Groq
          use the OpenAI-compatible key.
        </Text>
      </div>
      <div className="flex flex-wrap gap-2">
        {PRESETS.map((preset) => (
          <Button
            key={preset.label}
            label={preset.label}
            size="sm"
            variant="secondary"
            onClick={() => {
              setProvider(preset.provider);
              setBaseUrl(preset.baseUrl);
              setModel(preset.model);
              setProbe({ status: "idle" });
            }}
          />
        ))}
      </div>

      <div className="space-y-2 rounded-lg border border-border bg-background-tertiary p-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <Text type="supporting" color="secondary" className="block text-sm font-medium">
              Live connection test
            </Text>
            <Text type="supporting" color="secondary" className="mt-0.5 block text-[11px]">
              {provider
                ? `${PROVIDER_REGISTRY[provider].label} · ${model.trim() || "no model"}`
                : "No chat provider configured."}
            </Text>
          </div>
          <Button
            label={probe.status === "running" ? "Testing…" : "Test model"}
            size="sm"
            variant="secondary"
            isDisabled={probe.status === "running" || !provider || !model.trim()}
            onClick={() => void runTest()}
          />
        </div>

        {probe.status === "error" && (
          <Text type="supporting" color="danger" className="block text-[11px]">
            {probe.message}
          </Text>
        )}
        {probe.status === "done" && (
          <div className="space-y-1">
            <Text
              type="supporting"
              color="inherit"
              className={`block text-[11px] font-semibold ${checkTone(probe.report.status)}`}
            >
              {probe.report.status} · {probe.report.totalLatencyMs}ms · verified{" "}
              {probe.report.verified.join(" · ") || "nothing"}
            </Text>
            {(["text", "toolCalling", "structuredOutput", "vision", "errorHandling"] as const).map(
              (key) => {
                const check = probe.report[key];
                return (
                  <Text
                    key={key}
                    type="supporting"
                    color="secondary"
                    className="block text-[10px]"
                  >
                    {key}: {check.status}
                    {check.status === "FAIL" ? ` — ${check.detail}` : ""}
                  </Text>
                );
              },
            )}
            {probe.report.detail && probe.report.status !== "PASS" && (
              <Text type="supporting" color="danger" className="block text-[10px]">
                {probe.report.detail}
              </Text>
            )}
          </div>
        )}
      </div>

      <div className="space-y-1">
        <Text type="supporting" color="secondary" className="text-sm font-medium">
          Verified models
        </Text>
        {FIRST_CLASS_PROVIDERS.map((id) => {
          const definition = PROVIDER_REGISTRY[id];
          return (
            <div key={id} className="rounded-md border border-border px-2 py-1.5">
              <Text type="supporting" color="secondary" className="block text-[11px] font-medium">
                {definition.label}
              </Text>
              {definition.models.length === 0 ? (
                <Text type="supporting" color="secondary" className="block text-[10px]">
                  Gateway model catalogue — probe a model before relying on it.
                </Text>
              ) : (
                definition.models.map((entry) => (
                  <Text
                    key={entry.id}
                    type="supporting"
                    color="secondary"
                    className="block text-[10px]"
                  >
                    {entry.label} · {entry.available === false ? "unavailable" : entry.verified.join(" · ") || "unverified"}
                    {entry.verifiedOn ? ` · tested ${entry.verifiedOn}` : ""}
                  </Text>
                ))
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
