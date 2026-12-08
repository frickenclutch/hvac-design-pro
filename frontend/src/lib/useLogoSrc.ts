import { useEffect, useState } from 'react';
import { useA11y } from '../components/accessibility/A11yProvider';
import { usePreferencesStore } from '../stores/usePreferencesStore';
import { isAnimatedLogoKey, loadLogoPixels } from './logoPixels';

// First frames of animated logos, per logo key, for the session.
const stills = new Map<string, string>();

/** The `src` to give a tenant logo's <img>. An animated (GIF) logo loops
 *  forever and CSS cannot pause it, so for a member who has motion reduced —
 *  the OS setting, the Accessibility panel, or Animations switched off — this
 *  swaps in a still of its first frame. Everyone else gets `url` unchanged.
 *  Until the still is ready (one image load) the original is shown. */
export function useLogoSrc(url: string | null, logoKey: string | null | undefined): string | null {
  const { reducedMotion } = useA11y();
  const animationsEnabled = usePreferencesStore((s) => s.animationsEnabled);
  const wantStill = !!url && !!logoKey && isAnimatedLogoKey(logoKey) && (reducedMotion || !animationsEnabled);
  const [, setLoaded] = useState(0);

  useEffect(() => {
    if (!wantStill || !url || !logoKey || stills.has(logoKey)) return;
    let cancelled = false;
    void loadLogoPixels(url).then((px) => {
      if (!px) return;
      stills.set(logoKey, px.dataUrl);
      if (!cancelled) setLoaded((n) => n + 1);
    });
    return () => { cancelled = true; };
  }, [wantStill, url, logoKey]);

  return wantStill && logoKey ? stills.get(logoKey) ?? url : url;
}
