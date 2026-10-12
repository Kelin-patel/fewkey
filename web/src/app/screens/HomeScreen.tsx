import { ServerStatusPill } from '../components/ServerStatusPill.tsx';
import { routeHref, type Route } from '../router.ts';
import { useSettings } from '../useSettings.ts';

interface Destination {
  route: Route;
  title: string;
  text: string;
}

const DESTINATIONS: readonly Destination[] = [
  { route: 'study', title: 'Run study', text: 'Participant setup, calibration, trials and NASA-TLX, with logging.' },
  { route: 'free', title: 'Free typing', text: 'Type anything with any channel, keyboard and decoder.' },
  { route: 'check', title: 'Channel check', text: 'Camera preview, calibration, accuracy check and a cursor sandbox.' },
  { route: 'settings', title: 'Settings', text: 'Display size, viewing distance, sound, cursor, dwell, decoder timeout.' },
  { route: 'data', title: 'Data', text: 'Export local session logs and browse the logs saved on the server.' },
];

export function HomeScreen() {
  const settings = useSettings();
  return (
    <main className="fk-page fk-home">
      <header className="fk-home__head">
        <div>
          <h1 className="fk-home__title">FewKey</h1>
          <p className="fk-home__lead">
            Hands-free text entry with a few large dwell keys. Point with the mouse, your head or your gaze at 3, 5 or 8
            letter-group keys; an n-gram or a large-language-model decoder turns the key sequence into words.
          </p>
        </div>
        <ServerStatusPill />
      </header>

      {!settings.displayCalibrated && (
        <p className="fk-notice" role="note">
          The display size is not calibrated, so visual angles assume a 15.6-inch 1080p screen viewed from 60 cm.{' '}
          <a href={routeHref('settings')}>Calibrate it in Settings</a> before running participants.
        </p>
      )}

      <nav className="fk-home__grid" aria-label="Main">
        {DESTINATIONS.map((d, i) => (
          <a key={d.route} className={i === 0 ? 'fk-tile fk-tile--primary' : 'fk-tile'} href={routeHref(d.route)}>
            <span className="fk-tile__title">{d.title}</span>
            <span className="fk-tile__text">{d.text}</span>
          </a>
        ))}
      </nav>

      {import.meta.env.DEV && (
        <p className="fk-muted fk-home__dev">
          Development: <a href={routeHref('playground')}>dwell keyboard playground</a> (mouse, fake decoder).
        </p>
      )}
    </main>
  );
}
