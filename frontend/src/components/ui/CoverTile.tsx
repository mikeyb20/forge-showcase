import { useState } from 'react';
import {
  COVER_INK, COVER_SHADES, coverInitials, coverShade, type CoverType,
} from '@forge/sdk';
import { BRAND_ASSETS } from '../brand/brandAssets.ts';
import { useDropdown } from '../../hooks/useDropdown.ts';

interface CoverTileProps {
  /** What the item is; shown on the tile ("PROJECT") and read in the repick label. */
  type: CoverType;
  /** The item's name; its initials go on the tile. */
  name: string;
  /** Saved shade 0-11 from coversApi.shades (see coverKey). Not loaded yet: shade 0. */
  shade?: number | null;
  /** A real cover or album art. Always wins; if it fails to load, the placeholder shows. */
  imageUrl?: string | null;
  /** Size and shape from the caller, e.g. "w-40" or "w-10 rounded-md". Square by default. */
  className?: string;
  /** Show the type word in the corner. Turn off for small tiles in rows. Default true. */
  showType?: boolean;
  /** Given: a ◐ button (on hover/focus) opens the 12 shades; the pick is passed here. */
  onRepick?: (shade: number) => void;
  /** square (default) or banner: a wide strip (set its height in className) for a detail page
   *  header (fix 66). A banner sizes its initials and hat by height and shows no type word. */
  shape?: 'square' | 'banner';
}

/**
 * Placeholder cover (fix list 54): the hat art, the item's initials and its type on one of 12
 * brand shades, for a project, album, playlist or folder without a real image. Text sizes
 * follow the tile's width (container units), so one component serves 40 px row icons and
 * large grid tiles. The colours are fixed brand shades, the same in every theme.
 */
export function CoverTile({
  type, name, shade, imageUrl, className = 'w-32', showType = true, onRepick, shape = 'square',
}: CoverTileProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const showImage = !!imageUrl && !imageFailed;
  const s = coverShade(shade);
  const banner = shape === 'banner';
  const typeWord = showType && !banner;

  return (
    <div
      className={`group relative shrink-0 rounded-xl ${banner ? '' : 'aspect-square'} ${className}`}
      style={{ containerType: banner ? 'size' : 'inline-size' }}
      data-testid="cover-tile"
      data-shade={showImage ? undefined : s.id}
    >
      {/* Clip the art only, so the repick menu can hang outside the tile. */}
      <div className="absolute inset-0 overflow-hidden" style={{ borderRadius: 'inherit' }}>
        {showImage ? (
          <img
            src={imageUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            onError={() => setImageFailed(true)}
          />
        ) : (
          <div
            aria-hidden="true"
            className="absolute inset-0 select-none"
            style={{
              background: `linear-gradient(135deg, ${s.colorDeep} 0%, ${s.color} 100%)`,
              color: COVER_INK,
            }}
          >
            <img
              src={BRAND_ASSETS.hatDark}
              alt=""
              className="pointer-events-none absolute"
              style={
                banner
                  ? { height: '125%', right: '3%', bottom: '-14%', opacity: 0.28 }
                  : { width: '62%', right: '-6%', bottom: '-10%', opacity: 0.28 }
              }
            />
            <span
              className={`absolute font-bold leading-none tracking-tight ${
                showType || banner ? '' : 'inset-0 flex items-center justify-center'
              }`}
              // Without the type word (small row icons) the initials sit in the middle, larger.
              style={
                banner
                  ? { left: '3%', top: '16%', fontSize: '34cqh' }
                  : showType ? { left: '9%', top: '9%', fontSize: '26cqw' } : { fontSize: '38cqw' }
              }
              data-testid="cover-initials"
            >
              {coverInitials(name)}
            </span>
            {typeWord && (
              <span
                className="absolute font-medium uppercase"
                style={{ left: '9%', bottom: '9%', fontSize: '6.5cqw', letterSpacing: '0.14em', opacity: 0.85 }}
              >
                {type}
              </span>
            )}
          </div>
        )}
      </div>
      {onRepick && !showImage && <RepickMenu type={type} name={name} current={shade ?? 0} onPick={onRepick} />}
    </div>
  );
}

function RepickMenu({
  type, name, current, onPick,
}: { type: CoverType; name: string; current: number; onPick: (shade: number) => void }) {
  const { isOpen, toggle, close, ref } = useDropdown();
  return (
    <div ref={ref} className="pointer-events-none absolute inset-0">
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); e.preventDefault(); toggle(); }}
        aria-label={`Change the ${type} colour of ${name}`}
        aria-expanded={isOpen}
        className={`pointer-events-auto absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/30 text-white transition-opacity hover:bg-black/45 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white ${
          isOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
        }`}
      >
        <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" />
        </svg>
      </button>
      {isOpen && (
        <div
          role="group"
          aria-label="Cover colours"
          className="pointer-events-auto absolute left-1/2 top-10 z-20 grid w-max -translate-x-1/2 grid-cols-4 gap-1.5 rounded-lg border border-border-default bg-surface-elevated p-2 shadow-lg"
          onClick={(e) => { e.stopPropagation(); e.preventDefault(); }}
        >
          {COVER_SHADES.map((opt, i) => (
            <button
              key={opt.id}
              type="button"
              aria-label={opt.name}
              aria-pressed={i === current}
              onClick={() => { onPick(i); close(); }}
              className={`h-6 w-6 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-border-focus ${
                i === current ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface-elevated' : ''
              }`}
              style={{ background: `linear-gradient(135deg, ${opt.colorDeep}, ${opt.color})` }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
