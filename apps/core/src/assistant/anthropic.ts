import Anthropic from "@anthropic-ai/sdk";
import { ProviderFailure, ProviderTimeoutError, type AssistantProvider, type ProviderRequest, type ProviderResult } from "./provider.js";

export interface AnthropicProviderOptions {
  apiKey: string;
  model: string;
  effort: "low" | "medium" | "high";
  fallbacks: "default" | "off";
  timeoutMs: number;
  baseUrl?: string | null;
}

/**
 * Claude via the official Anthropic TypeScript SDK (Messages API).
 * Thinking stays adaptive (the model default); depth is controlled with effort.
 * With fallbacks enabled, a safety decline is re-run server-side on a fallback model.
 */
export class AnthropicProvider implements AssistantProvider {
  readonly name = "anthropic";
  readonly model: string;
  private readonly client: Anthropic;
  private readonly opts: AnthropicProviderOptions;

  constructor(opts: AnthropicProviderOptions) {
    this.opts = opts;
    this.model = opts.model;
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      ...(opts.baseUrl ? { baseURL: opts.baseUrl } : {}),
      timeout: opts.timeoutMs,
      maxRetries: 1,
    });
  }

  async generate(req: ProviderRequest): Promise<ProviderResult> {
    try {
      const common = {
        model: this.opts.model,
        max_tokens: req.maxOutputTokens,
        system: req.system,
        messages: req.messages,
        output_config: { effort: this.opts.effort },
      };
      const response =
        this.opts.fallbacks === "default"
          ? await this.client.beta.messages.create(
              { ...common, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" },
              { signal: req.signal },
            )
          : await this.client.messages.create(common, { signal: req.signal });

      const text = response.content
        .map((b) => (b.type === "text" ? b.text : ""))
        .join("")
        .trim();
      return {
        text,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        refused: response.stop_reason === "refusal",
        model: response.model,
      };
    } catch (err) {
      if (err instanceof Anthropic.APIUserAbortError || err instanceof Anthropic.APIConnectionTimeoutError) {
        throw new ProviderTimeoutError("The AI provider did not answer in time.");
      }
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        throw new ProviderFailure("auth", `provider rejected credentials (HTTP ${err.status})`);
      }
      if (err instanceof Anthropic.RateLimitError) throw new ProviderFailure("rate_limited", "provider rate limit (HTTP 429)");
      if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.NotFoundError) {
        throw new ProviderFailure("bad_request", `provider rejected the request (HTTP ${err.status})`);
      }
      if (err instanceof Anthropic.APIConnectionError) throw new ProviderFailure("unavailable", "could not reach the AI provider");
      if (err instanceof Anthropic.APIError) throw new ProviderFailure("unavailable", `provider error (HTTP ${err.status ?? "?"})`);
      throw new ProviderFailure("unknown", "unexpected provider error");
    }
  }
}
