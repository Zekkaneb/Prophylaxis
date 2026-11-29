import { useRef, useState } from 'react';
import {
  addPrediction,
  readPredictions,
  removePrediction,
  type PredictionResult,
  type SavedPrediction,
} from '../rating/predictions';
import './rating-calculator.css';

/**
 * USCF rating estimator: a tournament's rounds in, the new rating out.
 *
 * Two formulas live behind one screen, exactly as the federation's rating
 * specification splits them: a special provisional formula for players with
 * eight or fewer rated games, and the standard effective-games formula after
 * that. Bonus points are an established-player extra, awarded only when the
 * event has no repeated opponents — which is why the checkbox is the player's
 * to clear.
 */

type ResultValue = PredictionResult;

interface RoundRow {
  id: number;
  rating: string;
  result: ResultValue;
}

const RESULT_OPTIONS: ReadonlyArray<{ value: ResultValue; label: string }> = [
  { value: '1', label: 'Win · 1.0' },
  { value: '0.5', label: 'Draw · 0.5' },
  { value: '0', label: 'Loss · 0.0' },
];

const PROVISIONAL_GAMES = 8;
const RATING_FLOOR = 100;
const RATING_CEILING = 2700;
/** A norm needs at least four rounds; the threshold is the TPR to clear. */
const NORM_MIN_ROUNDS = 4;
const NORMS: ReadonlyArray<{ id: string; label: string; rating: number }> = [
  { id: 'category-1', label: 'Category 1', rating: 1800 },
  { id: 'candidate-master', label: 'Candidate Master', rating: 2000 },
  { id: 'national-master', label: 'National Master', rating: 2200 },
];

interface Estimate {
  games: number;
  score: number;
  expected: number;
  performance: number;
  kFactor: number;
  effectivePriorGames: number;
  bonus: number;
  finalRating: number;
  change: number;
  provisional: boolean;
}

/** 1 / (1 + 10^((opponent - player) / 400)), the standard expected score. */
function expectedScore(playerRating: number, opponentRating: number): number {
  return 1 / (1 + Math.pow(10, -(playerRating - opponentRating) / 400));
}

/** Effective prior games for the standard formula; 50 is the ceiling. */
function effectiveGames(preRating: number, priorGames: number): number {
  if (preRating > 2355) return Math.min(priorGames, 50);
  const denominator = 0.662 + 0.00000739 * Math.pow(2569 - preRating, 2);
  return Math.min(priorGames, 50 / Math.sqrt(denominator));
}

/**
 * K multiplier.
 *
 * A Regular event uses a flat 800 at every rating. Only a dual-rated event
 * (main time plus delay or increment from 30 to 65) scales it down, and only
 * for players above 2200: 800 × (6.5 − 0.0025R) below 2500, then 200. The
 * toggle exists because that exception is easy to miss and only bites masters.
 */
function kMultiplier(preRating: number, dualRated: boolean): number {
  if (!dualRated || preRating <= 2200) return 800;
  if (preRating < 2500) return 800 * (6.5 - 0.0025 * preRating);
  return 200;
}

function estimateRating({
  preRating,
  priorGames,
  rounds,
  bonusEligible,
  dualRated,
}: {
  preRating: number;
  priorGames: number;
  rounds: Array<{ rating: number; result: number }>;
  bonusEligible: boolean;
  dualRated: boolean;
}): Estimate | null {
  if (!Number.isFinite(preRating) || preRating <= 0) return null;
  const games = rounds.length;
  if (games === 0) return null;

  const wins = rounds.filter((round) => round.result === 1).length;
  const losses = rounds.filter((round) => round.result === 0).length;
  const score = rounds.reduce((sum, round) => sum + round.result, 0);
  const opponents = rounds.reduce((sum, round) => sum + round.rating, 0);
  const averageOpponent = opponents / games;
  const performance = averageOpponent + (400 * (wins - losses)) / games;

  if (priorGames <= PROVISIONAL_GAMES) {
    /* Provisional: the prior games count as draws against the player's own
       rating, so they pull the average toward the rating already held. */
    const total = priorGames + games;
    const averageAll = (preRating * priorGames + opponents) / total;
    const provisionalWins = priorGames * 0.5 + wins;
    const provisionalLosses = priorGames * 0.5 + losses;
    const raw = averageAll + (400 * (provisionalWins - provisionalLosses)) / total;
    const finalRating = Math.min(RATING_CEILING, Math.max(RATING_FLOOR, Math.round(raw)));

    return {
      games,
      score,
      expected: 0,
      performance,
      kFactor: 0,
      effectivePriorGames: priorGames,
      bonus: 0,
      finalRating,
      change: finalRating - preRating,
      provisional: true,
    };
  }

  const ne = effectiveGames(preRating, priorGames);
  const kFactor = kMultiplier(preRating, dualRated) / (ne + games);
  const expected = rounds.reduce(
    (sum, round) => sum + expectedScore(preRating, round.rating),
    0,
  );
  const baseChange = kFactor * (score - expected);
  /* Bonus exists only for a rated event without repeated opponents, and needs
     at least three games to be compared against. */
  const bonus =
    bonusEligible && games >= 3
      ? Math.max(0, baseChange - 10 * Math.sqrt(Math.max(games, 4)))
      : 0;
  const finalRating = Math.max(
    RATING_FLOOR,
    Math.round(preRating + baseChange + bonus),
  );

  return {
    games,
    score,
    expected,
    performance,
    kFactor,
    effectivePriorGames: ne,
    bonus,
    finalRating,
    change: finalRating - preRating,
    provisional: false,
  };
}

const signed = (value: number, decimals = 0): string => {
  const rounded = decimals > 0 ? value.toFixed(decimals) : String(Math.round(value));
  return value > 0 ? `+${rounded}` : rounded;
};

const savedDate = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

export default function RatingCalculator() {
  const [preRating, setPreRating] = useState('1854');
  const [priorGames, setPriorGames] = useState('50');
  const [bonusEligible, setBonusEligible] = useState(true);
  /* Off = a Regular event, the common case. Dual-rated events only change the
  K of players above 2200, so the toggle is a no-op for everyone else. */
  const [dualRated, setDualRated] = useState(false);
  const nextId = useRef(5);
  /* A fresh event usually has several rounds; empty rows are ignored, so the
     number of rows never has to match the number of games. */
  const [rounds, setRounds] = useState<RoundRow[]>([
    { id: 0, rating: '', result: '1' },
    { id: 1, rating: '', result: '0.5' },
    { id: 2, rating: '', result: '0.5' },
    { id: 3, rating: '', result: '0' },
    { id: 4, rating: '', result: '1' },
  ]);
  /* Saved predictions, newest first, read once: the blob only changes here. */
  const [saved, setSaved] = useState<SavedPrediction[]>(() => readPredictions());
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const addRound = () => {
    setRounds((current) => [
      ...current,
      { id: nextId.current++, rating: '', result: '1' },
    ]);
  };

  const removeRound = (id: number) => {
    setRounds((current) => current.filter((round) => round.id !== id));
  };

  const updateRound = (id: number, patch: Partial<RoundRow>) => {
    setRounds((current) =>
      current.map((round) => (round.id === id ? { ...round, ...patch } : round)),
    );
  };

  const played = rounds
    .map((round) => ({ rating: Number(round.rating), result: Number(round.result) }))
    .filter((round) => Number.isFinite(round.rating) && round.rating > 0);

  const estimate = estimateRating({
    preRating: Number(preRating),
    priorGames: Math.max(0, Number(priorGames) || 0),
    rounds: played,
    bonusEligible,
    dualRated,
  });

  const finished = estimate ? estimate.finalRating : null;

  const savePrediction = () => {
    if (!estimate) return;
    const prediction: SavedPrediction = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name: name.trim() || `Tournament · ${savedDate(Date.now())}`,
      savedAt: Date.now(),
      preRating: Number(preRating),
      priorGames: Math.max(0, Number(priorGames) || 0),
      bonusEligible,
      dualRated,
      rounds: rounds.map((round) => ({ rating: round.rating, result: round.result })),
      finalRating: estimate.finalRating,
      change: estimate.change,
    };
    setSaved(addPrediction(prediction));
    setName('');
    setSaving(false);
    setConfirmDelete(null);
  };

  /** Restores every input exactly as it was saved, then re-runs the estimate. */
  const loadPrediction = (prediction: SavedPrediction) => {
    const restored = prediction.rounds.map((round, index) => ({
      id: index,
      rating: round.rating,
      result: round.result,
    }));
    nextId.current = restored.length;
    setPreRating(String(prediction.preRating));
    setPriorGames(String(prediction.priorGames));
    setBonusEligible(prediction.bonusEligible);
    setDualRated(prediction.dualRated);
    setRounds(restored.length > 0 ? restored : [{ id: 0, rating: '', result: '1' }]);
    setConfirmDelete(null);
  };

  const deletePrediction = (id: string) => {
    if (confirmDelete !== id) {
      setConfirmDelete(id);
      return;
    }
    setSaved(removePrediction(id));
    setConfirmDelete(null);
  };

  return (
    <div className="uscf">
      <div className="uscf__form">
        <section className="uscf-card" aria-labelledby="uscf-inputs-title">
          <h2 id="uscf-inputs-title">Your rating</h2>

          <div className="uscf-fields">
            <label className="uscf-field">
              <span>Pre-tournament rating</span>
              <input
                type="number"
                inputMode="numeric"
                min={100}
                max={2700}
                step={1}
                value={preRating}
                onChange={(event) => setPreRating(event.target.value)}
              />
            </label>

            <label className="uscf-field">
              <span>
                Prior rated games
                <span
                  className="uscf-info"
                  title="Any number above 50 behaves identically: the effective game count is capped at 50 for established players."
                  aria-hidden="true"
                >
                  ⓘ
                </span>
              </span>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={priorGames}
                onChange={(event) => setPriorGames(event.target.value)}
              />
              <small>
                Over 50 games behaves identically — established players all use the same
                cap.
              </small>
            </label>
          </div>

          <label className="uscf-toggle">
            <input
              type="checkbox"
              checked={bonusEligible}
              onChange={(event) => setBonusEligible(event.target.checked)}
            />
            <span className="uscf-toggle__box" aria-hidden="true" />
            <span className="uscf-toggle__text">
              Bonus eligible
              <span
                className="uscf-info"
                title="Matches or events with repeated opponents do not qualify for bonus points."
                aria-hidden="true"
              >
                ⓘ
              </span>
            </span>
          </label>
          <label className="uscf-toggle">
            <input
              type="checkbox"
              checked={dualRated}
              onChange={(event) => setDualRated(event.target.checked)}
            />
            <span className="uscf-toggle__box" aria-hidden="true" />
            <span className="uscf-toggle__text">
              Dual-rated event
              <span
                className="uscf-info"
                title="Dual-rated events run from G/30 to G/65 and lower the Regular K-factor for players rated above 2200."
                aria-hidden="true"
              >
                ⓘ
              </span>
            </span>
          </label>
          <p className="uscf-hint">
            Matches or events with repeated opponents do not qualify for bonus points. A
            dual-rated event only changes the K-factor above 2200.
          </p>
        </section>

        <section className="uscf-card" aria-labelledby="uscf-rounds-title">
          <div className="uscf-card__head">
            <h2 id="uscf-rounds-title">Rounds</h2>
            <button type="button" className="button button--ghost button--small" onClick={addRound}>
              + Add round
            </button>
          </div>

          <ol className="uscf-rounds">
            {rounds.map((round, index) => (
              <li className="uscf-round" key={round.id}>
                <span className="uscf-round__number" aria-hidden="true">
                  {index + 1}
                </span>
                <label className="uscf-field uscf-field--inline">
                  <span className="uscf-sr">Opponent rating, round {index + 1}</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={100}
                    max={2700}
                    step={1}
                    placeholder="Opponent rating"
                    value={round.rating}
                    onChange={(event) => updateRound(round.id, { rating: event.target.value })}
                  />
                </label>
                <label className="uscf-field uscf-field--inline uscf-field--result">
                  <span className="uscf-sr">Result, round {index + 1}</span>
                  <select
                    value={round.result}
                    onChange={(event) =>
                      updateRound(round.id, { result: event.target.value as ResultValue })
                    }
                  >
                    {RESULT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="uscf-round__remove"
                  onClick={() => removeRound(round.id)}
                  disabled={rounds.length === 1}
                  aria-label={`Remove round ${index + 1}`}
                  title="Remove round"
                >
                  ×
                </button>
              </li>
            ))}
          </ol>
          {rounds.length === 0 ? (
            <p className="uscf-hint">Add a round to start the estimate.</p>
          ) : null}
        </section>

        <section className="uscf-card" aria-labelledby="uscf-saved-title">
          <div className="uscf-card__head">
            <h2 id="uscf-saved-title">Saved predictions</h2>
            {saved.length > 0 ? (
              <span className="uscf-saved__count">
                {saved.length} {saved.length === 1 ? 'event' : 'events'}
              </span>
            ) : null}
          </div>

          {saved.length === 0 ? (
            <p className="uscf-hint">
              Save a prediction to keep a tournament&apos;s rounds and result on this device.
            </p>
          ) : (
            <ul className="uscf-saved">
              {saved.map((prediction) => (
                <li className="uscf-saved__row" key={prediction.id}>
                  <span className="uscf-saved__main">
                    <span className="uscf-saved__name">{prediction.name}</span>
                    <span className="uscf-saved__meta">
                      {prediction.preRating} → {prediction.finalRating} ·{' '}
                      {signed(prediction.change)} · {savedDate(prediction.savedAt)}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="uscf-saved__action"
                    onClick={() => loadPrediction(prediction)}
                    aria-label={`Load ${prediction.name}`}
                  >
                    Load
                  </button>
                  <button
                    type="button"
                    className={`uscf-saved__action uscf-saved__action--danger${
                      confirmDelete === prediction.id ? ' is-confirming' : ''
                    }`}
                    onClick={() => deletePrediction(prediction.id)}
                    aria-label={
                      confirmDelete === prediction.id
                        ? `Confirm deleting ${prediction.name}`
                        : `Delete ${prediction.name}`
                    }
                  >
                    {confirmDelete === prediction.id ? 'Confirm' : 'Delete'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <aside className="uscf__output" aria-label="Estimate">
        <section className="uscf-hero" aria-live="polite">
          <p className="uscf-hero__label">Predicted new rating</p>
          <p className="uscf-hero__rating">{finished ?? '—'}</p>
          <p
            className={`uscf-hero__change${
              estimate && estimate.change > 0
                ? ' is-up'
                : estimate && estimate.change < 0
                  ? ' is-down'
                  : ''
            }`}
          >
            {estimate ? `${signed(estimate.change)} rating` : 'Add an opponent rating'}
          </p>
          <div className="uscf-hero__actions">
            {saving ? (
              <form
                className="uscf-save"
                onSubmit={(event) => {
                  event.preventDefault();
                  savePrediction();
                }}
              >
                <input
                  className="uscf-save__input"
                  // The field appears on demand, so it takes the focus with it.
                  autoFocus
                  placeholder="Name this tournament"
                  aria-label="Prediction name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
                <button type="submit" className="button button--small" disabled={!estimate}>
                  Save
                </button>
                <button
                  type="button"
                  className="button button--ghost button--small"
                  onClick={() => {
                    setSaving(false);
                    setName('');
                  }}
                >
                  Cancel
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="button button--ghost button--small"
                onClick={() => setSaving(true)}
                disabled={!estimate}
              >
                Save prediction
              </button>
            )}
          </div>

          {estimate ? (
            <p className="uscf-hero__note">
              {estimate.provisional
                ? `Provisional · ${estimate.games} ${
                    estimate.games === 1 ? 'game' : 'games'
                  } rated`
                : `Standard${dualRated ? ' · dual-rated' : ''} · ${estimate.games} ${
                    estimate.games === 1 ? 'game' : 'games'
                  }`}
            </p>
          ) : null}
        </section>

        <section className="uscf-card uscf-breakdown" aria-labelledby="uscf-breakdown-title">
          <h2 id="uscf-breakdown-title">Breakdown</h2>
          <dl>
            <div>
              <dt>Actual vs. expected score</dt>
              <dd>
                {estimate
                  ? `${estimate.score.toFixed(1)} / ${estimate.provisional ? '—' : estimate.expected.toFixed(2)}`
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>K-factor</dt>
              <dd>
                {estimate
                  ? estimate.provisional
                    ? 'Provisional'
                    : estimate.kFactor.toFixed(1)
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>Bonus points earned</dt>
              <dd className={estimate && estimate.bonus > 0 ? 'is-up' : undefined}>
                {estimate ? signed(estimate.bonus, 1) : '—'}
              </dd>
            </div>
            <div>
              <dt>Tournament performance</dt>
              <dd>{estimate ? Math.round(estimate.performance) : '—'}</dd>
            </div>
            <div>
              <dt>Effective prior games</dt>
              <dd>{estimate ? estimate.effectivePriorGames.toFixed(1) : '—'}</dd>
            </div>
          </dl>
          <p className="uscf-hint">
            TPR = average opponent + 400 × (wins − losses) ÷ games. Bonus points need a
            bonus-eligible event and at least three games.
          </p>
        </section>

        <section className="uscf-card uscf-norms" aria-labelledby="uscf-norms-title">
          <h2 id="uscf-norms-title">Norm tracker</h2>
          <ul className="uscf-norms__list">
            {NORMS.map((norm) => {
              const tone = !estimate
                ? 'pending'
                : estimate.games < NORM_MIN_ROUNDS
                  ? 'pending'
                  : estimate.performance >= norm.rating
                    ? 'met'
                    : 'short';
              const label = !estimate
                ? '—'
                : estimate.games < NORM_MIN_ROUNDS
                  ? `${estimate.games}/${NORM_MIN_ROUNDS} rounds`
                  : estimate.performance >= norm.rating
                    ? 'Met'
                    : `${Math.round(norm.rating - estimate.performance)} short`;

              return (
                <li key={norm.id} className={`uscf-norm is-${tone}`}>
                  <span className="uscf-norm__name">
                    {norm.label}
                    <small>{norm.rating}</small>
                  </span>
                  <span className="uscf-norm__status">{label}</span>
                </li>
              );
            })}
          </ul>
          <p className="uscf-hint">
            A norm needs at least four rounds and a tournament performance at or above
            the threshold.
          </p>
        </section>
      </aside>
    </div>
  );
}
