/** pulse-render (ADR-010): raw-WebGPU render core, post chain, tiers, clocks, read-back, flash check. */
export const RENDER_VERSION = '0.3.0';
export * from './tiers';
export * from './clock';
export * from './jitter';
export * from './bluenoise';
export * from './prng';
export * from './color';
export * from './flash';
export * from './frame-stats';
export * from './core';
export * from './gpu-timer';
export * from './studio';
