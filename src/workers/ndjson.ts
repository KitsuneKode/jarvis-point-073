import type { HarnessEvent } from "../types/events.ts";

export function parseNdjsonLine(line: string): HarnessEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("type" in parsed) ||
      typeof (parsed as { type: unknown }).type !== "string"
    ) {
      return null;
    }
    return parsed as HarnessEvent;
  } catch {
    return null;
  }
}

export class NdjsonWorker {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private buffer = "";
  private handlers = new Set<(event: HarnessEvent) => void>();
  private stderrHandlers = new Set<(chunk: string) => void>();

  constructor(
    private readonly command: string[],
    private readonly env: Record<string, string> = {},
  ) {}

  onEvent(handler: (event: HarnessEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onStderr(handler: (chunk: string) => void): () => void {
    this.stderrHandlers.add(handler);
    return () => this.stderrHandlers.delete(handler);
  }

  async start(): Promise<void> {
    if (this.proc) return;

    this.proc = Bun.spawn(this.command, {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ...this.env },
    });

    void this.readStdout();
    void this.readStderr();
  }

  async stop(): Promise<void> {
    if (!this.proc) return;
    this.proc.kill();
    await this.proc.exited;
    this.proc = null;
  }

  get pid(): number | null {
    return this.proc?.pid ?? null;
  }

  private emit(event: HarnessEvent): void {
    for (const handler of this.handlers) handler(event);
  }

  private async readStdout(): Promise<void> {
    const stdout = this.proc?.stdout;
    if (!stdout || typeof stdout === "number") return;

    const reader = stdout.getReader();
    const decoder = new TextDecoder();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      this.buffer += decoder.decode(value, { stream: true });
      let idx = this.buffer.indexOf("\n");
      while (idx !== -1) {
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 1);
        const event = parseNdjsonLine(line);
        if (event) this.emit(event);
        idx = this.buffer.indexOf("\n");
      }
    }
  }

  private async readStderr(): Promise<void> {
    const stderr = this.proc?.stderr;
    if (!stderr || typeof stderr === "number") return;
    const reader = stderr.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const handler of this.stderrHandlers) handler(chunk);
    }
  }
}
