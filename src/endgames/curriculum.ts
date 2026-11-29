/**
 * The eight-tier endgame roadmap and its two data sources.
 *
 * **Primary**: `public/endgames/endgame_curriculum_puzzles.json`, the export
 * written by `scripts/build_endgame_curriculum.py`. When it is present it wins.
 *
 * **Fallback**: the published Lichess shard pool in `public/puzzles`. One shard
 * per difficulty band is downloaded (~350 KB each), endgame-tagged rows are
 * kept, ratings are converted back to the Lichess scale the tiers are written
 * against, and every module is filled by its theme tags. When a tier's exact
 * band is thin the band is widened, and a module that still has nothing widens
 * to its own fallback tags — never to unrelated endgames, so a module named for
 * a topic only ever holds that topic.
 *
 * The syllabus itself lives in `syllabus.ts`.
 */

import type { EndgamePuzzle } from '../components/EndgameTrainer';
import { SYLLABUS, type ModuleDef, type ModuleMaterial, type SparringSetup } from './syllabus';

export type { ModuleMode, SparringSetup } from './syllabus';
export { TIER_COUNT } from './syllabus';

/* -------------------------------------------------------------------------- */
/*                                    Types                                   */
/* -------------------------------------------------------------------------- */

export interface CurriculumModule {
  module_id: string;
  name: string;
  concept: string;
  tier: number;
  /** Which session opens first for this module. */
  mode: 'puzzles' | 'sparring';
  /** Theme tags used to fill this module from the local pool. */
  themes: string[];
  puzzles: EndgamePuzzle[];
  sparring?: SparringSetup;
}

export interface CurriculumTier {
  tier: number;
  slug: string;
  name: string;
  rating: { min: number; max: number };
  modules: CurriculumModule[];
}

export interface QuizQuestion {
  moduleId: string;
  moduleName: string;
  puzzle: EndgamePuzzle;
}

export interface Curriculum {
  tiers: CurriculumTier[];
  source: 'published' | 'pool' | 'empty';
  /** Human-readable note for the roadmap header. */
  note: string;
}

/* -------------------------------------------------------------------------- */
/*                              Published export                              */
/* -------------------------------------------------------------------------- */

const PUBLISHED_URL = '/endgames/endgame_curriculum_puzzles.json';
const LICHESS_TO_CHESSCOM_SHIFT = 200;
const MODULE_LIMIT = 12;
const MIN_MODULE_PUZZLES = 4;
const ENDGAME_THEMES = new Set([
  'endgame',
  'pawnEndgame',
  'rookEndgame',
  'bishopEndgame',
  'knightEndgame',
  'queenEndgame',
  'queenRookEndgame',
]);

interface PublishedModule {
  module_id?: string;
  puzzles?: unknown[];
}

interface PublishedTier {
  tier?: number;
  modules?: PublishedModule[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asPuzzle(raw: unknown): EndgamePuzzle | null {
  if (!isRecord(raw)) return null;
  const id = raw.puzzle_id;
  const fen = raw.fen;
  const moves = raw.moves;
  if (typeof id !== 'string' || typeof fen !== 'string' || typeof moves !== 'string') return null;
  const themes = Array.isArray(raw.themes)
    ? raw.themes.filter((theme): theme is string => typeof theme === 'string')
    : [];
  if (!themes.some((theme) => ENDGAME_THEMES.has(theme))) return null;
  return {
    puzzle_id: id,
    fen,
    moves,
    rating: typeof raw.rating === 'number' ? raw.rating : undefined,
    rating_chesscom: typeof raw.rating_chesscom === 'number' ? raw.rating_chesscom : undefined,
    themes,
    solution_moves: typeof raw.solution_moves === 'number' ? raw.solution_moves : undefined,
    game_url: typeof raw.game_url === 'string' ? raw.game_url : undefined,
    opening_tags: Array.isArray(raw.opening_tags)
      ? raw.opening_tags.filter((tag): tag is string => typeof tag === 'string')
      : undefined,
  };
}

let publishedPromise: Promise<PublishedTier[] | null> | null = null;

/** One probe per session: StrictMode and tab switches reuse the answer. */
function loadPublished(): Promise<PublishedTier[] | null> {
  publishedPromise ??= fetchPublished();
  return publishedPromise;
}

async function fetchPublished(): Promise<PublishedTier[] | null> {
  try {
    const response = await fetch(PUBLISHED_URL, { headers: { accept: 'application/json' } });
    if (!response.ok) return null;
    const type = response.headers.get('content-type') ?? '';
    /* A static host that answers unknown paths with index.html must not be
       mistaken for a curriculum. */
    if (!type.includes('json')) return null;
    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.tiers)) return null;
    return body.tiers.filter(isRecord) as PublishedTier[];
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/*                                Local pool                                  */
/* -------------------------------------------------------------------------- */

interface RawShardPuzzle {
  puzzle_id?: unknown;
  fen?: unknown;
  moves?: unknown;
  rating?: unknown;
  themes?: unknown;
}

const APP_TIER_SLUGS = [
  'new-to-chess',
  'novice',
  'intermediate',
  'advanced',
  'expert',
  'master',
  'elite',
] as const;

function normalizeShardPuzzle(raw: RawShardPuzzle): EndgamePuzzle | null {
  const id = raw.puzzle_id;
  const fen = raw.fen;
  const moves = raw.moves;
  const rating = raw.rating;
  if (typeof id !== 'string' || typeof fen !== 'string' || typeof moves !== 'string') return null;
  if (typeof rating !== 'number' || !Number.isFinite(rating)) return null;
  const themes = Array.isArray(raw.themes)
    ? raw.themes.filter((theme): theme is string => typeof theme === 'string')
    : [];
  if (!themes.some((theme) => ENDGAME_THEMES.has(theme))) return null;
  /* Shards store chess.com ratings; the curriculum tiers are Lichess-scale. */
  return {
    puzzle_id: id,
    fen,
    moves,
    rating: Math.round(rating - LICHESS_TO_CHESSCOM_SHIFT),
    rating_chesscom: Math.round(rating),
    themes,
  };
}

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const type = response.headers.get('content-type') ?? '';
    if (!type.includes('json')) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function loadOneShard(slug: string): Promise<EndgamePuzzle[]> {
  const manifest = await fetchJson(`/puzzles/${slug}/manifest.json`);
  if (!isRecord(manifest) || !Array.isArray(manifest.shards)) return [];
  const first = manifest.shards.find(isRecord);
  const file = first && typeof first.file === 'string' ? first.file : null;
  if (!file) return [];
  const payload = await fetchJson(`/puzzles/${slug}/${file}`);
  if (!isRecord(payload) || !Array.isArray(payload.puzzles)) return [];
  const puzzles: EndgamePuzzle[] = [];
  for (const entry of payload.puzzles) {
    if (!isRecord(entry)) continue;
    const puzzle = normalizeShardPuzzle(entry);
    if (puzzle) puzzles.push(puzzle);
  }
  return puzzles;
}

let poolPromise: Promise<EndgamePuzzle[]> | null = null;

/** Downloads one shard per band, once per session. */
export function loadLocalPool(): Promise<EndgamePuzzle[]> {
  poolPromise ??= (async () => {
    const shards = await Promise.all(APP_TIER_SLUGS.map((slug) => loadOneShard(slug)));
    const seen = new Set<string>();
    const pool: EndgamePuzzle[] = [];
    for (const shard of shards) {
      for (const puzzle of shard) {
        if (seen.has(puzzle.puzzle_id)) continue;
        seen.add(puzzle.puzzle_id);
        pool.push(puzzle);
      }
    }
    return pool;
  })();
  return poolPromise;
}

/* -------------------------------------------------------------------------- */
/*                                 Assembly                                   */
/* -------------------------------------------------------------------------- */

/**
 * The force a puzzle's solver actually has, read from its FEN.
 *
 * Lichess puzzles start with the opponent's move, so the side to move in the
 * FEN is the defender; the solver is the other colour. Only the solver's own
 * pieces are counted: the defender's material belongs to the position, not to
 * the topic, and requiring a bare king would leave these modules empty (no
 * puzzle in the pool is a queen against a lone king — that is a study, not a
 * game).
 */
function hasMaterial(puzzle: EndgamePuzzle, need: ModuleMaterial): boolean {
  const fen = puzzle.fen.split(' ')[0] ?? '';
  const solver = puzzle.fen.split(' ')[1] === 'w' ? 'b' : 'w';
  const counts = new Map<string, number>();
  for (const char of fen) {
    if (!/[a-zA-Z]/.test(char)) continue;
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  const own = (piece: 'q' | 'r'): number =>
    counts.get(solver === 'w' ? piece.toUpperCase() : piece) ?? 0;

  switch (need) {
    case 'two-rooks':
      return own('r') >= 2;
    case 'queen-and-rook':
      return own('q') >= 1 && own('r') >= 1;
    case 'queen-or-rook':
      return own('q') >= 1 || own('r') >= 1;
    case 'queen':
      return own('q') >= 1;
    case 'rook':
      return own('r') >= 1;
    default:
      return true;
  }
}

/** True when a puzzle genuinely belongs to the module's topic. */
function matchesModule(
  puzzle: EndgamePuzzle,
  def: ModuleDef,
  themes: readonly string[],
): boolean {
  if (def.material && !hasMaterial(puzzle, def.material)) return false;
  if (themes.length === 0) return true;
  const tags = puzzle.themes ?? [];
  return tags.some((tag) => themes.includes(tag));
}

function makeModule(
  def: ModuleDef,
  tier: number,
  puzzles: EndgamePuzzle[],
): CurriculumModule {
  return {
    module_id: def.id,
    name: def.name,
    concept: def.concept,
    tier,
    mode: def.mode ?? 'puzzles',
    themes: [...def.themes],
    puzzles,
    sparring: def.sparring,
  };
}

function mergePublished(published: PublishedTier[]): CurriculumTier[] {
  return SYLLABUS.map((tierDef) => {
    const source = published.find((entry) => entry.tier === tierDef.tier);
    const byId = new Map<string, EndgamePuzzle[]>();
    for (const module of source?.modules ?? []) {
      if (!module || typeof module.module_id !== 'string') continue;
      const puzzles = (module.puzzles ?? [])
        .map(asPuzzle)
        .filter((puzzle): puzzle is EndgamePuzzle => puzzle !== null);
      if (puzzles.length > 0) byId.set(module.module_id, puzzles);
    }
    return {
      tier: tierDef.tier,
      slug: tierDef.slug,
      name: tierDef.name,
      rating: { min: tierDef.min, max: tierDef.max },
      modules: tierDef.modules.map((def) => {
        const raw = byId.get(def.id) ?? [];
        /* The export is curated by module, but the position filter is still
           applied: a rook-and-pawn ending filed under the ladder would look
           right on paper and teach the wrong lesson. */
        const material = def.material;
        const puzzles = material
          ? raw.filter((puzzle) => hasMaterial(puzzle, material))
          : raw;
        return makeModule(def, tierDef.tier, puzzles);
      }),
    };
  });
}

/** Band, then a widened band, so a thin band still fills. */
function puzzlesInBand(
  pool: EndgamePuzzle[],
  min: number,
  max: number,
): EndgamePuzzle[] {
  const exact = pool.filter(
    (puzzle) => puzzle.rating !== undefined && puzzle.rating >= min && puzzle.rating <= max,
  );
  if (exact.length >= 40) return exact;
  const padding = 250;
  return pool.filter(
    (puzzle) =>
      puzzle.rating !== undefined &&
      puzzle.rating >= min - padding &&
      puzzle.rating <= max + padding,
  );
}

function buildFromPool(pool: EndgamePuzzle[]): CurriculumTier[] {
  return SYLLABUS.map((tierDef) => {
    const band = puzzlesInBand(pool, tierDef.min, tierDef.max);
    const used = new Set<string>();
    const take = (def: ModuleDef, themes: readonly string[], limit: number): EndgamePuzzle[] => {
      const picked: EndgamePuzzle[] = [];
      for (const puzzle of band) {
        if (picked.length >= limit) break;
        if (used.has(puzzle.puzzle_id)) continue;
        if (!matchesModule(puzzle, def, themes)) continue;
        used.add(puzzle.puzzle_id);
        picked.push(puzzle);
      }
      return picked;
    };

    const modules = tierDef.modules.map((def) => {
      const picked = take(def, def.themes, MODULE_LIMIT);
      /* A thin topic widens to its own fallback tags — never to unrelated
         endgames: a module whose puzzles do not match its name teaches the
         wrong thing, which is worse than a shorter list. */
      if (picked.length < MIN_MODULE_PUZZLES && def.fallback?.length) {
        picked.push(...take(def, def.fallback, MODULE_LIMIT - picked.length));
      }
      return makeModule(def, tierDef.tier, picked);
    });

    return {
      tier: tierDef.tier,
      slug: tierDef.slug,
      name: tierDef.name,
      rating: { min: tierDef.min, max: tierDef.max },
      modules,
    };
  });
}

export async function loadCurriculum(): Promise<Curriculum> {
  const published = await loadPublished();
  if (published && published.length > 0) {
    return {
      tiers: mergePublished(published),
      source: 'published',
      note: 'Loaded from the curated curriculum export.',
    };
  }

  const pool = await loadLocalPool();
  if (pool.length === 0) {
    return {
      tiers: SYLLABUS.map((tierDef) => ({
        tier: tierDef.tier,
        slug: tierDef.slug,
        name: tierDef.name,
        rating: { min: tierDef.min, max: tierDef.max },
        modules: tierDef.modules.map((def) => makeModule(def, tierDef.tier, [])),
      })),
      source: 'empty',
      note: 'No puzzle data is available yet — sparring modules still work.',
    };
  }

  return {
    tiers: buildFromPool(pool),
    source: 'pool',
    note: 'Built from the local endgame pool in public/puzzles.',
  };
}

/* -------------------------------------------------------------------------- */
/*                              Mastery quiz                                  */
/* -------------------------------------------------------------------------- */

export const MASTERY_QUIZ_SIZE = 10;
/** Passing mark; scaled down only when a tier cannot supply ten puzzles. */
export const MASTERY_PASS_RATIO = 0.8;

export function masteryPassMark(total: number): number {
  return Math.max(1, Math.ceil(total * MASTERY_PASS_RATIO));
}

function shuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

/**
 * Ten questions, spread round-robin over the tier's puzzle modules, so one big
 * module cannot crowd out a small one.
 */
export function buildMasteryQuiz(
  tier: CurriculumTier,
  size: number = MASTERY_QUIZ_SIZE,
): QuizQuestion[] {
  const queues = tier.modules
    .filter((module) => module.puzzles.length > 0)
    .map((module) => ({ module, queue: shuffle(module.puzzles) }));

  const questions: QuizQuestion[] = [];
  let progressed = true;
  while (questions.length < size && progressed) {
    progressed = false;
    for (const entry of queues) {
      if (questions.length >= size) break;
      const puzzle = entry.queue.shift();
      if (!puzzle) continue;
      progressed = true;
      questions.push({
        moduleId: entry.module.module_id,
        moduleName: entry.module.name,
        puzzle,
      });
    }
  }
  return questions;
}
