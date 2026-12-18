import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeRequest = { body: unknown; headers: IncomingHttpHeaders };

export type FakeClaude = {
  baseURL: string;
  close: () => Promise<void>;
  requests: FakeRequest[];
};

export type FakeOptions = {
  // The text deltas that the stream sends, in order.
  chunks?: string[];
  inputTokens?: number;
  outputTokens?: number;
  // An HTTP status other than 200 sends an API error instead of a stream.
  status?: number;
  stopReason?: string;
};

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function streamBody(options: FakeOptions, model: unknown): string {
  const { chunks = ["A short summary."], inputTokens = 120, outputTokens = 30, stopReason = "end_turn" } = options;

  return [
    sse("message_start", {
      type: "message_start",
      message: {
        content: [],
        id: "msg_test",
        model,
        role: "assistant",
        stop_reason: null,
        stop_sequence: null,
        type: "message",
        usage: { input_tokens: inputTokens, output_tokens: 0 },
      },
    }),
    ...(chunks.length
      ? [
          sse("content_block_start", {
            content_block: { text: "", type: "text" },
            index: 0,
            type: "content_block_start",
          }),
          ...chunks.map((text) =>
            sse("content_block_delta", { delta: { text, type: "text_delta" }, index: 0, type: "content_block_delta" }),
          ),
          sse("content_block_stop", { index: 0, type: "content_block_stop" }),
        ]
      : []),
    sse("message_delta", {
      delta: { stop_reason: stopReason, stop_sequence: null },
      type: "message_delta",
      usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    }),
    sse("message_stop", { type: "message_stop" }),
  ].join("");
}

// A local server that answers POST /v1/messages the way the Claude API does, so
// no test needs a network or a key. Point ANTHROPIC_BASE_URL at baseURL. The
// server records every request it gets.
export async function startFakeClaude(options: FakeOptions = {}): Promise<FakeClaude> {
  const requests: FakeRequest[] = [];

  const server = createServer((request, response) => {
    const parts: Buffer[] = [];

    request.on("data", (chunk: Buffer) => parts.push(chunk));

    request.on("end", () => {
      const body: unknown = JSON.parse(Buffer.concat(parts).toString("utf8") || "null");

      requests.push({ body, headers: request.headers });

      if (options.status !== undefined && options.status !== 200) {
        response.writeHead(options.status, { "content-type": "application/json" });

        response.end(
          JSON.stringify({
            error: { message: `fake error ${options.status}`, type: "api_error" },
            type: "error",
          }),
        );

        return;
      }

      const model = typeof body === "object" && body !== null && "model" in body ? body.model : "unknown";

      response.writeHead(200, { "cache-control": "no-cache", "content-type": "text/event-stream" });
      response.end(streamBody(options, model));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const { port } = server.address() as AddressInfo;

  return {
    baseURL: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
    requests,
  };
}
