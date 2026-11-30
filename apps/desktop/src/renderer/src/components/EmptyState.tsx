import type { ReactNode } from 'react';
import mark from '../assets/pulse-mark.svg';

export interface Upcoming {
  readonly what: string;
  readonly phase: string;
}

export function EmptyState({
  title,
  line,
  upcoming,
  children,
}: {
  title: string;
  line: string;
  upcoming: readonly Upcoming[];
  children?: ReactNode;
}) {
  return (
    <section className={children ? 'empty with-tools' : 'empty'}>
      <img className="empty-mark" src={mark} alt="" />
      <h1>{title}</h1>
      <p className="muted">{line}</p>
      {children}
      <ul className="upcoming">
        {upcoming.map((u) => (
          <li key={u.what}>
            <span>{u.what}</span>
            <span className="tag">{u.phase}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
