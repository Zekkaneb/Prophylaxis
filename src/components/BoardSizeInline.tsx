import { useEffect } from 'react';
import { BOARD_SCALE_MAX, BOARD_SCALE_MIN, useAppearance } from '../theme/ThemeProvider';
import './BoardSizeInline.css';

const clampScale = (value: number) =>
  Math.min(BOARD_SCALE_MAX, Math.max(BOARD_SCALE_MIN, value));

const roundScale = (value: number) => Math.round(value * 100) / 100;

/**
 * The board size controls, inline in the review/analysis transport bar.
 *
 * Review and Analysis put the size controls on their transport row instead of
 * floating them under the board: the row already holds every other board
 * control, and the board there sits beside a long move list, so the strip under
 * its bottom edge could end up far from the thing it resizes.
 *
 * While this is mounted the shared floating strip is hidden (the documentElement
 * flag below), so there is exactly one set of size controls on screen. The
 * drag handle lives only in the floating strip, which is why the transport row
 * offers the explicit − / + / fit steps instead.
 */
export default function BoardSizeInline() {
  const { boardScale, setBoardScale, boardLocked, setBoardLocked, fitBoard } = useAppearance();

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.boardSizeInline = 'true';
    return () => {
      delete root.dataset.boardSizeInline;
    };
  }, []);

  const step = (delta: number) => setBoardScale(roundScale(clampScale(boardScale + delta)));
  const atMin = boardScale <= BOARD_SCALE_MIN + 1e-6;
  const atMax = boardScale >= BOARD_SCALE_MAX - 1e-6;

  return (
    <div className="board-inline" role="group" aria-label="Board size">
      <button
        type="button"
        className={`board-inline__btn${boardLocked ? '' : ' is-unlocked'}`}
        onClick={() => setBoardLocked(!boardLocked)}
        aria-pressed={!boardLocked}
        aria-label={boardLocked ? 'Unlock board resizing' : 'Lock board resizing'}
        title={
          boardLocked
            ? 'Board size is locked — click to allow the resize handle under the board'
            : 'Board size can be dragged under the board — click to lock it'
        }
      >
        <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false">
          <rect x="2" y="4.6" width="6" height="4.4" rx="1.1" />
          {boardLocked ? (
            <path d="M3.4 4.6V3.4a1.6 1.6 0 0 1 3.2 0v1.2" />
          ) : (
            <path d="M4.6 4.6V3.4a1.6 1.6 0 0 1 3.2 0" />
          )}
        </svg>
      </button>
      <button
        type="button"
        className="board-inline__btn"
        onClick={() => step(-0.05)}
        disabled={atMin}
        aria-label="Smaller board"
        title="Smaller board"
      >
        −
      </button>
      <span className="board-inline__value" aria-live="off">
        {Math.round(boardScale * 100)}%
      </span>
      <button
        type="button"
        className="board-inline__btn"
        onClick={() => step(0.05)}
        disabled={atMax}
        aria-label="Larger board"
        title="Larger board"
      >
        +
      </button>
      <button
        type="button"
        className="board-inline__btn board-inline__fit"
        onClick={fitBoard}
        aria-label="Fit the board to the window"
        title="Fit the board to the window"
      >
        ⤢
      </button>
    </div>
  );
}
