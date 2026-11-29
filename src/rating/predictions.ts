/**
 * Saved tournament predictions for the USCF calculator.
 *
 * A prediction is everything needed to rebuild the estimate: both event-level
 * toggles, the pre-tournament rating, prior game count and every round as it was
 * typed. The final rating and change are stored alongside so the saved list can
 * print a line without re-running the formulas.
 *
 * Device-local on purpose, like the endgame roadmap: these are scratch figures
 * for planning an event, not account data, so they live in one localStorage
 * blob rather than a synced table.
 */

export type PredictionResult = '1' | '0.5' | '0';

export interface PredictionRound {
  rating: string;
  result: PredictionResult;
}

export interface SavedPrediction {
  id: string;
  name: string;
  savedAt: number;
  preRating: number;
  priorGames: number;
  bonusEligible: boolean;
  dualRated: boolean;
  rounds: PredictionRound[];
  finalRating: number;
  change: number;
}

export const PREDICTIONS_KEY = 'prophylaxis.uscf.predictions.v1';

/** Enough history for a season of events without an unbounded list. */
const LIMIT = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRound(value: unknown): PredictionRound | null {
  if (!isRecord(value)) return null;
  if (typeof value.rating !== 'string') return null;
  if (value.result !== '1' && value.result !== '0.5' && value.result !== '0') return null;
  return { rating: value.rating, result: value.result };
}

function readPrediction(value: unknown): SavedPrediction | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return null;
  if (typeof value.savedAt !== 'number') return null;
  if (typeof value.preRating !== 'number' || typeof value.priorGames !== 'number') return null;
  if (typeof value.finalRating !== 'number' || typeof value.change !== 'number') return null;
  if (!Array.isArray(value.rounds)) return null;

  const rounds: PredictionRound[] = [];
  for (const entry of value.rounds) {
    const round = readRound(entry);
    if (round) rounds.push(round);
  }

  return {
    id: value.id,
    name: value.name,
    savedAt: value.savedAt,
    preRating: value.preRating,
    priorGames: value.priorGames,
    bonusEligible: value.bonusEligible === true,
    dualRated: value.dualRated === true,
    rounds,
    finalRating: value.finalRating,
    change: value.change,
  };
}

export function readPredictions(): SavedPrediction[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PREDICTIONS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const predictions: SavedPrediction[] = [];
    for (const entry of parsed) {
      const prediction = readPrediction(entry);
      if (prediction) predictions.push(prediction);
    }
    /* Newest first, whatever order the blob happened to hold. */
    return predictions.sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

function writePredictions(predictions: SavedPrediction[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREDICTIONS_KEY, JSON.stringify(predictions));
  } catch {
    /* Private mode or a full quota: the session still works, nothing is kept. */
  }
}

export function addPrediction(prediction: SavedPrediction): SavedPrediction[] {
  /* A re-save of the same id replaces its row rather than duplicating it. */
  const next = [prediction, ...readPredictions().filter((entry) => entry.id !== prediction.id)].slice(
    0,
    LIMIT,
  );
  writePredictions(next);
  return next;
}

export function removePrediction(id: string): SavedPrediction[] {
  const next = readPredictions().filter((prediction) => prediction.id !== id);
  writePredictions(next);
  return next;
}
