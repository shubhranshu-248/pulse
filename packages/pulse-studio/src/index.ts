/** pulse-studio - art director, render manifest, job queue, exporters, licence ledger (P4/P5). */
export const STUDIO_VERSION = '0.1.0';
export type Platform = 'youtube' | 'shorts' | 'instagram';
export const OUTPUT_KINDS = ['main', 'short', 'thumbnail', 'description', 'mix'] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];
