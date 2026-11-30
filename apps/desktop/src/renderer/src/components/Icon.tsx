const PATHS = {
  check: 'm3 8.5 3 3 7-7',
  alert: 'M8 2 14.5 13.5h-13zM8 6.5v3M8 11.6v.1',
  cpu: 'M4 4h8v8H4zM6 1.5V4M10 1.5V4M6 12v2.5M10 12v2.5M1.5 6H4M1.5 10H4M12 6h2.5M12 10h2.5',
  film: 'M2 3h12v10H2zM2 6h12M2 10h12M5 3v10M11 3v10',
  wave: 'M1.5 8h2l1.5-4 2 8 2-10 2 9 1.5-3h2',
  eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM6 8a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg className={`ico ${className ?? ''}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
