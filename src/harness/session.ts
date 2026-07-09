import type { HarnessConfig } from "../config.ts";
import { dualResponseSchemaHint } from "../config.ts";
import { decideRoute } from "../router/policy.ts";
import { normalizeTranscript } from "../response/postprocess.ts";
import { estimateTurnCostUsd, parseDualResponse } from "../response/dual.ts";
import type {
  DualResponse,
  HarnessEvent,
  SessionState,
  TurnMetrics,
  WakeDetection,
} from "../types/events.ts";
import type { ChatMessage, ProviderBundle } from "../providers/types.ts";
import { pickLlm } from "../providers/types.ts";

export type EventListener = (event: HarnessEvent) => void;

export class ConversationHarness {
  private state: SessionState = "idle";
  private listeners = new Set<EventListener>();
  private history: ChatMessage[] = [];
  private followUpTimer: ReturnType<typeof setTimeout> | null = null;
  private speaking = false;
  private cancelled = false;
  private wakeAtMs = 0;
  private running = false;
  private turnId = 0;

  constructor(
    private readonly config: HarnessConfig,
    private readonly providers: ProviderBundle,
  ) {}

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getState(): SessionState {
    return this.state;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.setState("idle");

    this.providers.wake.onWake((detection) => {
      void this.handleWake(detection);
    });

    await this.providers.wake.start();
    this.emit({ type: "ready", message: "harness ready" });
  }

  async stop(): Promise<void> {
    this.running = false;
    this.clearFollowUp();
    await this.providers.tts.stop?.();
    await this.providers.wake.stop();
    this.emit({ type: "stopped" });
  }

  /** Inject a wake for tests / dry-run without a mic. */
  async injectWake(detection?: Partial<WakeDetection>): Promise<void> {
    await this.handleWake({
      keyword: detection?.keyword ?? "hey_normie",
      score: detection?.score ?? 0.99,
      timestamp: detection?.timestamp ?? Date.now() / 1000,
    });
  }

  private emit(event: HarnessEvent): void {
    const withTs = { ts: Date.now(), ...event };
    for (const listener of this.listeners) listener(withTs);
  }

  private setState(state: SessionState): void {
    this.state = state;
    this.emit({ type: "state", state });
  }

  private clearFollowUp(): void {
    if (this.followUpTimer) {
      clearTimeout(this.followUpTimer);
      this.followUpTimer = null;
    }
  }

  private async handleWake(detection: WakeDetection): Promise<void> {
    if (!this.running) return;

    // Barge-in: cancel current speech
    if (
      this.config.session.bargeInEnabled &&
      (this.state === "speaking" || this.speaking)
    ) {
      await this.providers.tts.stop?.();
      this.speaking = false;
    }

    this.cancelled = true; // cancel any in-flight turn
    this.clearFollowUp();
    this.wakeAtMs = Date.now();
    const myTurn = ++this.turnId;
    this.cancelled = false;

    this.emit({
      type: "wake",
      keyword: detection.keyword,
      score: detection.score,
      timestamp: detection.timestamp,
    });

    await this.runTurn(myTurn);
  }

  private isStale(turn: number): boolean {
    return this.cancelled || turn !== this.turnId;
  }

  private async runTurn(turn: number): Promise<void> {
    const metrics: TurnMetrics = { route: "fast" };

    try {
      // Soft ack
      if (this.config.wake.ackEnabled && this.config.wake.ackPhrase) {
        this.emit({ type: "ack", text: this.config.wake.ackPhrase });
        this.setState("speaking");
        this.speaking = true;
        await this.safeSpeak(this.config.wake.ackPhrase);
        this.speaking = false;
      }

      if (this.isStale(turn)) return;

      this.setState("capturing");
      this.emit({ type: "capture_start" });

      const captureStarted = Date.now();
      const capture = this.providers.stt.captureUtterance
        ? await this.providers.stt.captureUtterance({
            maxSec: this.config.stt.maxUtteranceSec,
            silenceMs: this.config.stt.silenceMs,
            sampleRate: this.config.stt.sampleRate,
          })
        : { audioPath: "/tmp/missing-capture.wav", durationMs: 0 };

      this.emit({
        type: "capture_end",
        message: `duration_ms=${capture.durationMs}`,
      });

      if (this.isStale(turn)) return;

      this.setState("transcribing");
      const sttStarted = Date.now();
      const rawResult = await this.providers.stt.transcribe(capture.audioPath);
      metrics.sttMs = Date.now() - sttStarted;

      const transcript = normalizeTranscript(
        rawResult.raw || rawResult.cleaned,
        this.config.postprocess,
      );

      this.emit({
        type: "final_transcript",
        raw: transcript.raw,
        cleaned: transcript.cleaned,
        confidence: transcript.confidence,
        language: transcript.language,
      });

      if (!transcript.cleaned.trim()) {
        this.emit({ type: "error", message: "empty transcript" });
        this.enterFollowUpOrIdle(false);
        return;
      }

      const decision = decideRoute(transcript.cleaned, this.config.router);
      metrics.route = decision.route;
      this.emit({
        type: "route",
        route: decision.route,
        reason: decision.reason,
      });

      this.setState("thinking");
      const llm = pickLlm(this.providers, decision.route);
      const model =
        decision.route === "fast"
          ? this.config.llm.fastModel
          : this.config.llm.complexModel;

      const messages = this.buildMessages(transcript.cleaned);
      const llmStarted = Date.now();
      let dual = await llm.complete({ messages, model });
      metrics.llmMs = Date.now() - llmStarted;

      // Ensure route_used matches decision
      dual = {
        ...dual,
        route_used: decision.route,
        voice_line: dual.voice_line.trim(),
        text_body: dual.text_body.trim(),
      };

      this.pushHistory(transcript.cleaned, dual);

      this.emit({
        type: "text",
        voice_line: dual.voice_line,
        text_body: dual.text_body,
        follow_up: dual.follow_up,
        route: dual.route_used,
      });

      if (this.isStale(turn)) return;

      this.setState("speaking");
      this.speaking = true;
      this.emit({ type: "voice_start", text: dual.voice_line });
      const ttsStarted = Date.now();
      await this.safeSpeak(dual.voice_line);
      metrics.ttsMs = Date.now() - ttsStarted;
      this.speaking = false;
      this.emit({ type: "voice_end" });

      if (this.isStale(turn)) return;

      metrics.wakeToFirstAudioMs = Date.now() - this.wakeAtMs;
      if (this.config.metrics.estimateUsdPerTurn) {
        metrics.estimatedUsd = estimateTurnCostUsd({
          route: dual.route_used,
          inputChars: transcript.cleaned.length,
          outputChars: dual.voice_line.length + dual.text_body.length,
          voiceChars: dual.voice_line.length,
        });
      }

      if (this.config.metrics.enabled) {
        this.emit({ type: "metrics", metrics });
      }

      // captureStarted kept for potential future latency breakdown
      void captureStarted;
      this.enterFollowUpOrIdle(dual.follow_up);
    } catch (err) {
      if (this.isStale(turn)) return;
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ type: "error", message });
      this.setState("error");
      this.enterFollowUpOrIdle(false);
    }
  }

  private async safeSpeak(text: string): Promise<void> {
    if (!text.trim()) return;
    try {
      await this.providers.tts.speak(text);
    } catch (err) {
      const fallback = this.providers.ttsFallback;
      if (!fallback) throw err;
      this.emit({
        type: "error",
        message: `tts primary failed, using fallback: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
      await fallback.speak(text);
    }
  }

  private buildMessages(userText: string): ChatMessage[] {
    const system: ChatMessage = {
      role: "system",
      content: [
        this.config.llm.systemPersona,
        dualResponseSchemaHint(),
      ].join("\n\n"),
    };
    const recent = this.history.slice(-this.config.llm.maxHistoryTurns * 2);
    return [system, ...recent, { role: "user", content: userText }];
  }

  private pushHistory(userText: string, dual: DualResponse): void {
    this.history.push({ role: "user", content: userText });
    this.history.push({
      role: "assistant",
      content: JSON.stringify({
        voice_line: dual.voice_line,
        text_body: dual.text_body,
        follow_up: dual.follow_up,
      }),
    });
    const max = this.config.llm.maxHistoryTurns * 2;
    if (this.history.length > max) {
      this.history = this.history.slice(-max);
    }
  }

  private enterFollowUpOrIdle(followUp: boolean): void {
    this.clearFollowUp();
    if (followUp && this.config.session.followUpWindowMs > 0) {
      this.setState("follow_up");
      // Open-mic follow-up only in live mode (mocks would loop forever).
      if (!this.config.session.dryRun) {
        void this.runFollowUpCapture();
      }
      this.followUpTimer = setTimeout(() => {
        if (this.state === "follow_up") this.setState("idle");
      }, this.config.session.followUpWindowMs);
      return;
    }
    this.setState("idle");
  }

  private async runFollowUpCapture(): Promise<void> {
    const turn = this.turnId;
    const windowMs = this.config.session.followUpWindowMs;
    try {
      if (!this.providers.stt.captureUtterance) return;

      // Race capture against the follow-up window
      const capturePromise = this.providers.stt.captureUtterance({
        maxSec: Math.min(this.config.stt.maxUtteranceSec, windowMs / 1000),
        silenceMs: this.config.stt.silenceMs,
        sampleRate: this.config.stt.sampleRate,
      });

      const timeoutPromise = new Promise<"timeout">((resolve) => {
        setTimeout(() => resolve("timeout"), windowMs);
      });

      const result = await Promise.race([
        capturePromise.then((c) => ({ kind: "capture" as const, c })),
        timeoutPromise.then(() => ({ kind: "timeout" as const })),
      ]);

      if (this.isStale(turn) || this.state !== "follow_up") return;
      if (result.kind === "timeout") return;

      // Only continue if we got meaningful audio
      if (result.c.durationMs < 400) return;

      this.clearFollowUp();
      this.wakeAtMs = Date.now();
      const myTurn = ++this.turnId;
      this.cancelled = false;

      // Reuse turn pipeline from transcribe onward by synthesizing a mini turn
      this.setState("transcribing");
      const sttStarted = Date.now();
      const rawResult = await this.providers.stt.transcribe(result.c.audioPath);
      if (this.isStale(myTurn)) return;

      const transcript = normalizeTranscript(
        rawResult.raw || rawResult.cleaned,
        this.config.postprocess,
      );
      this.emit({
        type: "final_transcript",
        raw: transcript.raw,
        cleaned: transcript.cleaned,
        confidence: transcript.confidence,
        language: transcript.language,
      });

      if (!transcript.cleaned.trim() || transcript.cleaned.length < 2) {
        this.enterFollowUpOrIdle(true);
        return;
      }

      // Kick a full generation path via inject-style internal continue
      await this.continueFromTranscript(myTurn, transcript.cleaned, Date.now() - sttStarted);
    } catch {
      // Follow-up is best-effort; ignore capture errors
    }
  }

  private async continueFromTranscript(
    turn: number,
    cleaned: string,
    sttMs: number,
  ): Promise<void> {
    const metrics: TurnMetrics = { route: "fast", sttMs };
    try {
      const decision = decideRoute(cleaned, this.config.router);
      metrics.route = decision.route;
      this.emit({
        type: "route",
        route: decision.route,
        reason: decision.reason,
      });

      this.setState("thinking");
      const llm = pickLlm(this.providers, decision.route);
      const model =
        decision.route === "fast"
          ? this.config.llm.fastModel
          : this.config.llm.complexModel;

      const messages = this.buildMessages(cleaned);
      const llmStarted = Date.now();
      let dual = await llm.complete({ messages, model });
      metrics.llmMs = Date.now() - llmStarted;
      dual = {
        ...dual,
        route_used: decision.route,
        voice_line: dual.voice_line.trim(),
        text_body: dual.text_body.trim(),
      };
      this.pushHistory(cleaned, dual);
      this.emit({
        type: "text",
        voice_line: dual.voice_line,
        text_body: dual.text_body,
        follow_up: dual.follow_up,
        route: dual.route_used,
      });
      if (this.isStale(turn)) return;

      this.setState("speaking");
      this.speaking = true;
      this.emit({ type: "voice_start", text: dual.voice_line });
      const ttsStarted = Date.now();
      await this.safeSpeak(dual.voice_line);
      metrics.ttsMs = Date.now() - ttsStarted;
      this.speaking = false;
      this.emit({ type: "voice_end" });
      if (this.isStale(turn)) return;

      metrics.wakeToFirstAudioMs = Date.now() - this.wakeAtMs;
      if (this.config.metrics.estimateUsdPerTurn) {
        metrics.estimatedUsd = estimateTurnCostUsd({
          route: dual.route_used,
          inputChars: cleaned.length,
          outputChars: dual.voice_line.length + dual.text_body.length,
          voiceChars: dual.voice_line.length,
        });
      }
      if (this.config.metrics.enabled) {
        this.emit({ type: "metrics", metrics });
      }
      this.enterFollowUpOrIdle(dual.follow_up);
    } catch (err) {
      if (this.isStale(turn)) return;
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ type: "error", message });
      this.setState("error");
      this.enterFollowUpOrIdle(false);
    }
  }
}

/** Re-export for tests that parse LLM strings */
export { parseDualResponse };
