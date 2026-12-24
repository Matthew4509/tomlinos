// The desktop's background jobs: work that goes on outside any one window's own controls, such as an upload, a
// download being made, an Extract all or an AI answer still being written. Each says what it is and how far it has
// got, so the Task Manager can list them, and a job that can be stopped gives the Stop to call.
import { Bus } from '../core/bus.ts';

export interface JobInfo {
  readonly id: number;
  /** What the job is, in words ("Uploading", "Extracting photos.zip"). */
  readonly name: string;
  /** What it is on now, in words ("3 of 20: photo.jpg"); '' when there is nothing more to say. */
  readonly detail: string;
  /** How far it has got, 0 to 1, or null when that is not known. */
  readonly fraction: number | null;
  /** True once Stop was asked for (from the Task Manager or the job's own button) and the job is winding down. */
  readonly stopping: boolean;
  /** Whether the job can be stopped. */
  readonly canStop: boolean;
}

export interface JobHandle {
  readonly id: number;
  /** Says what the job is on now, and how far it has got (0 to 1; null or left out: not known). */
  update(detail: string, fraction?: number | null): void;
  /** Marks the job as stopping (its own Stop was pressed), so the list says so. */
  stopping(): void;
  /** The job has finished, been stopped or failed: it leaves the list. */
  end(): void;
}

interface Running {
  id: number;
  name: string;
  detail: string;
  fraction: number | null;
  stopping: boolean;
  stop?: () => void;
}

export class JobList {
  /** Told whenever a job starts, moves on, is stopped or ends. */
  readonly changed = new Bus<void>();
  private running = new Map<number, Running>();
  private next = 1;

  /** Starts listing a job. `stop`, where the job can be stopped: what its own Stop button does. */
  start(name: string, options: { stop?: () => void; detail?: string } = {}): JobHandle {
    const job: Running = { id: this.next++, name, detail: options.detail ?? '', fraction: null, stopping: false, stop: options.stop };
    this.running.set(job.id, job);
    this.changed.emit();
    const here = () => this.running.get(job.id) === job;
    return {
      id: job.id,
      update: (detail, fraction = null) => {
        if (!here()) return;
        const f = typeof fraction === 'number' && Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : null;
        if (detail === job.detail && f === job.fraction) return;
        job.detail = detail;
        job.fraction = f;
        this.changed.emit();
      },
      stopping: () => {
        if (!here() || job.stopping) return;
        job.stopping = true;
        this.changed.emit();
      },
      end: () => {
        if (!here()) return;
        this.running.delete(job.id);
        this.changed.emit();
      },
    };
  }

  /** The running jobs, oldest first. */
  list(): JobInfo[] {
    return [...this.running.values()].map(j => ({ id: j.id, name: j.name, detail: j.detail, fraction: j.fraction, stopping: j.stopping, canStop: !!j.stop }));
  }

  /** Stops a job, where it can be stopped. False when it cannot be, or is no longer running. */
  stop(id: number): boolean {
    const job = this.running.get(id);
    if (!job?.stop) return false;
    if (!job.stopping) {
      job.stopping = true;
      this.changed.emit();
    }
    job.stop();
    return true;
  }
}
