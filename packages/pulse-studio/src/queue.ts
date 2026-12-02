import { z } from 'zod';
import { CHANNEL_SCENES } from './director';

/**
 * Batch queue (8.3, ADR-013): queue.json lives in the render folder. Status is saved after every
 * output, so a crash resumes at the first unfinished output (or mix segment).
 */
export const QUEUE_SCHEMA_VERSION = 1;

export const JOB_OUTPUTS = ['main', 'short', 'thumbnail', 'description'] as const;
export type JobOutput = (typeof JOB_OUTPUTS)[number];
export const STATUSES = ['pending', 'running', 'done', 'failed', 'blocked'] as const;
export type Status = (typeof STATUSES)[number];

const sceneEnum = z.enum(CHANNEL_SCENES);

export const ChoiceSchema = z.object({
  /** Which proposal the owner picked (A/B/C), or a hand-made treatment. */
  proposal: z.enum(['A', 'B', 'C']),
  scene: sceneEnum,
  seed: z.number().int().nonnegative(),
  profile: z.enum(['steady', 'restrained', 'bold']),
});
export type Choice = z.infer<typeof ChoiceSchema>;

export const OutputStateSchema = z.object({
  status: z.enum(STATUSES),
  file: z.string().nullable(),
  sha256: z.string().nullable(),
  error: z.string().nullable(),
  /** Mix only: finished segment files, in order. */
  segments: z.array(z.string()).optional(),
  updatedAt: z.string().nullable(),
});
export type OutputState = z.infer<typeof OutputStateSchema>;

export const SongJobSchema = z.object({
  kind: z.literal('song'),
  id: z.string().regex(/^[\w.-]{1,60}$/),
  /** Absolute path of the song file on the PC. */
  song: z.string().min(1),
  ledgerId: z.string().min(1),
  choice: ChoiceSchema.nullable(),
  outputs: z.array(z.enum(JOB_OUTPUTS)).min(1),
  state: z.record(z.string(), OutputStateSchema),
});
export type SongJob = z.infer<typeof SongJobSchema>;

export const MixJobSchema = z.object({
  kind: z.literal('mix'),
  id: z.string().regex(/^[\w.-]{1,60}$/),
  tracks: z
    .array(z.object({ song: z.string().min(1), ledgerId: z.string().min(1) }))
    .min(10)
    .max(15),
  crossfadeSec: z.number().min(2).max(12),
  scenes: z.array(sceneEnum).min(1),
  state: z.record(z.string(), OutputStateSchema),
});
export type MixJob = z.infer<typeof MixJobSchema>;

export const QueueSchema = z.object({
  schemaVersion: z.literal(QUEUE_SCHEMA_VERSION),
  /** Render size + quality for main videos (Shorts are always 2160x3840). */
  width: z.number().int().positive().default(3840),
  height: z.number().int().positive().default(2160),
  fps: z.number().int().positive().default(60),
  supersamples: z.number().int().positive().default(8),
  /** Short size (9:16). Only test runs change it. */
  shortWidth: z.number().int().positive().default(2160),
  shortHeight: z.number().int().positive().default(3840),
  codec: z.enum(['hevc', 'av1', 'auto']).default('auto'),
  /** Scenes the owner approved for the channel; the director proposes only these. */
  scenes: z.array(sceneEnum).min(1).default(['DRIFT']),
  /** Scenes of the latest published videos, newest first (rotation for variety). */
  recent: z.array(z.string()).default([]),
  jobs: z.array(z.discriminatedUnion('kind', [SongJobSchema, MixJobSchema])),
});
export type Queue = z.infer<typeof QueueSchema>;
export type Job = Queue['jobs'][number];

export function parseQueue(json: string): Queue {
  const r = QueueSchema.safeParse(JSON.parse(json));
  if (!r.success) throw new Error(`queue.json is invalid: ${z.prettifyError(r.error)}`);
  const ids = new Set<string>();
  for (const j of r.data.jobs) {
    if (ids.has(j.id)) throw new Error(`queue.json: duplicate job id "${j.id}"`);
    ids.add(j.id);
  }
  return r.data;
}

export const emptyState = (): OutputState => ({
  status: 'pending',
  file: null,
  sha256: null,
  error: null,
  updatedAt: null,
});

/** The outputs a job produces, in render order (the thumbnail needs the main master). */
export function jobOutputs(j: Job): string[] {
  if (j.kind === 'mix') return ['mix', 'description'];
  const order: JobOutput[] = ['main', 'thumbnail', 'description', 'short'];
  return order.filter((o) => j.outputs.includes(o));
}

export function outputState(j: Job, out: string): OutputState {
  return j.state[out] ?? emptyState();
}

/** Return a new queue with one output's state replaced (pure - the caller persists it). */
export function setState(
  q: Queue,
  jobId: string,
  out: string,
  patch: Partial<OutputState>,
  now = new Date(),
): Queue {
  return {
    ...q,
    jobs: q.jobs.map((j) =>
      j.id !== jobId
        ? j
        : {
            ...j,
            state: { ...j.state, [out]: { ...outputState(j, out), ...patch, updatedAt: now.toISOString() } },
          },
    ),
  } as Queue;
}

export interface WorkItem {
  job: Job;
  output: string;
}

/**
 * What to do next. A 'running' output means the app crashed mid-way: it is redone (its partial
 * file is overwritten). Song jobs without a chosen treatment are skipped (owner curates first).
 */
export function nextWork(q: Queue): WorkItem | null {
  for (const job of q.jobs) {
    if (job.kind === 'song' && !job.choice) continue;
    for (const output of jobOutputs(job)) {
      const s = outputState(job, output).status;
      if (s === 'pending' || s === 'running') {
        // The thumbnail is cut from the main master; skip it while main is not done.
        if (output === 'thumbnail' && outputState(job, 'main').status !== 'done') continue;
        return { job, output };
      }
    }
  }
  return null;
}

export function summary(q: Queue): Record<Status, number> {
  const c: Record<Status, number> = { pending: 0, running: 0, done: 0, failed: 0, blocked: 0 };
  for (const j of q.jobs) for (const o of jobOutputs(j)) c[outputState(j, o).status]++;
  return c;
}

/** Reset failed outputs to pending (a manual retry). */
export function retryFailed(q: Queue): Queue {
  return {
    ...q,
    jobs: q.jobs.map((j) => ({
      ...j,
      state: Object.fromEntries(
        Object.entries(j.state).map(([k, v]) => [
          k,
          v.status === 'failed' ? { ...v, status: 'pending' as const, error: null } : v,
        ]),
      ),
    })),
  } as Queue;
}
