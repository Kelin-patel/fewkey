/** Sample/status plumbing shared by every PointerSource implementation. */
import { Emitter } from '../core/emitter.ts';
import type { ChannelKind, PointerSample, PointerSource, SourceStatus } from '../core/types.ts';

export abstract class BaseSource implements PointerSource {
  abstract readonly kind: ChannelKind;

  private readonly samples = new Emitter<PointerSample>();
  private readonly statuses = new Emitter<{ status: SourceStatus; detail?: string }>();
  private currentStatus: SourceStatus = 'idle';
  private statusDetail: string | undefined;
  private last: PointerSample | null = null;

  abstract start(): Promise<void>;
  abstract stop(): void;
  abstract applyOffset(dx: number, dy: number): void;
  abstract info(): Record<string, unknown>;

  status(): SourceStatus {
    return this.currentStatus;
  }

  /** Human-readable reason for the current status (set for 'error', sometimes for 'lost'). */
  statusMessage(): string | undefined {
    return this.statusDetail;
  }

  subscribe(cb: (s: PointerSample) => void): () => void {
    return this.samples.on(cb);
  }

  onStatus(cb: (status: SourceStatus, detail?: string) => void): () => void {
    return this.statuses.on(({ status, detail }) => cb(status, detail));
  }

  latest(): PointerSample | null {
    return this.last;
  }

  protected emitSample(s: PointerSample): void {
    this.last = s;
    this.samples.emit(s);
  }

  /** Change status; listeners are only notified on an actual change (status or detail). */
  protected setStatus(status: SourceStatus, detail?: string): void {
    if (status === this.currentStatus && detail === this.statusDetail) return;
    this.currentStatus = status;
    this.statusDetail = detail;
    if (status === 'error') console.error(`[${this.kind}] ${detail ?? 'error'}`);
    this.statuses.emit({ status, detail });
  }

  protected clearLatest(): void {
    this.last = null;
  }
}
