/**
 * localStorage-backed roadmap progress.
 *
 * One blob keeps the whole roadmap consistent: which tier is reachable, which
 * modules have been cleared, and the result of every tier quiz (with its
 * module-by-module breakdown, so the diagnostic survives a reload).
 */

export interface QuizBreakdownEntry {
  moduleId: string;
  moduleName: string;
  correct: number;
  total: number;
}

export interface TierQuizResult {
  score: number;
  total: number;
  passed: boolean;
  passedAt: number;
  breakdown: QuizBreakdownEntry[];
}

export interface EndgameProgress {
  /** Highest tier the learner may open; tier 1 starts unlocked. */
  unlockedTier: number;
  mastered: string[];
  quizzes: Record<string, TierQuizResult>;
  /**
   * Where each module was left: the puzzle index, and how many of its puzzles
   * are solved. Without this a learner who leaves halfway through a module
   * starts the module over, which reads as lost progress.
   */
  modules: Record<string, ModuleProgress>;
  /** Set when the placement test skipped the gates. */
  placedAt?: number;
}

export interface ModuleProgress {
  /** 0-based puzzle the module should reopen on. */
  index: number;
  solved: number;
  total: number;
  updatedAt: number;
}

import { TIER_COUNT } from './syllabus';

export const PROGRESS_KEY = 'prophylaxis.endgames.progress.v1';
export { TIER_COUNT };

export const EMPTY_PROGRESS: EndgameProgress = {
  unlockedTier: 1,
  mastered: [],
  quizzes: {},
  modules: {},
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readBreakdown(value: unknown): QuizBreakdownEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: QuizBreakdownEntry[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    if (
      typeof entry.moduleId !== 'string' ||
      typeof entry.moduleName !== 'string' ||
      typeof entry.correct !== 'number' ||
      typeof entry.total !== 'number'
    ) {
      continue;
    }
    entries.push({
      moduleId: entry.moduleId,
      moduleName: entry.moduleName,
      correct: entry.correct,
      total: entry.total,
    });
  }
  return entries;
}

function readQuizzes(value: unknown): Record<string, TierQuizResult> {
  if (!isRecord(value)) return {};
  const quizzes: Record<string, TierQuizResult> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    if (typeof entry.score !== 'number' || typeof entry.total !== 'number') continue;
    quizzes[key] = {
      score: entry.score,
      total: entry.total,
      passed: entry.passed === true,
      passedAt: typeof entry.passedAt === 'number' ? entry.passedAt : 0,
      breakdown: readBreakdown(entry.breakdown),
    };
  }
  return quizzes;
}

function readModules(value: unknown): Record<string, ModuleProgress> {
  if (!isRecord(value)) return {};
  const modules: Record<string, ModuleProgress> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    if (typeof entry.index !== 'number' || typeof entry.solved !== 'number') continue;
    modules[key] = {
      index: Math.max(0, Math.floor(entry.index)),
      solved: Math.max(0, Math.floor(entry.solved)),
      total: typeof entry.total === 'number' ? Math.max(0, Math.floor(entry.total)) : 0,
      updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
    };
  }
  return modules;
}

const emptyProgress = (): EndgameProgress => ({
  ...EMPTY_PROGRESS,
  mastered: [],
  quizzes: {},
  modules: {},
});

export function readProgress(): EndgameProgress {
  if (typeof window === 'undefined') return emptyProgress();
  try {
    const raw = window.localStorage.getItem(PROGRESS_KEY);
    if (!raw) return emptyProgress();
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return emptyProgress();
    const unlockedTier =
      typeof parsed.unlockedTier === 'number' && parsed.unlockedTier >= 1
        ? Math.min(TIER_COUNT, Math.floor(parsed.unlockedTier))
        : 1;
    const mastered = Array.isArray(parsed.mastered)
      ? parsed.mastered.filter((id): id is string => typeof id === 'string')
      : [];
    return {
      unlockedTier,
      mastered,
      quizzes: readQuizzes(parsed.quizzes),
      modules: readModules(parsed.modules),
      placedAt: typeof parsed.placedAt === 'number' ? parsed.placedAt : undefined,
    };
  } catch {
    return emptyProgress();
  }
}

export function writeProgress(progress: EndgameProgress): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
  } catch {
    /* Private mode or a full quota: the roadmap still works for this visit. */
  }
}

/** Records where a module was left. Returns the same object when nothing moved. */
export function withModuleProgress(
  progress: EndgameProgress,
  moduleId: string,
  entry: { index: number; solved: number; total: number },
): EndgameProgress {
  const current = progress.modules[moduleId];
  if (
    current &&
    current.index === entry.index &&
    current.solved === entry.solved &&
    current.total === entry.total
  ) {
    return progress;
  }
  return {
    ...progress,
    modules: {
      ...progress.modules,
      [moduleId]: { ...entry, updatedAt: Date.now() },
    },
  };
}

export function withMastered(
  progress: EndgameProgress,
  moduleId: string,
): EndgameProgress {
  if (progress.mastered.includes(moduleId)) return progress;
  return { ...progress, mastered: [...progress.mastered, moduleId] };
}

export function withQuizResult(
  progress: EndgameProgress,
  tier: number,
  result: TierQuizResult,
): EndgameProgress {
  const unlockedTier = result.passed
    ? Math.max(progress.unlockedTier, Math.min(TIER_COUNT, tier + 1))
    : progress.unlockedTier;
  return {
    ...progress,
    unlockedTier,
    quizzes: { ...progress.quizzes, [String(tier)]: result },
  };
}

export function withPlacement(progress: EndgameProgress): EndgameProgress {
  return { ...progress, unlockedTier: TIER_COUNT, placedAt: Date.now() };
}
