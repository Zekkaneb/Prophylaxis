import { useEffect, useMemo, useRef, useState } from 'react';
import { COUNTRIES, countryName } from '../profile/countries.ts';
import { Flag } from './Flag';
import './country-picker.css';

/**
 * The flag picker.
 *
 * `inline` expands the list in place, for a panel that scrolls (the account
 * popover would clip an absolutely positioned menu); the default floats it
 * under the trigger. Both share the trigger and the rows, so the control reads
 * the same in either home.
 */
export function CountryPicker({
  value,
  onChange,
  inline = false,
  label = 'Your flag',
  id,
}: {
  value?: string | null;
  onChange: (code: string) => void;
  /** Expand in the flow instead of floating: for a scrollable panel. */
  inline?: boolean;
  label?: string;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || inline) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, inline]);

  const matches = useMemo(() => {
    const query = term.trim().toLowerCase();
    if (!query) return COUNTRIES;
    return COUNTRIES.filter((country) => country.name.toLowerCase().includes(query));
  }, [term]);

  return (
    <div className="country-picker" ref={rootRef}>
      <button
        type="button"
        id={id}
        className="country-picker__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Flag code={value} size="md" />
        <span className="country-picker__name">{countryName(value) ?? label}</span>
        <span className="country-picker__caret" aria-hidden="true">
          {open ? '▴' : '▾'}
        </span>
      </button>

      {open ? (
        <div
          className={`country-picker__menu${inline ? ' is-inline' : ''}`}
          role="listbox"
          aria-label="Country"
        >
          <input
            className="country-picker__search"
            type="search"
            value={term}
            placeholder="Find a country"
            aria-label="Find a country"
            autoFocus={!inline}
            onChange={(event) => setTerm(event.target.value)}
          />
          {matches.map((country) => {
            const active = value === country.code;
            return (
              <button
                key={country.code}
                type="button"
                role="option"
                aria-selected={active}
                className={`country-picker__option${active ? ' is-selected' : ''}`}
                onClick={() => {
                  onChange(country.code);
                  setOpen(false);
                  setTerm('');
                }}
              >
                <Flag code={country.code} size="sm" />
                <span className="country-picker__label">{country.name}</span>
                {active ? (
                  <span className="country-picker__check" aria-hidden="true">
                    ✓
                  </span>
                ) : null}
              </button>
            );
          })}
          {matches.length === 0 ? (
            <p className="country-picker__empty">No country by that name.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default CountryPicker;
