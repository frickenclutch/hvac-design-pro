// Read a public logo image into pixels (a PNG data URL of its first frame).
// Shared by the PDF report stamp (jsPDF needs a data URL) and by the still
// version of an animated logo shown to members who have motion reduced.

export interface LogoPixels {
  dataUrl: string;
  /** width / height */
  aspect: number;
}

/** Load via a CORS-enabled <img> + canvas. Resolves null on any failure
 *  (offline, blocked, bad image) — a logo must never be able to break the
 *  thing that wanted it. For an animated GIF this captures the first frame. */
export function loadLogoPixels(url: string): Promise<LogoPixels | null> {
  return new Promise((resolve) => {
    const done = (v: LogoPixels | null) => resolve(v);
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const timer = setTimeout(() => done(null), 4000);
      img.onload = () => {
        clearTimeout(timer);
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx || !img.naturalWidth || !img.naturalHeight) return done(null);
          ctx.drawImage(img, 0, 0);
          done({ dataUrl: canvas.toDataURL('image/png'), aspect: img.naturalWidth / img.naturalHeight });
        } catch {
          done(null); // tainted canvas / encode failure
        }
      };
      img.onerror = () => { clearTimeout(timer); done(null); };
      // A distinct URL from the one the app shell's plain <img> uses, so the
      // browser never answers this CORS request from a non-CORS cache entry.
      img.src = `${url}&cors=1`;
    } catch {
      done(null);
    }
  });
}

/** A tenant logo that may animate (the stored key carries the extension). */
export function isAnimatedLogoKey(logoKey: string | null | undefined): boolean {
  return !!logoKey && logoKey.toLowerCase().endsWith('.gif');
}

/** Upload limits, mirroring workers/src/utils/branding.ts. */
export const LOGO_UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const MAX_GIF_LOGO_BYTES = 2 * 1024 * 1024;
