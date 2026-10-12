import { useEffect, useState } from 'react';

export interface ViewportSize {
  w: number;
  h: number;
}

const read = (): ViewportSize => ({ w: window.innerWidth, h: window.innerHeight });

/** The window's inner size in CSS px; re-renders on resize (and on entering/leaving fullscreen). */
export function useViewportSize(): ViewportSize {
  const [size, setSize] = useState(read);
  useEffect(() => {
    const onResize = () => setSize((prev) => {
      const next = read();
      return next.w === prev.w && next.h === prev.h ? prev : next;
    });
    window.addEventListener('resize', onResize);
    onResize(); // the size may have changed between render and effect
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}
