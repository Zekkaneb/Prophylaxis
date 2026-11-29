import { assetUrl } from '../assets/assetUrl.ts';
import { countryFlagPath, countryName } from '../profile/countries.ts';
import './flag.css';

/**
 * A player's flag.
 *
 * Rendered from the bundled pictures rather than an emoji pair: Windows ships
 * no flag glyphs, so `🇬🇧` there is just "GB". A player who has not chosen a
 * country renders nothing at all, which keeps nameplates from reserving space
 * for an unknown flag.
 */
export function Flag({
  code,
  size = 'md',
  className,
}: {
  code?: string | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const path = countryFlagPath(code);
  if (!path) return null;
  const name = countryName(code) ?? 'Flag';

  return (
    <img
      className={`flag flag--${size}${className ? ` ${className}` : ''}`}
      src={assetUrl(path)}
      alt={name}
      title={name}
      draggable={false}
      loading="lazy"
    />
  );
}

export default Flag;
