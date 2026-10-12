import type { ReactNode } from 'react';
import { routeHref } from '../router.ts';

export interface PageProps {
  title: string;
  /** Right-aligned header content (e.g. the server status pill). */
  aside?: ReactNode;
  children: ReactNode;
}

/** Standard screen frame: a back-to-home link, the title and a centred content column. */
export function Page({ title, aside, children }: PageProps) {
  return (
    <main className="fk-page">
      <header className="fk-page__head">
        <a className="fk-page__back" href={routeHref('home')}>
          ← Home
        </a>
        <h1 className="fk-page__title">{title}</h1>
        {aside && <div className="fk-page__aside">{aside}</div>}
      </header>
      {children}
    </main>
  );
}
