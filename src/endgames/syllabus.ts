/**
 * The eight-tier endgame syllabus: Silman's rating ladder, module by module.
 *
 * This file is data only — `curriculum.ts` turns it into live tiers, attaches
 * puzzles from the curriculum export or the local pool, and runs the mastery
 * quizzes. Tier numbers are the rating gates: 1 Unrated–999, then 100-wide
 * classes up to 2200–2399.
 *
 * `themes` are the Lichess tags used to fill a module from the local pool.
 * `sparring` marks a canonical position drilled against Stockfish instead of a
 * stored solution line; those modules can still carry a puzzle list.
 */

export interface SparringSetup {
  /** Starting position; the student is to move. */
  fen: string;
  /** The side the student plays. Must match the FEN's side to move. */
  side: 'w' | 'b';
  /** `win` needs a decisive result; `draw` needs to survive. */
  goal: 'win' | 'draw';
  /** Student moves allowed before the position is judged. */
  moves: number;
  brief: string;
}

export type ModuleMode = 'puzzles' | 'sparring';

/**
 * The force the solver must hold for a module to be on topic.
 *
 * Theme tags alone are not enough: `rookEndgame` also covers rook-and-pawn
 * endings, and a rook and a pawn is not a two-rook ladder. When a module sets
 * `material`, the solver's own pieces are counted from the FEN, so "two-rook
 * ladder" only ever serves positions with two rooks on the board.
 */
export type ModuleMaterial =
  | 'two-rooks'
  | 'queen-and-rook'
  | 'queen-or-rook'
  | 'queen'
  | 'rook';

export interface ModuleDef {
  id: string;
  name: string;
  concept: string;
  /**
   * Lichess theme tags, any of which qualifies — narrowed further by
   * `material` and by `fallback` when the pool is thin. An empty list means the
   * material check alone defines the topic.
   */
  themes: string[];
  /** Position filter, applied on top of the tags. */
  material?: ModuleMaterial;
  /** Still-on-topic themes used only when the primary ones cannot fill a module. */
  fallback?: string[];
  mode?: ModuleMode;
  sparring?: SparringSetup;
}

export interface TierDef {
  tier: number;
  slug: string;
  name: string;
  min: number;
  max: number;
  modules: ModuleDef[];
}

/* Canonical positions. Each was checked with Stockfish: the Lucena converts,
   the Philidor holds, and the king-and-pawn win converts. */
const LUCENA_SPAR: SparringSetup = {
  fen: '3K4/3P2k1/8/8/8/8/2r5/5R2 w - - 0 1',
  side: 'w',
  goal: 'win',
  moves: 15,
  brief: 'Build the bridge on the fourth rank, then promote. You are winning — convert it.',
};

const PHILIDOR_SPAR: SparringSetup = {
  fen: '8/4k3/7r/4K3/4P3/8/8/R7 b - - 0 1',
  side: 'b',
  goal: 'draw',
  moves: 15,
  brief: 'Keep the rook on the third rank and hold the draw. Do not let the king through.',
};

const KP_IN_FRONT_SPAR: SparringSetup = {
  fen: '8/3k4/8/4K3/4P3/8/8/8 w - - 0 1',
  side: 'w',
  goal: 'win',
  moves: 15,
  brief: 'King in front of the pawn. Take the opposition, escort it, and promote.',
};

export const TIER_COUNT = 8;

export const SYLLABUS: TierDef[] = [
  {
    tier: 1,
    slug: 'tier-1',
    name: 'Beginners · Overkill mates',
    min: 0,
    max: 999,
    modules: [
      {
        id: 'staircase',
        name: 'The Staircase (two-rook ladder)',
        concept: 'Two rooks win by cutting off ranks — check, drop back, repeat until the edge.',
        /* A mate, with two rooks on the solver's side. Both halves matter: the
           mate tag says the puzzle is forced, the material says it is a
           ladder rather than a rook-and-pawn squeeze. */
        themes: ['mateIn1', 'mateIn2', 'mateIn3', 'mateIn4'],
        material: 'two-rooks',
        fallback: ['mateIn5', 'mateIn6'],
      },
      {
        id: 'the-box',
        name: 'The Box (queen and rook mates)',
        concept: 'Shrink the box one rank at a time; the lone king is mated on the rim.',
        themes: ['mateIn1', 'mateIn2', 'mateIn3', 'mateIn4'],
        material: 'queen-or-rook',
        /* Thin at low bands: widen to the same force's endgames, which are the
           same box-shrinking technique without the forced mate. */
        fallback: ['queenEndgame', 'rookEndgame'],
      },
      {
        id: 'stalemate-awareness',
        name: 'Stalemate & zugzwang',
        concept: 'Leave the defender a legal move when you are winning — and hunt for stalemate, or zugzwang, when you are not.',
        /* Exactly these two tags. Nothing in the pool carries `stalemate`, so
           the module is named for both topics rather than borrowing quiet-move
           or defensive-move puzzles, which are not about stalemate at all. */
        themes: ['stalemate', 'zugzwang'],
      },
    ],
  },
  {
    tier: 2,
    slug: 'tier-2',
    name: 'Class E · Mates and the lone king',
    min: 1000,
    max: 1199,
    modules: [
      {
        id: 'what-can-mate',
        name: 'What can (or cannot) mate vs a lone king',
        concept: 'Bishop and knight mate; a lone bishop, knight or two knights cannot force one.',
        themes: ['knightEndgame', 'bishopEndgame'],
      },
      {
        id: 'minor-vs-queen',
        name: 'Minor piece vs queen',
        concept: 'The queen wins against a lone bishop or knight by centralising and closing the box.',
        themes: ['queenEndgame'],
      },
      {
        id: 'use-your-king',
        name: 'Use your king!',
        concept: 'In the endgame the king is a fighting piece: march it to the action before pushing pawns.',
        themes: ['quietMove', 'defensiveMove'],
      },
      {
        id: 'direct-opposition',
        name: 'Direct opposition',
        concept: 'Kings one square apart: the side that must move gives way. Take it before you advance.',
        themes: ['pawnEndgame', 'zugzwang'],
      },
      {
        id: 'rook-pawn-draws',
        name: 'Rook-pawn draws',
        concept: 'An a- or h-pawn cannot be converted when the defender reaches the promotion corner.',
        themes: ['pawnEndgame', 'rookEndgame'],
      },
    ],
  },
  {
    tier: 3,
    slug: 'tier-3',
    name: 'Class D · Beyond basic opposition',
    min: 1200,
    max: 1399,
    modules: [
      {
        id: 'kp-king-in-front',
        name: 'King and pawn vs lone king',
        concept: 'The stronger king belongs in front of its pawn; opposition decides whether it gets there.',
        themes: ['pawnEndgame'],
        mode: 'sparring',
        sparring: KP_IN_FRONT_SPAR,
      },
      {
        id: 'rook-pawn-rules',
        name: 'Rook-pawns and non-rook pawn rules',
        concept: 'One square in front draws for the defender, two squares wins — except on the rook files.',
        themes: ['pawnEndgame', 'advancedPawn'],
      },
      {
        id: 'breakthrough',
        name: 'The fox in the chicken coup & the deep freeze',
        concept: 'Pawn breakthroughs: sacrifice to open a file, or freeze the pawns that cannot move.',
        themes: ['pawnEndgame', 'promotion'],
      },
      {
        id: 'bishop-vs-pawn',
        name: 'Bishop vs lone pawn',
        concept: 'The bishop stops a pawn from in front; the wrong square loses the race.',
        themes: ['bishopEndgame'],
      },
      {
        id: 'knight-vs-pawn',
        name: 'Knight vs lone pawn',
        concept: 'A knight needs two moves to catch a running pawn — count before you commit.',
        themes: ['knightEndgame'],
      },
      {
        id: 'rook-vs-pawn',
        name: 'Rook vs lone pawn',
        concept: 'The rook belongs behind the pawn, but one tempo can turn a win into a draw.',
        themes: ['rookEndgame'],
      },
    ],
  },
  {
    tier: 4,
    slug: 'tier-4',
    name: 'Class C · King and pawn, rook, minor, queen',
    min: 1400,
    max: 1599,
    modules: [
      {
        id: 'kp-opposition',
        name: 'King and pawn: the opposition tussle',
        concept: 'Sneak into the winning key square: opposition first, pawn advance second.',
        themes: ['pawnEndgame', 'zugzwang'],
      },
      {
        id: 'pawn-structures',
        name: 'Doubled pawns, square of the pawn, outside passers',
        concept: 'Count the square of the pawn and create an outside passer to win the race.',
        themes: ['pawnEndgame', 'advancedPawn'],
      },
      {
        id: 'wrong-bishop-rook-pawn',
        name: 'Bishop and wrong-coloured rook-pawn vs king',
        concept: 'Bishop and rook-pawn cannot win when the promotion square is the bishop’s colour.',
        themes: ['bishopEndgame'],
      },
      {
        id: 'knight-rook-pawn',
        name: 'Knight and rook-pawn on the 6th or 7th',
        concept: 'The knight cannot lose a tempo: the rook-pawn draw survives unless the king is trapped.',
        themes: ['knightEndgame', 'advancedPawn'],
      },
      {
        id: 'opposite-bishops',
        name: 'Bishops of opposite colours',
        concept: 'Opposite bishops make draws out of extra pawns — attack the fixed squares, not the material.',
        themes: ['bishopEndgame'],
      },
      {
        id: 'lucena',
        name: 'The Lucena position (building the bridge)',
        concept: 'Rook to the fourth rank, king walks out, rook shields the checks, pawn promotes.',
        themes: ['rookEndgame'],
        mode: 'sparring',
        sparring: LUCENA_SPAR,
      },
      {
        id: 'philidor',
        name: 'The Philidor position',
        concept: 'Rook on the third rank, king in front: the standard drawing stand against a rook pawn.',
        themes: ['rookEndgame'],
        mode: 'sparring',
        sparring: PHILIDOR_SPAR,
      },
      {
        id: 'king-cutting',
        name: 'Trapping the king away from the action',
        concept: 'Cut the defending king off along a file or rank; the extra pawn wins on the other wing.',
        themes: ['rookEndgame', 'quietMove'],
      },
      {
        id: 'queen-vs-pawn',
        name: 'Queen vs pawn on the 6th and 7th',
        concept: 'The queen wins alone unless the pawn reaches the seventh with stalemate tricks in hand.',
        themes: ['queenEndgame'],
      },
    ],
  },
  {
    tier: 5,
    slug: 'tier-5',
    name: 'Class B · Pawns, rooks, bishops',
    min: 1600,
    max: 1799,
    modules: [
      {
        id: 'kp-two-pawns',
        name: 'King and two healthy pawns vs lone king',
        concept: 'Two connected pawns win when the king supports them; split pawns can still draw.',
        themes: ['pawnEndgame'],
      },
      {
        id: 'triangulation',
        name: 'Triangulation and outflanking',
        concept: 'Lose a tempo with the king to hand the opposition back; outflank rather than push.',
        themes: ['pawnEndgame', 'zugzwang'],
      },
      {
        id: 'rook-two-connected',
        name: 'Rook and two connected pawns vs rook',
        concept: 'Connected passers on the sixth win; the defender must check from behind.',
        themes: ['rookEndgame'],
      },
      {
        id: 'seventh-rank',
        name: 'All hail the 7th rank!',
        concept: 'A rook on the seventh eats pawns and cuts the king — invasion beats material.',
        themes: ['rookEndgame', 'advancedPawn'],
      },
      {
        id: 'two-bishops',
        name: 'Two bishops vs lone king',
        concept: 'Two bishops mate by driving the king to a corner of the right colour.',
        themes: ['bishopEndgame'],
      },
      {
        id: 'opposite-bishops-hold',
        name: 'Opposite bishops, two pawns down',
        concept: 'Build a blockade on the colour your bishop controls and the extra pawns mean nothing.',
        themes: ['bishopEndgame', 'defensiveMove'],
      },
    ],
  },
  {
    tier: 6,
    slug: 'tier-6',
    name: 'Class A · Rook, bishop and queen endings',
    min: 1800,
    max: 1999,
    modules: [
      {
        id: 'strange-races',
        name: 'Strange races',
        concept: 'Complex king-and-pawn races: count both sides, then find the move that gains a tempo.',
        themes: ['pawnEndgame'],
      },
      {
        id: 'lucena-rook-pawn',
        name: 'Lucena with a rook-pawn',
        concept: 'The bridge still works on the a- and h-files, but the defender’s stalemate resources matter.',
        themes: ['rookEndgame'],
      },
      {
        id: 'rook-in-front',
        name: 'Rook in front of its 7th-rank pawn',
        concept: 'The rook belongs in front of the pawn to shield the king — active, not passive.',
        themes: ['rookEndgame', 'advancedPawn'],
      },
      {
        id: 'rook-pawn-4th-5th',
        name: 'Rook and pawn (4th/5th) vs rook',
        concept: 'With the pawn on the fourth or fifth, the defender holds by checking from the side.',
        themes: ['rookEndgame'],
      },
      {
        id: 'opposite-bishops-passers',
        name: 'Opposite bishops: two passers vs lone bishop',
        concept: 'Two connected passers beat the bishop when they are on the right colour and supported.',
        themes: ['bishopEndgame', 'advancedPawn'],
      },
      {
        id: 'bishop-fortress',
        name: 'Fortresses in bishop-up endgames',
        concept: 'When a pawn up, avoid the fortress: the defender’s bishop and pawn lock the colour.',
        themes: ['bishopEndgame', 'defensiveMove'],
      },
      {
        id: 'queen-tricks',
        name: 'Trick wins vs rook- and bishop-pawns on the 7th',
        concept: 'Queen versus a pawn on the seventh: stalemate and skewer tricks decide the half-point.',
        themes: ['queenEndgame'],
      },
    ],
  },
  {
    tier: 7,
    slug: 'tier-7',
    name: 'Experts · The flowchart',
    min: 2000,
    max: 2199,
    modules: [
      {
        id: 'flowchart',
        name: 'The flowchart',
        concept: 'Work the rook-endgame decision tree: pawn count, king activity, then the drawing method.',
        themes: ['rookEndgame'],
      },
      {
        id: 'rook-two-passers',
        name: 'Rook and two connected passers vs rook and pawn',
        concept: 'Push the passed pawns together and use the rook to shield, not to chase.',
        themes: ['rookEndgame', 'advancedPawn'],
      },
      {
        id: 'philidor-gone-bad',
        name: 'When a Philidor goes bad',
        concept: 'The third-rank defence fails when the king is cut off or the rook is passive on the wrong file.',
        themes: ['rookEndgame', 'defensiveMove'],
      },
      {
        id: 'one-side-pawns',
        name: 'Pawns on one side of the board',
        concept: 'Rook + 2 vs 1, 3 vs 2, 4 vs 3: the extra file decides, and the outside passer is the trump.',
        themes: ['rookEndgame'],
      },
      {
        id: 'bishop-same-colour',
        name: 'Bishop and pawn(s) vs lone bishop (same colour)',
        concept: 'Same-coloured bishops: the defender blockades on the colour, the attacker must create a second front.',
        themes: ['bishopEndgame'],
      },
      {
        id: 'queen-blockade-rook-pawn',
        name: 'Blockade: queen vs rook and pawn',
        concept: 'The queen blockades a rook pawn from in front and wins the pawn with checks.',
        themes: ['queenEndgame', 'rookEndgame'],
      },
      {
        id: 'queen-blockade-rook-two-pawns',
        name: 'Blockade: queen and pawn vs rook and two pawns',
        concept: 'With a pawn of your own, the blockade turns into a mating net on the exposed king.',
        themes: ['queenEndgame', 'rookEndgame'],
      },
    ],
  },
  {
    tier: 8,
    slug: 'tier-8',
    name: 'Masters · The Woodpecker module',
    min: 2200,
    /* Open-ended: everything above 2200 belongs here, and the roadmap prints
       the band as "2200+" once the ceiling reaches this sentinel. */
    max: 4000,
    modules: [
      {
        id: 'cat-and-mouse',
        name: 'Cat and mouse',
        concept: 'Complex manoeuvring: threaten on both wings and let the defender run out of squares.',
        themes: ['queenRookEndgame', 'quietMove'],
      },
      {
        id: 'two-weaknesses',
        name: 'The principle of two weaknesses',
        concept: 'Stretch the defence across both flanks; the second weakness falls once the first is fixed.',
        themes: ['quietMove', 'zugzwang', 'defensiveMove'],
      },
      {
        id: 'confusing-kp',
        name: 'All king and pawn endgames are confusing!',
        concept: 'Deep calculation in king-and-pawn endings: breakthroughs, reserves and the distant opposition.',
        themes: ['pawnEndgame', 'veryLong'],
      },
      {
        id: 'pleasures-knight',
        name: 'The pleasures of a knight',
        concept: 'A knight dominates closed structures from a protected outpost; the bishop has no target.',
        themes: ['knightEndgame'],
      },
      {
        id: 'king-fighting',
        name: 'The king is a fighting piece!',
        concept: 'Active king defence and penetration: the monarch decides master-level endings.',
        themes: ['quietMove', 'defensiveMove'],
      },
      {
        id: 'queen-pawn-endgames',
        name: 'Queen and pawn endgames',
        concept: 'Passed-pawn rules at speed: perpetual checks, the seventh-rank pawn and the mating net.',
        themes: ['queenEndgame', 'advancedPawn'],
      },
    ],
  },
];
