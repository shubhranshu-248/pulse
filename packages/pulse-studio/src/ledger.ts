import { z } from 'zod';
import type { Platform } from './platform';

/**
 * Licence ledger (CLAUDE.md Section 9 + 11, ADR-004, ADR-013). The file
 * claude-outputs/channel/licence-ledger.json is the source of truth; the app reads it read-only.
 * Nothing leaves the PC unless the track's entry allows that platform (R4, O8).
 * Not legal advice: the rules are deliberately conservative (R10).
 */
export const LEDGER_SCHEMA_VERSION = 1;

export const ALLOWED_SOURCES = [
  'NCS',
  'YouTube Audio Library',
  'Pixabay Music',
  'Free Music Archive',
] as const;
export type MusicSource = (typeof ALLOWED_SOURCES)[number];

export const LedgerEntrySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  artist: z.string().min(1),
  source: z.string(),
  sourceUrl: z.string(),
  licence: z.string(),
  licenceUrl: z.string(),
  /** Exact credit text required by the licence - copied verbatim into the description. */
  attribution: z.string(),
  platforms: z.object({ youtube: z.boolean(), shorts: z.boolean(), instagram: z.boolean() }),
  monetisable: z.boolean(),
  evidenceUrl: z.string(),
  /** YYYY-MM-DD - when the licence page was last checked. */
  checkedAt: z.string(),
  notes: z.string(),
});
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;

export const LedgerSchema = z.object({
  schemaVersion: z.literal(LEDGER_SCHEMA_VERSION),
  tracks: z.array(LedgerEntrySchema),
});
export type Ledger = z.infer<typeof LedgerSchema>;

export function parseLedger(json: string): Ledger {
  const r = LedgerSchema.safeParse(JSON.parse(json));
  if (!r.success) throw new Error(`licence-ledger.json is invalid: ${z.prettifyError(r.error)}`);
  const ids = new Set<string>();
  for (const t of r.data.tracks) {
    if (ids.has(t.id)) throw new Error(`licence-ledger.json: duplicate id "${t.id}"`);
    ids.add(t.id);
  }
  return r.data;
}

export interface LedgerCheck {
  /** May this track leave the PC for this platform? */
  allowed: boolean;
  /** Reasons it is blocked (empty when allowed). */
  blocked: string[];
  /** Not blocking, but worth a look (stale check date, not monetisable). */
  warnings: string[];
}

const isHttps = (u: string): boolean => /^https:\/\/[^\s]+\.[^\s]+/.test(u.trim());
const isDate = (d: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));

/** Creative Commons licence parts, e.g. "CC BY-NC-SA 4.0" -> { by, nc, sa }. */
export function ccParts(licence: string): {
  cc: boolean;
  by: boolean;
  nc: boolean;
  nd: boolean;
  sa: boolean;
  zero: boolean;
} {
  const l = licence.toUpperCase().replace(/[_\s]+/g, ' ');
  const cc = /\bCC(\b|0\b)|CREATIVE COMMONS/.test(l);
  return {
    cc,
    zero: cc && (/\bCC0\b|CC ZERO|PUBLIC DOMAIN/.test(l) || /\bCC 0\b/.test(l)),
    by: cc && /\bBY\b/.test(l),
    nc: cc && /\bNC\b|NONCOMMERCIAL|NON-COMMERCIAL/.test(l),
    nd: cc && /\bND\b|NODERIV|NO DERIV/.test(l),
    sa: cc && /\bSA\b|SHAREALIKE|SHARE ALIKE/.test(l),
  };
}

/** True when the licence needs a credit line (NCS always; CC BY*; anything saying so). */
export function needsAttribution(e: Pick<LedgerEntry, 'source' | 'licence'>): boolean {
  const p = ccParts(e.licence);
  return e.source === 'NCS' || p.by || /attribution required/i.test(e.licence);
}

/** Problems with the entry itself, whatever the platform. */
export function entryProblems(e: LedgerEntry): string[] {
  const out: string[] = [];
  const lic = e.licence.trim();
  if (/^example/i.test(e.id) || /\bEXAMPLE\b/.test(e.title)) out.push('example entry - not a real track');
  if (!lic || /^(unknown|\?|tbd|n\/a|exact licence name)$/i.test(lic)) out.push('unknown licence');
  if (!(ALLOWED_SOURCES as readonly string[]).includes(e.source))
    out.push(`source "${e.source}" is not an allowed library (${ALLOWED_SOURCES.join(', ')})`);
  if (!isHttps(e.evidenceUrl)) out.push('no evidence URL (https page that shows the licence)');
  if (!isHttps(e.sourceUrl)) out.push('no source URL');
  if (!isDate(e.checkedAt)) out.push('checkedAt is not a YYYY-MM-DD date');
  const p = ccParts(lic);
  if (p.cc && !p.zero && !p.by) out.push('Creative Commons licence without a recognisable type');
  if (p.nd) out.push('CC ND (no derivatives) - a synced video is an adaptation (ADR-013)');
  if (p.sa) out.push('CC SA (share-alike) - our video would have to carry the same licence (ADR-013)');
  if (p.nc && e.monetisable) out.push('CC NC (non-commercial) cannot be monetisable');
  if (needsAttribution(e) && e.attribution.trim().length < 3) out.push('attribution text is required');
  return out;
}

/**
 * May this track go to this platform? Unknown licence = blocked; platform not allowed = blocked
 * (Section 11). `today` is injectable for tests.
 */
export function checkExport(e: LedgerEntry, platform: Platform, today = new Date()): LedgerCheck {
  const blocked = entryProblems(e);
  if (!e.platforms[platform]) blocked.push(`platform "${platform}" is not allowed for this track`);
  if (platform === 'instagram' && e.source === 'NCS')
    blocked.push('NCS is not automatically cleared for Instagram (Section 11)');
  const warnings: string[] = [];
  if (!e.monetisable) warnings.push('not monetisable');
  if (isDate(e.checkedAt)) {
    const ageDays = (today.getTime() - Date.parse(`${e.checkedAt}T00:00:00Z`)) / 86_400_000;
    if (ageDays > 365) warnings.push(`licence last checked ${Math.floor(ageDays)} days ago - check again`);
    if (ageDays < -1) blocked.push('checkedAt is in the future');
  }
  return { allowed: blocked.length === 0, blocked, warnings };
}

export function findEntry(ledger: Ledger, id: string | null | undefined): LedgerEntry | null {
  if (!id) return null;
  return ledger.tracks.find((t) => t.id === id) ?? null;
}

/** Throws a readable error when the export is not allowed (used before any encode that leaves the PC). */
export function assertExport(ledger: Ledger, id: string | null | undefined, platform: Platform): LedgerEntry {
  const e = findEntry(ledger, id);
  if (!e) throw new Error(`no licence-ledger entry "${id ?? ''}" - export blocked (R4)`);
  const c = checkExport(e, platform);
  if (!c.allowed) throw new Error(`"${e.title}" blocked for ${platform}: ${c.blocked.join('; ')}`);
  return e;
}

/** Differences between the app's copy and the source of truth (the app flags any difference). */
export function diffLedger(truth: Ledger, copy: Ledger): string[] {
  const out: string[] = [];
  const byId = new Map(copy.tracks.map((t) => [t.id, t]));
  for (const t of truth.tracks) {
    const c = byId.get(t.id);
    if (!c) out.push(`${t.id}: missing from the copy`);
    else if (JSON.stringify(c) !== JSON.stringify(t)) out.push(`${t.id}: differs`);
    byId.delete(t.id);
  }
  for (const id of byId.keys()) out.push(`${id}: not in the source of truth`);
  return out;
}
