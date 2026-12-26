import type { StreamEventEnvelope } from "./types";

export class AgentStreamClient {
  private abortController: AbortController | null = null;
  private lastSeq: number;

  constructor(
    private readonly runId: string,
    private readonly user: string,
    initialSeq: number,
    private readonly onEvent: (ev: StreamEventEnvelope) => void,
    private readonly onError: (msg: string) => void,
  ) {
    this.lastSeq = initialSeq;
  }

  async connect(maxRetries = 2): Promise<void> {
    let attempt = 0;
    while (attempt <= maxRetries) {
      this.abortController = new AbortController();
      try {
        const res = await fetch(`./api/runs/${encodeURIComponent(this.runId)}/events`, {
          method: "GET",
          headers: {
            Accept: "text/event-stream",
            "X-User": this.user,
            ...(this.lastSeq > 0 ? { "Last-Event-ID": String(this.lastSeq) } : {}),
          },
          signal: this.abortController.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`SSE HTTP ${res.status}`);
        }
        await this.consume(res.body);
        return;
      } catch (err) {
        if (this.abortController.signal.aborted) return;
        attempt++;
        if (attempt > maxRetries) {
          this.onError(err instanceof Error ? err.message : String(err));
          return;
        }
        await new Promise((r) => setTimeout(r, 350 * attempt));
      }
    }
  }

  private async consume(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        if (!frame.trim() || frame.startsWith(":")) continue;
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (dataLines.length === 0) continue;
        const parsed = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
        const seq = Number(parsed.seq ?? 0);
        if (seq > this.lastSeq) {
          this.lastSeq = seq;
          this.onEvent({
            ...parsed,
            type: eventName,
            seq,
            runId: String(parsed.runId ?? this.runId),
          });
        }
      }
    }
  }

  disconnect(): void {
    this.abortController?.abort();
  }
}
