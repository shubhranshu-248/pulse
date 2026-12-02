import { z } from 'zod';

/** render.manifest.json (CLAUDE.md Section 9, R19). Bump on any breaking change. */
export const MANIFEST_SCHEMA_VERSION = 1;

export const CODECS = ['hevc', 'av1'] as const;
export type Codec = (typeof CODECS)[number];

export const ManifestOutputSchema = z.object({
  kind: z.enum(['main', 'short', 'thumbnail', 'description', 'mix', 'sync-test']),
  file: z.string(),
  encoder: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  renderSec: z.number().nonnegative(),
});

export const RenderManifestSchema = z
  .object({
    schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
    id: z.string().min(1),
    /** sha256 of the original audio file (the bytes that are muxed). */
    songHash: z.string().regex(/^[0-9a-f]{64}$/),
    songFile: z.string(),
    /** Licence-ledger id. null only for local test renders (test: true) - P5 enforces the ledger. */
    ledgerId: z.string().nullable(),
    test: z.boolean(),
    scene: z.string(),
    preset: z.string(),
    seed: z.number().int().nonnegative(),
    /** Modulation matrix snapshot (P6); empty until the matrix exists. */
    matrix: z.array(z.unknown()),
    resolution: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
    fps: z.number().int().positive(),
    codec: z.enum(CODECS),
    bitDepth: z.literal(10),
    /** Target video bitrate in kbit/s. */
    bitrate: z.number().int().positive(),
    /** Temporal sub-frames per frame (motion blur + anti-aliasing). */
    supersamples: z.number().int().positive(),
    shutter: z.number().min(0).max(1),
    engineVersion: z.string(),
    renderVersion: z.string(),
    pulseCommit: z.string(),
    createdAt: z.string(),
    outputs: z.array(ManifestOutputSchema),
    /** P5 (optional, schema stays 1): what this render is, so it re-renders exactly (R19). */
    kind: z.enum(['main', 'short', 'mix']).optional(),
    /** Excerpt renders (Shorts): song time of frame 0, end, and the discarded warm-up. */
    window: z
      .object({
        start: z.number().nonnegative(),
        end: z.number().positive(),
        prerollSec: z.number().nonnegative(),
      })
      .optional(),
    /** The curated art-director treatment (intensity spans are stored, not re-derived). */
    treatment: z
      .object({
        proposal: z.enum(['A', 'B', 'C']),
        profile: z.string(),
        spans: z.array(z.object({ start: z.number(), end: z.number(), level: z.number() })),
        fadeOutSec: z.number().nonnegative(),
      })
      .optional(),
    /** Mix renders: one entry per track segment. */
    mix: z
      .object({
        crossfadeSec: z.number().positive(),
        audioHash: z.string().regex(/^[0-9a-f]{64}$/),
        segments: z.array(
          z.object({
            ledgerId: z.string(),
            songHash: z.string().regex(/^[0-9a-f]{64}$/),
            trackStart: z.number().nonnegative(),
            frameStart: z.number().int().nonnegative(),
            frameEnd: z.number().int().positive(),
            scene: z.string(),
            seed: z.number().int().nonnegative(),
          }),
        ),
      })
      .optional(),
  })
  .refine((m) => m.scene !== 'XRAY' || m.test, {
    message: 'X-RAY is never on the channel (8.2)',
    path: ['scene'],
  })
  .refine((m) => m.test || m.ledgerId !== null, {
    message: 'a non-test render needs a ledgerId (R4)',
    path: ['ledgerId'],
  });

export type RenderManifest = z.infer<typeof RenderManifestSchema>;
export type ManifestOutput = z.infer<typeof ManifestOutputSchema>;

export interface ManifestInput {
  songHash: string;
  songFile: string;
  ledgerId: string | null;
  test: boolean;
  scene: string;
  preset?: string;
  seed: number;
  width: number;
  height: number;
  fps: number;
  codec: Codec;
  supersamples: number;
  shutter?: number;
  engineVersion: string;
  renderVersion: string;
  pulseCommit: string;
  now?: Date;
  kind?: RenderManifest['kind'];
  window?: RenderManifest['window'];
  treatment?: RenderManifest['treatment'];
  mix?: RenderManifest['mix'];
}

/**
 * Bitrate (kbit/s) for the channel master: generous, so YouTube's re-encode starts from a clean
 * source (O5). 4K60 HEVC 10-bit ~ 120 Mbit/s, AV1 ~ 30 % less; scaled by pixel rate.
 */
export function masterBitrate(width: number, height: number, fps: number, codec: Codec): number {
  const ref = 3840 * 2160 * 60;
  const base = codec === 'hevc' ? 120_000 : 85_000;
  return Math.max(8_000, Math.round((base * (width * height * fps)) / ref / 1000) * 1000);
}

/** The manifest id is stable for the same inputs (song + look + format), so a re-render is recognisable. */
export function manifestId(
  i: Pick<ManifestInput, 'songHash' | 'scene' | 'seed' | 'width' | 'height' | 'fps' | 'codec' | 'kind'>,
): string {
  const k = i.kind && i.kind !== 'main' ? `${i.kind}-` : '';
  return `${k}${i.songHash.slice(0, 12)}-${i.scene.toLowerCase()}-s${i.seed}-${i.height}p${i.fps}-${i.codec}`;
}

export function createManifest(i: ManifestInput): RenderManifest {
  return RenderManifestSchema.parse({
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    id: manifestId(i),
    songHash: i.songHash,
    songFile: i.songFile,
    ledgerId: i.ledgerId,
    test: i.test,
    scene: i.scene,
    preset: i.preset ?? 'default',
    seed: i.seed,
    matrix: [],
    resolution: { width: i.width, height: i.height },
    fps: i.fps,
    codec: i.codec,
    bitDepth: 10,
    bitrate: masterBitrate(i.width, i.height, i.fps, i.codec),
    supersamples: i.supersamples,
    shutter: i.shutter ?? 0.5,
    engineVersion: i.engineVersion,
    renderVersion: i.renderVersion,
    pulseCommit: i.pulseCommit,
    createdAt: (i.now ?? new Date()).toISOString(),
    outputs: [],
    ...(i.kind ? { kind: i.kind } : {}),
    ...(i.window ? { window: i.window } : {}),
    ...(i.treatment ? { treatment: i.treatment } : {}),
    ...(i.mix ? { mix: i.mix } : {}),
  });
}

/** Two manifests describe the same frames if everything but time, commit and outputs matches (R19). */
export function sameRender(a: RenderManifest, b: RenderManifest): boolean {
  const strip = (m: RenderManifest) =>
    JSON.stringify({ ...m, createdAt: null, outputs: null, pulseCommit: null });
  return strip(a) === strip(b);
}

export function parseManifest(json: string): RenderManifest {
  return RenderManifestSchema.parse(JSON.parse(json));
}

/** sha256 hex of bytes (WebCrypto - works in Node 20+, Electron main and renderer). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
