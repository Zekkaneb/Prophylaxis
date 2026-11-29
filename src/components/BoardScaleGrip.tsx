import { useRef, useState, type PointerEvent } from 'react';
import { BOARD_SCALE_MAX, BOARD_SCALE_MIN, useAppearance } from '../theme/ThemeProvider';
import './BoardScaleGrip.css';

const clampScale = (value: number) =>
  Math.min(BOARD_SCALE_MAX, Math.max(BOARD_SCALE_MIN, value));

const roundScale = (value: number) => Math.round(value * 100) / 100;

/** Pixels of horizontal drag that move the board by one whole scale step. */
const DRAG_PIXELS_PER_SCALE = 420;

/**
 * Board size controls.
 *
 * These used to be invisible drag strips over the board's edges with the arrow
 * on the frame's corner, which meant the corner of a playable square doubled as
 * a resize handle — easy to grab by accident while moving a piece, and hidden on
 * top of the h-file. They now live in a small strip of their own, drawn outside
 * the board entirely (the layer positions it under the board's bottom edge), so
 * nothing on a square can resize anything.
 *
 * The lock is the guard for the one gesture that still feels like a slip: the
 * drag handle. Locked, the handle is gone and cannot be grabbed; the explicit
 * − / + / fit buttons keep working, because a click on a button is never an
 * accident.
 */
export default function BoardScaleGrip({ visible = true }: { visible?: boolean }) {
  const { boardScale, setBoardScale, boardLocked, setBoardLocked, fitBoard } = useAppearance();
  const drag = useRef<{ x: number; scale: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const step = (delta: number) => setBoardScale(roundScale(clampScale(boardScale + delta)));

  const begin = (event: PointerEvent<HTMLButtonElement>) => {
    if (boardLocked) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* A pointer that is already gone cannot be captured. */
    }
    drag.current = { x: event.clientX, scale: boardScale };
    setDragging(true);
  };

  const resize = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    if (!state) return;
    const delta = (event.clientX - state.x) / DRAG_PIXELS_PER_SCALE;
    setBoardScale(roundScale(clampScale(state.scale + delta)));
  };

  const end = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  /* Keyboard parity for the drag handle, so a locked/unlocked state is not the
     only thing a keyboard cannot reach. */
  const nudge = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const delta =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? 0.05
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? -0.05
          : 0;
    if (!delta) return;
    event.preventDefault();
    step(delta);
  };

  if (!visible) return null;

  return (
    <div className="board-size" role="group" aria-label="Board size">
      <button
        type="button"
        className={`board-size__btn board-size__lock${boardLocked ? ' is-locked' : ' is-unlocked'}`}
        onClick={() => setBoardLocked(!boardLocked)}
        aria-pressed={!boardLocked}
        aria-label={boardLocked ? 'Unlock board resizing' : 'Lock board resizing'}
        title={
          boardLocked
            ? 'Board size is locked — click to allow the resize handle'
            : 'Board size can be dragged — click to lock it'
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

      {!boardLocked ? (
        <button
          type="button"
          className={`board-size__grip${dragging ? ' is-dragging' : ''}`}
          onPointerDown={begin}
          onPointerMove={resize}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
          onKeyDown={nudge}
          aria-label="Drag to resize the board"
          title="Drag to resize the board (arrow keys step it)"
        >
          <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false">
            <path d="M3 2v6M5 2v6M7 2v6" />
          </svg>
        </button>
      ) : null}

      <button
        type="button"
        className="board-size__btn"
        onClick={() => step(-0.05)}
        disabled={boardScale <= BOARD_SCALE_MIN}
        aria-label="Smaller board"
        title="Smaller board"
      >
        −
      </button>
      <span className="board-size__value" aria-live="polite">
        {Math.round(boardScale * 100)}%
      </span>
      <button
        type="button"
        className="board-size__btn"
        onClick={() => step(0.05)}
        disabled={boardScale >= BOARD_SCALE_MAX}
        aria-label="Larger board"
        title="Larger board"
      >
        +
      </button>
      <button
        type="button"
        className="board-size__btn board-size__fit"
        onClick={fitBoard}
        aria-label="Fit the board to the window"
        title="Fit the board to the window"
      >
        ↺
      </button>
    </div>
  );
}
