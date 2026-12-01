/** Provider-independent assistant interface. Implementations must be server-side only. */

export interface ProviderMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ProviderRequest {
  system: string;
  messages: ProviderMessage[];
  maxOutputTokens: number;
  signal: AbortSignal;
}

export interface ProviderResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** The provider declined to answer (safety refusal). */
  refused: boolean;
  model: string;
}

export interface AssistantProvider {
  readonly name: string;
  readonly model: string;
  generate(req: ProviderRequest): Promise<ProviderResult>;
}

export class ProviderTimeoutError extends Error {}

/** A provider failure with a safe, user-presentable category; never includes secrets. */
export class ProviderFailure extends Error {
  constructor(
    readonly category: "auth" | "rate_limited" | "unavailable" | "bad_request" | "unknown",
    message: string,
  ) {
    super(message);
  }
}
