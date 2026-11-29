import type { VariationRow } from '../review/lineTree';

/**
 * A side line, printed under the move it replaces and indented by its depth —
 * the shape a review board uses so a branch reads as an aside to the game
 * rather than as part of it. Each move stays clickable.
 */
export function VariationLines({
  rows,
  activeId,
  onSelect,
}: {
  rows: VariationRow[] | undefined;
  activeId?: string | null;
  onSelect: (id: string) => void;
}) {
  if (!rows || rows.length === 0) return null;

  return (
    <>
      {rows.map((row) => (
        <div
          key={row.tokens[0].id}
          className="gr-variation"
          style={row.depth > 0 ? { marginLeft: `${row.depth * 14}px` } : undefined}
        >
          <div className="gr-variation__moves">
            {row.tokens.map((token) => (
              <button
                key={token.id}
                type="button"
                className={`gr-variation__move${token.id === activeId ? ' is-active' : ''}`}
                onClick={() => onSelect(token.id)}
              >
                {token.label}
              </button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
