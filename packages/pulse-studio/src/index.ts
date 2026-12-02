/** pulse-studio - render manifest, encoders, sync + banding verification (P4); art director, ledger, queue (P5). */
export const STUDIO_VERSION = '0.2.0';
export type Platform = 'youtube' | 'shorts' | 'instagram';
export const OUTPUT_KINDS = ['main', 'short', 'thumbnail', 'description', 'mix'] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];
export * from './manifest';
export * from './encoders';
export * from './sync';
export * from './banding';
export * from './pack';
