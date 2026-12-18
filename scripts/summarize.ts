import Anthropic from "@anthropic-ai/sdk";

import { errorMessage } from "./utils.ts";
import type { Config } from "./types.ts";

export const DEFAULT_SUMMARY_MODEL = "claude-sonnet-5-5";

// A summary is a few hundred words. The limit leaves room for the model to think
// first, and every current model accepts it.
const MAX_OUTPUT_TOKENS = 16000;

export type SummaryOptions = {
  apiKey: string;
  // The task for the model. It goes in the system prompt, apart from the report.
  instruction: string;
  model: string;
};

export type SummaryResult = {
  stopReason: string | null;
  text: string;
  usage: { inputTokens: number; outputTokens: number };
};

// Precedence: --model, then the summaryModel config key, then the built-in model.
export function resolveSummaryModel(cli: string | undefined, config: Config): string {
  if (cli !== undefined) {
    const model = cli.trim();

    if (!model) {
      throw new Error("--model needs a model name");
    }

    return model;
  }

  return config.summaryModel ?? DEFAULT_SUMMARY_MODEL;
}

// The key comes from the environment only. GitPulse never reads it from the config file.
export function requireApiKey(env: NodeJS.ProcessEnv = process.env): string {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();

  if (!apiKey) {
    throw new Error(
      "--summarize needs a Claude API key. Set the ANTHROPIC_API_KEY environment variable and run the command again.",
    );
  }

  return apiKey;
}

// Checks everything --summarize needs before the slow Git work starts.
// Returns undefined when --summarize is off.
export function resolveSummaryOptions(options: {
  config: Config;
  env?: NodeJS.ProcessEnv;
  instruction: string | null;
  json: boolean;
  model: string | undefined;
  summarize: boolean;
}): SummaryOptions | undefined {
  const { config, env, instruction, json, model, summarize } = options;

  if (!summarize) return undefined;

  if (json) {
    throw new Error("Conflicting options: --summarize and --json. The summary is text.");
  }

  if (instruction === null) {
    throw new Error("Conflicting options: --summarize and --no-prompt. The summary needs the instruction.");
  }

  return {
    apiKey: requireApiKey(env),
    instruction,
    model: resolveSummaryModel(model, config),
  };
}

export function formatUsage(result: SummaryResult, model: string): string {
  const { inputTokens, outputTokens } = result.usage;
  return `Summarized with ${model}: ${inputTokens} input tokens, ${outputTokens} output tokens`;
}

// A short message for an API failure. The chain runs from the most specific class to the least.
export function describeApiError(error: unknown, model: string): string {
  if (error instanceof Anthropic.AuthenticationError) {
    return "The Claude API rejected ANTHROPIC_API_KEY. Check that the key is valid.";
  }

  if (error instanceof Anthropic.NotFoundError) {
    return `The Claude API does not know the model ${model}. Check --model or the summaryModel config key.`;
  }

  if (error instanceof Anthropic.RateLimitError) {
    return "The Claude API rate limit was reached. Try again later.";
  }

  if (error instanceof Anthropic.APIConnectionError) {
    return `Cannot reach the Claude API: ${error.message}`;
  }

  if (error instanceof Anthropic.APIError) {
    // The message of the SDK starts with the status code.
    return `The Claude API returned an error: ${error.message}`;
  }

  return errorMessage(error);
}

// Sends the report to the Claude API and streams the summary. onText gets each
// piece of text as it arrives. Throws one error with a short message when the
// request fails or the model declines.
export async function summarizeReport(
  report: string,
  options: SummaryOptions & { onText: (text: string) => void },
): Promise<SummaryResult> {
  const { apiKey, instruction, model, onText } = options;

  try {
    const client = new Anthropic({ apiKey });

    const stream = client.messages.stream({
      model,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: instruction,
      messages: [{ role: "user", content: report }],
    });

    stream.on("text", onText);

    const message = await stream.finalMessage();

    if (message.stop_reason === "refusal") {
      throw new Error(`${model} declined to summarize the report`);
    }

    const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");

    if (!text.trim()) {
      throw new Error(`${model} returned no text`);
    }

    return {
      stopReason: message.stop_reason,
      text,
      usage: { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens },
    };
  } catch (error) {
    throw new Error(describeApiError(error, model), { cause: error });
  }
}
