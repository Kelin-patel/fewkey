/**
 * Application shell: hash routing between the screens, and app-wide effects (settings sync
 * across tabs, sound volume, unlocking WebAudio on the first user gesture).
 */
import { lazy, Suspense, useEffect } from 'react';
import { sounds } from '../dwell/sounds.ts';
import { StudyRunner } from '../study/StudyRunner.tsx';
import { ChannelCheckScreen } from './check/ChannelCheckScreen.tsx';
import { Page } from './components/Page.tsx';
import { DataScreen } from './data/DataScreen.tsx';
import { FreeTypingScreen } from './free/FreeTypingScreen.tsx';
import { routeHref, useHashRoute, type Route } from './router.ts';
import { HomeScreen } from './screens/HomeScreen.tsx';
import { SettingsScreen } from './settings/SettingsScreen.tsx';
import { useCrossTabSettingsSync, useSettings } from './useSettings.ts';
import './app.css';

// The dev playground is code-split and only exists in development builds.
const Playground = import.meta.env.DEV
  ? lazy(() => import('../dev/Playground.tsx').then((m) => ({ default: m.Playground })))
  : null;

const TITLES: Record<Route, string> = {
  home: 'FewKey',
  study: 'Study · FewKey',
  free: 'Free typing · FewKey',
  check: 'Channel check · FewKey',
  settings: 'Settings · FewKey',
  data: 'Data · FewKey',
  playground: 'Playground · FewKey',
};

function NotFound() {
  return (
    <Page title="Page not found">
      <p>
        There is no screen at <code>{window.location.hash}</code>. <a href={routeHref('home')}>Go home</a>.
      </p>
    </Page>
  );
}

function Screen({ route }: { route: Route | null }) {
  switch (route) {
    case 'home':
      return <HomeScreen />;
    case 'study':
      return <StudyRunner />;
    case 'free':
      return <FreeTypingScreen />;
    case 'check':
      return <ChannelCheckScreen />;
    case 'settings':
      return <SettingsScreen />;
    case 'data':
      return <DataScreen />;
    case 'playground':
      return Playground ? (
        <Suspense fallback={null}>
          <Playground />
        </Suspense>
      ) : (
        <NotFound />
      );
    case null:
      return <NotFound />;
  }
}

export function App() {
  const route = useHashRoute();
  const settings = useSettings();
  useCrossTabSettingsSync();

  // The shared player follows the volume setting; on/off is passed to each keyboard.
  useEffect(() => {
    sounds.setVolume(settings.sound.volume);
  }, [settings.sound.volume]);

  // Browsers keep WebAudio suspended until a user gesture; any click or key press unlocks it,
  // so dwell selections can click later without one.
  useEffect(() => {
    const unlock = () => sounds.unlock();
    window.addEventListener('pointerdown', unlock, { once: true, capture: true });
    window.addEventListener('keydown', unlock, { once: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', unlock, { capture: true });
      window.removeEventListener('keydown', unlock, { capture: true });
    };
  }, []);

  useEffect(() => {
    document.title = route ? TITLES[route] : 'FewKey';
  }, [route]);

  // A new screen starts at the top. (Block body: scrollTo returns a Promise in current Chrome,
  // and an effect may only return a cleanup function.)
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route]);

  return <Screen route={route} />;
}
