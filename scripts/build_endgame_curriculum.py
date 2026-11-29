#!/usr/bin/env python3
"""Curate the Lichess Open Puzzle Database into a six-tier endgame curriculum.

This is the curriculum counterpart to ``scripts/ingest-lichess-puzzles.mjs``.
The Node ingester builds the app's *difficulty* pools (800–2700 in seven bands,
uniform samples, shards). This script builds a *teaching syllabus* instead: six
rating tiers modelled on Silman's Complete Endgame Course, each split into
modules, keeping the 50 most popular puzzles per module.

    py scripts/build_endgame_curriculum.py --input lichess_db_puzzle.csv
    py scripts/build_endgame_curriculum.py --input lichess_db_puzzle.csv.zst
    py scripts/build_endgame_curriculum.py --input lichess_db_puzzle.csv \
        --out endgame_curriculum_puzzles.json --per-module 50

Why not reuse the TypeScript ingester? It is deliberately rating-band based and
samples uniformly for difficulty pools. A syllabus needs a different axis
(endgame *type*), different bands and a popularity-ranked top-N per module.
Sharing the CSV format and the output row shape keeps both pipelines compatible.

Source columns (official 11-column export):
    PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags,DailyDate

Design
------
* **Streaming, bounded memory.** The file is read line by line; nothing is held
  except one heap of ``--per-module`` rows per module and a set of puzzle ids
  that were actually selected, so peak memory is set by the module table rather
  than by the size of the export.
* **Rating scale.** Bands are the raw Lichess Glicko-2 ratings from the CSV
  (Lichess puzzles run ~400–3200), which is the scale the six tiers are written
  against. Each row also carries ``rating_chesscom`` (Lichess + 200), matching
  ``LICHESS_TO_CHESSCOM_SHIFT`` in ``src/puzzles/tiers.ts``, so the backend can
  store it beside existing app puzzles without a second conversion.
* **Theme filter.** Only rows tagged with an endgame theme are considered:
  ``endgame``, ``pawnEndgame``, ``rookEndgame``, ``bishopEndgame``,
  ``knightEndgame``, ``queenEndgame``, ``queenRookEndgame``.
* **Modules.** A module is a predicate over the ``Themes`` set plus the piece
  layout parsed from the FEN. Order matters: the first matching module in a tier
  claims the puzzle, so specific material patterns (B+N mate, opposite-coloured
  bishops, Q vs 7th-rank pawn) are checked before generic ones. Anything left
  over lands in that tier's ``mixed`` module, so every tier still fills.
* **Honesty about tags.** Lichess tags motifs and material, not Silman chapter
  titles. Lucena, Philidor, Vancura, opposition, triangulation and "two
  weaknesses" have no tag of their own; those modules are marked ``proxy`` and
  are built from the closest available signal (advanced rook pawns, zugzwang,
  quiet moves, same-wing pawns). ``zugzwang`` and opposite-coloured bishops are
  real signals: the first is a Lichess theme, the second is computed from the
  FEN. Nothing is claimed to be a labelled Lucena position.

Output (JSON, one object): ``meta`` + ``tiers[]``, each tier holding ``modules[]``
with its curated ``puzzles``, ready for a backend to import or serve as-is.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import heapq
import io
import json
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterable, Iterator, TextIO

# --------------------------------------------------------------------------- #
#                                  Vocabulary                                  #
# --------------------------------------------------------------------------- #

ENDGAME_THEMES = frozenset(
    {
        "endgame",
        "pawnEndgame",
        "rookEndgame",
        "bishopEndgame",
        "knightEndgame",
        "queenEndgame",
        "queenRookEndgame",
    }
)

MATE_THEMES = frozenset({"mate", "mateIn1", "mateIn2", "mateIn3", "mateIn4", "mateIn5"})

#: Lichess Glicko-2 ratings sit about this far below chess.com puzzle ratings,
#: the same offset the app applies (``LICHESS_TO_CHESSCOM_SHIFT``).
CHESSCOM_SHIFT = 200

TIER_BANDS: tuple[tuple[int, int, int, str], ...] = (
    (1, 0, 999, "Beginners · Overkill mates"),
    (2, 1000, 1199, "Class E · Mates and the lone king"),
    (3, 1200, 1399, "Class D · Beyond basic opposition"),
    (4, 1400, 1599, "Class C · King and pawn, rook, minor, queen"),
    (5, 1600, 1799, "Class B · Pawns, rooks, bishops"),
    (6, 1800, 1999, "Class A · Rook, bishop and queen endings"),
    (7, 2000, 2199, "Experts · The flowchart"),
    (8, 2200, 4000, "Masters · The Woodpecker module"),
)

REQUIRED_COLUMNS = ("PuzzleId", "FEN", "Moves", "Rating", "Themes")


# --------------------------------------------------------------------------- #
#                                  Position                                   #
# --------------------------------------------------------------------------- #


@dataclass
class Position:
    """The piece layout of a FEN, enough for material predicates.

    ``pieces`` maps ``"w"`` / ``"b"`` to ``(kind, file, rank)`` with ``kind`` one
    of ``KQRBNP`` and file/rank zero-based. No legality replay happens here: the
    app's TypeScript validator owns that, and duplicating a chess engine in the
    build script would only slow the scan down.
    """

    turn: str
    pieces: dict[str, list[tuple[str, int, int]]]

    @classmethod
    def from_fen(cls, fen: str) -> "Position":
        board = fen.split()[0]
        ranks = board.split("/")
        if len(ranks) != 8:
            raise ValueError(f"board has {len(ranks)} ranks")
        pieces: dict[str, list[tuple[str, int, int]]] = {"w": [], "b": []}
        for row, rank_field in enumerate(ranks):
            rank = 7 - row
            file = 0
            for symbol in rank_field:
                if symbol.isdigit():
                    file += int(symbol)
                    continue
                kind = symbol.upper()
                if kind not in "KQRBNP":
                    raise ValueError(f"unknown piece {symbol!r}")
                pieces["w" if symbol.isupper() else "b"].append((kind, file, rank))
                file += 1
            if file != 8:
                raise ValueError(f"rank {rank + 1} covers {file} files")
        turn = (fen.split()[1] if len(fen.split()) > 1 else "w").lower()[:1]
        if turn not in ("w", "b"):
            raise ValueError("missing side to move")
        if not any(kind == "K" for kind, _, _ in pieces["w"]):
            raise ValueError("no white king")
        if not any(kind == "K" for kind, _, _ in pieces["b"]):
            raise ValueError("no black king")
        return cls(turn=turn, pieces=pieces)

    @property
    def solver(self) -> str:
        """Side that has to solve the puzzle (Lichess plays a setup move first)."""
        return "b" if self.turn == "w" else "w"

    def kinds(self, color: str) -> list[str]:
        return [kind for kind, _, _ in self.pieces[color]]

    def count(self, color: str, kind: str) -> int:
        return sum(1 for piece, _, _ in self.pieces[color] if piece == kind)

    def squares(self, color: str, kind: str) -> list[tuple[int, int]]:
        return [(file, rank) for piece, file, rank in self.pieces[color] if piece == kind]

    def non_king(self, color: str) -> list[str]:
        return [kind for kind in self.kinds(color) if kind != "K"]

    def pawn_ranks(self, color: str) -> list[int]:
        return [rank for _, rank in self.squares(color, "P")]

    def total_pieces(self) -> int:
        return sum(len(pieces) for pieces in self.pieces.values())


def opponent(color: str) -> str:
    return "b" if color == "w" else "w"


def square_is_dark(file: int, rank: int) -> bool:
    """a1 is a dark square, so even file+rank sums are dark."""
    return (file + rank) % 2 == 0


# --------------------------------------------------------------------------- #
#                              Material predicates                            #
# --------------------------------------------------------------------------- #


def two_rooks_vs_bare(pos: Position) -> bool:
    solver = pos.solver
    return pos.count(solver, "R") >= 2 and pos.non_king(opponent(solver)) == []


def queen_vs_bare(pos: Position) -> bool:
    solver = pos.solver
    return (
        pos.count(solver, "Q") == 1
        and pos.count(solver, "R") == 0
        and pos.non_king(opponent(solver)) == []
    )


def single_rook_vs_bare(pos: Position) -> bool:
    solver = pos.solver
    return (
        pos.count(solver, "R") == 1
        and pos.count(solver, "Q") == 0
        and pos.non_king(opponent(solver)) == []
    )


def sparse_kings(pos: Position) -> bool:
    """Bare-ish endings where a stalemate trap is possible."""
    return pos.total_pieces() <= 7 and all(
        len(pos.non_king(color)) <= 2 for color in ("w", "b")
    )


def kings_and_pawns(pos: Position) -> bool:
    return all(kind in ("K", "P") for color in ("w", "b") for kind in pos.kinds(color))


def both_sides_advanced_pawn(pos: Position) -> bool:
    """Both sides have a pawn past the middle: a race, not a static ending."""
    white = any(rank >= 4 for rank in pos.pawn_ranks("w"))
    black = any(rank <= 3 for rank in pos.pawn_ranks("b"))
    return white and black


def two_queens(pos: Position) -> bool:
    return pos.count("w", "Q") >= 1 and pos.count("b", "Q") >= 1


def rook_each_side(pos: Position) -> bool:
    return all(pos.count(color, "R") == 1 for color in ("w", "b"))


def solver_pawn_on_seventh(pos: Position) -> bool:
    solver = pos.solver
    rank = 6 if solver == "w" else 1
    return rank in pos.pawn_ranks(solver)


def solver_advanced_pawn(pos: Position) -> bool:
    solver = pos.solver
    if solver == "w":
        return any(rank >= 4 for rank in pos.pawn_ranks(solver))
    return any(rank <= 3 for rank in pos.pawn_ranks(solver))


def rook_file_pawn_only(pos: Position) -> bool:
    """Exactly one pawn on the board, and it is an a- or h-pawn."""
    squares = pos.squares("w", "P") + pos.squares("b", "P")
    return len(squares) == 1 and squares[0][0] in (0, 7)


def pawns_on_one_wing(pos: Position) -> bool:
    files = [file for color in ("w", "b") for file, _ in pos.squares(color, "P")]
    if len(files) < 4:
        return False
    return all(file <= 3 for file in files) or all(file >= 4 for file in files)


def opposite_coloured_bishops(pos: Position) -> bool:
    """Bishops only (plus pawns), one each, on different square colours."""
    result = []
    for color in ("w", "b"):
        if pos.count(color, "B") != 1 or pos.count(color, "N") != 0:
            return False
        if pos.count(color, "R") or pos.count(color, "Q"):
            return False
        (file, rank), = pos.squares(color, "B")
        result.append(square_is_dark(file, rank))
    return result[0] != result[1]


def queen_vs_seventh_pawn(pos: Position) -> bool:
    """Queen (no other pieces) against king + a pawn one step from promoting."""
    solver = pos.solver
    defender = opponent(solver)
    if pos.count(solver, "Q") != 1 or len(pos.non_king(solver)) != 1:
        return False
    if pos.count(defender, "P") != 1 or len(pos.non_king(defender)) != 1:
        return False
    # A white pawn on the 7th sits on rank index 6; a black one on rank index 1.
    return pos.pawn_ranks(defender) == [6 if defender == "w" else 1]


def wrong_coloured_rook_pawn(pos: Position) -> bool:
    """Bishop + rook pawn whose promotion square is the bishop's wrong colour."""
    if not rook_file_pawn_only(pos):
        return False
    color = "w" if pos.count("w", "P") == 1 else "b"
    if pos.count(color, "B") != 1:
        return False
    (pawn_file, _), = pos.squares(color, "P")
    (bishop_file, bishop_rank), = pos.squares(color, "B")
    promotion_rank = 7 if color == "w" else 0
    return square_is_dark(pawn_file, promotion_rank) != square_is_dark(
        bishop_file, bishop_rank
    )


def two_bishops(pos: Position) -> bool:
    """Two bishops against a side with no bishops or knights."""
    for color in ("w", "b"):
        if pos.count(color, "B") == 2 and pos.count(color, "N") == 0:
            other = opponent(color)
            return pos.count(other, "B") == 0 and pos.count(other, "N") == 0
    return False


def bishop_and_knight_vs_bare(pos: Position) -> bool:
    for color in ("w", "b"):
        if pos.count(color, "B") == 1 and pos.count(color, "N") == 1:
            if pos.non_king(opponent(color)) == []:
                return True
    return False


def complex_rook_endgame(pos: Position) -> bool:
    return all(
        pos.count(color, "R") >= 1 and pos.count(color, "P") >= 3 for color in ("w", "b")
    )


def crowded_minor_endgame(pos: Position) -> bool:
    minors = sum(pos.count(color, kind) for color in ("w", "b") for kind in ("B", "N"))
    pawns = sum(pos.count(color, "P") for color in ("w", "b"))
    return minors >= 2 and pawns >= 8


def two_weaknesses(pos: Position) -> bool:
    return all(
        len(pos.non_king(color)) >= 2 and pos.count(color, "P") >= 3
        for color in ("w", "b")
    )


# --------------------------------------------------------------------------- #
#                                   Modules                                   #
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Module:
    module_id: str
    name: str
    concept: str
    match: str  # "theme" | "theme+material" | "proxy"
    themes_all: frozenset[str] = frozenset()
    themes_any: frozenset[str] = frozenset()
    themes_none: frozenset[str] = frozenset()
    material: Callable[[Position], bool] | None = None

    def accepts(self, themes: frozenset[str], pos: Position) -> bool:
        if self.themes_all and not self.themes_all <= themes:
            return False
        if self.themes_any and not (self.themes_any & themes):
            return False
        if self.themes_none & themes:
            return False
        return self.material is None or self.material(pos)


def _mixed(tier: int) -> Module:
    return Module(
        "mixed",
        f"Other tier-{tier} endgames",
        f"Tier {tier} · remaining endgame tactics",
        "theme",
        themes_any=ENDGAME_THEMES,
    )


def minor_vs_bare(pos: Position) -> bool:
    """One bishop or knight against a bare king."""
    for color in ("w", "b"):
        pieces = pos.non_king(color)
        if len(pieces) == 1 and pieces[0] in ("B", "N") and not pos.non_king(opponent(color)):
            return True
    return False


def queen_vs_minor(pos: Position) -> bool:
    """Queen against a lone bishop or knight."""
    for color in ("w", "b"):
        if pos.count(color, "Q") == 1 and len(pos.non_king(color)) == 1:
            other = pos.non_king(opponent(color))
            if len(other) == 1 and other[0] in ("B", "N"):
                return True
    return False


def _minor_vs_pawns(pos: Position, kind: str) -> bool:
    for color in ("w", "b"):
        other = opponent(color)
        if pos.non_king(color) == [kind] and pos.count(other, "P") >= 1:
            if not [piece for piece in pos.non_king(other) if piece != "P"]:
                return True
    return False


def bishop_vs_pawn(pos: Position) -> bool:
    return _minor_vs_pawns(pos, "B")


def knight_vs_pawn(pos: Position) -> bool:
    return _minor_vs_pawns(pos, "N")


def rook_vs_pawn(pos: Position) -> bool:
    for color in ("w", "b"):
        other = opponent(color)
        if pos.non_king(color) == ["R"] and pos.count(other, "P") >= 1:
            if not [piece for piece in pos.non_king(other) if piece != "P"]:
                return True
    return False


def king_and_two_pawns(pos: Position) -> bool:
    for color in ("w", "b"):
        if len(pos.non_king(color)) == 2 and pos.count(color, "P") == 2:
            if not pos.non_king(opponent(color)):
                return True
    return False


def rook_two_pawns_vs_rook(pos: Position) -> bool:
    for color in ("w", "b"):
        other = opponent(color)
        if (
            pos.count(color, "R") == 1
            and pos.count(color, "P") == 2
            and len(pos.non_king(color)) == 3
            and pos.count(other, "R") == 1
            and len(pos.non_king(other)) == 1
        ):
            return True
    return False


def rook_and_pawn_vs_rook(pos: Position) -> bool:
    for color in ("w", "b"):
        other = opponent(color)
        if (
            pos.count(color, "R") == 1
            and pos.count(color, "P") >= 1
            and pos.count(other, "R") == 1
            and len(pos.non_king(other)) == 1
        ):
            return True
    return False


def queen_vs_rook_and_pawn(pos: Position) -> bool:
    for color in ("w", "b"):
        other = opponent(color)
        if (
            pos.count(color, "Q") == 1
            and len(pos.non_king(color)) == 1
            and pos.count(other, "R") == 1
            and pos.count(other, "P") == 1
            and len(pos.non_king(other)) == 2
        ):
            return True
    return False


def queen_pawn_vs_rook_two_pawns(pos: Position) -> bool:
    for color in ("w", "b"):
        other = opponent(color)
        if (
            pos.count(color, "Q") == 1
            and pos.count(color, "P") == 1
            and len(pos.non_king(color)) == 2
            and pos.count(other, "R") == 1
            and pos.count(other, "P") == 2
            and len(pos.non_king(other)) == 3
        ):
            return True
    return False


def bishop_and_pawn_vs_bishop(pos: Position) -> bool:
    for color in ("w", "b"):
        other = opponent(color)
        if (
            pos.count(color, "B") == 1
            and pos.count(color, "P") >= 1
            and pos.count(other, "B") == 1
            and len(pos.non_king(other)) == 1
        ):
            return True
    return False


def knight_and_rook_pawn(pos: Position) -> bool:
    if not rook_file_pawn_only(pos):
        return False
    for color in ("w", "b"):
        if (
            pos.count(color, "N") == 1
            and pos.count(color, "P") == 1
            and not pos.non_king(opponent(color))
        ):
            return True
    return False


def queens_and_pawns(pos: Position) -> bool:
    return (
        pos.count("w", "Q") >= 1
        and pos.count("b", "Q") >= 1
        and pos.count("w", "P") + pos.count("b", "P") >= 2
    )


def knight_pawns(pos: Position) -> bool:
    return (
        pos.count("w", "N") >= 1
        and pos.count("b", "N") >= 1
        and pos.count("w", "P") + pos.count("b", "P") >= 4
    )


def build_modules() -> dict[int, tuple[Module, ...]]:
    """Curated module table. Order is priority: first match wins within a tier."""
    return {
        1: (
            Module(
                "staircase",
                "The Staircase (two-rook ladder)",
                "Tier 1 · basic mates",
                "theme+material",
                themes_any=MATE_THEMES,
                material=two_rooks_vs_bare,
            ),
            Module(
                "the-box",
                "The Box (queen and rook mates)",
                "Tier 1 · basic mates",
                "theme+material",
                themes_any=MATE_THEMES,
                material=lambda pos: queen_vs_bare(pos) or single_rook_vs_bare(pos),
            ),
            Module(
                "stalemate-awareness",
                "Stalemate awareness",
                "Tier 1 · stalemate traps",
                "proxy",
                themes_any=frozenset({"quietMove", "defensiveMove", "zugzwang"}),
                material=sparse_kings,
            ),
        ),
        2: (
            Module(
                "what-can-mate",
                "What can (or cannot) mate vs a lone king",
                "Tier 2 · mating material",
                "theme+material",
                themes_any=MATE_THEMES,
                material=minor_vs_bare,
            ),
            Module(
                "minor-vs-queen",
                "Minor piece vs queen",
                "Tier 2 · queen technique",
                "theme+material",
                themes_all=frozenset({"queenEndgame"}),
                material=queen_vs_minor,
            ),
            Module(
                "use-your-king",
                "Use your king!",
                "Tier 2 · king activity",
                "proxy",
                themes_any=frozenset({"quietMove", "defensiveMove"}),
                material=kings_and_pawns,
            ),
            Module(
                "direct-opposition",
                "Direct opposition",
                "Tier 2 · king play",
                "proxy",
                themes_any=frozenset({"zugzwang", "quietMove"}),
                material=kings_and_pawns,
            ),
            Module(
                "rook-pawn-draws",
                "Rook-pawn draws",
                "Tier 2 · drawing resources",
                "theme+material",
                themes_any=frozenset({"pawnEndgame", "rookEndgame"}),
                material=rook_file_pawn_only,
            ),
        ),
        3: (
            Module(
                "kp-king-in-front",
                "King and pawn vs lone king",
                "Tier 3 · king in front",
                "proxy",
                themes_all=frozenset({"pawnEndgame"}),
                material=kings_and_pawns,
            ),
            Module(
                "rook-pawn-rules",
                "Rook-pawns and non-rook pawn rules",
                "Tier 3 · pawn rules",
                "proxy",
                themes_any=frozenset({"pawnEndgame", "advancedPawn"}),
                material=rook_file_pawn_only,
            ),
            Module(
                "breakthrough",
                "The fox in the chicken coup & the deep freeze",
                "Tier 3 · breakthroughs",
                "proxy",
                themes_any=frozenset({"pawnEndgame", "promotion"}),
                material=kings_and_pawns,
            ),
            Module(
                "bishop-vs-pawn",
                "Bishop vs lone pawn",
                "Tier 3 · minor vs pawn",
                "theme+material",
                themes_all=frozenset({"bishopEndgame"}),
                material=bishop_vs_pawn,
            ),
            Module(
                "knight-vs-pawn",
                "Knight vs lone pawn",
                "Tier 3 · minor vs pawn",
                "theme+material",
                themes_all=frozenset({"knightEndgame"}),
                material=knight_vs_pawn,
            ),
            Module(
                "rook-vs-pawn",
                "Rook vs lone pawn",
                "Tier 3 · rook vs pawn",
                "theme+material",
                themes_all=frozenset({"rookEndgame"}),
                material=rook_vs_pawn,
            ),
        ),
        4: (
            Module(
                "kp-opposition",
                "King and pawn: the opposition tussle",
                "Tier 4 · king technique",
                "proxy",
                themes_any=frozenset({"quietMove", "zugzwang"}),
                material=kings_and_pawns,
            ),
            Module(
                "pawn-structures",
                "Doubled pawns, square of the pawn, outside passers",
                "Tier 4 · pawn structures",
                "proxy",
                themes_any=frozenset({"pawnEndgame", "advancedPawn"}),
                material=kings_and_pawns,
            ),
            Module(
                "wrong-bishop-rook-pawn",
                "Bishop and wrong-coloured rook-pawn vs king",
                "Tier 4 · bishop endings",
                "theme+material",
                themes_all=frozenset({"bishopEndgame"}),
                material=wrong_coloured_rook_pawn,
            ),
            Module(
                "knight-rook-pawn",
                "Knight and rook-pawn on the 6th or 7th",
                "Tier 4 · knight endings",
                "theme+material",
                themes_all=frozenset({"knightEndgame"}),
                material=knight_and_rook_pawn,
            ),
            Module(
                "opposite-bishops",
                "Bishops of opposite colours",
                "Tier 4 · bishop endings",
                "theme+material",
                themes_all=frozenset({"bishopEndgame"}),
                material=opposite_coloured_bishops,
            ),
            Module(
                "lucena",
                "The Lucena position (building the bridge)",
                "Tier 4 · rook endings",
                "proxy",
                themes_all=frozenset({"rookEndgame"}),
                material=lambda pos: rook_each_side(pos) and solver_pawn_on_seventh(pos),
            ),
            Module(
                "philidor",
                "The Philidor position",
                "Tier 4 · rook endings",
                "proxy",
                themes_all=frozenset({"rookEndgame"}),
                themes_any=frozenset({"defensiveMove", "quietMove", "zugzwang"}),
                material=lambda pos: rook_each_side(pos) and not solver_pawn_on_seventh(pos),
            ),
            Module(
                "king-cutting",
                "Trapping the king away from the action",
                "Tier 4 · rook endings",
                "proxy",
                themes_all=frozenset({"rookEndgame"}),
                themes_any=frozenset({"quietMove", "advancedPawn"}),
                material=rook_each_side,
            ),
            Module(
                "queen-vs-pawn",
                "Queen vs pawn on the 6th and 7th",
                "Tier 4 · queen endings",
                "theme+material",
                themes_all=frozenset({"queenEndgame"}),
                material=queen_vs_seventh_pawn,
            ),
        ),
        5: (
            Module(
                "kp-two-pawns",
                "King and two healthy pawns vs lone king",
                "Tier 5 · pawn endings",
                "theme+material",
                themes_all=frozenset({"pawnEndgame"}),
                material=king_and_two_pawns,
            ),
            Module(
                "triangulation",
                "Triangulation and outflanking",
                "Tier 5 · king technique",
                "proxy",
                themes_all=frozenset({"zugzwang"}),
                material=kings_and_pawns,
            ),
            Module(
                "rook-two-connected",
                "Rook and two connected pawns vs rook",
                "Tier 5 · rook endings",
                "theme+material",
                themes_all=frozenset({"rookEndgame"}),
                material=rook_two_pawns_vs_rook,
            ),
            Module(
                "seventh-rank",
                "All hail the 7th rank!",
                "Tier 5 · rook endings",
                "proxy",
                themes_all=frozenset({"rookEndgame"}),
                themes_any=frozenset({"advancedPawn", "promotion"}),
                material=rook_each_side,
            ),
            Module(
                "two-bishops",
                "Two bishops vs lone king",
                "Tier 5 · minor pieces",
                "theme+material",
                themes_all=frozenset({"bishopEndgame"}),
                material=two_bishops,
            ),
            Module(
                "opposite-bishops-hold",
                "Opposite bishops, two pawns down",
                "Tier 5 · bishop endings",
                "theme+material",
                themes_all=frozenset({"bishopEndgame"}),
                material=opposite_coloured_bishops,
            ),
        ),
        6: (
            Module(
                "strange-races",
                "Strange races",
                "Tier 6 · pawn endings",
                "proxy",
                themes_all=frozenset({"pawnEndgame"}),
                material=kings_and_pawns,
            ),
            Module(
                "lucena-rook-pawn",
                "Lucena with a rook-pawn",
                "Tier 6 · rook endings",
                "proxy",
                themes_all=frozenset({"rookEndgame"}),
                material=lambda pos: rook_each_side(pos) and rook_file_pawn_only(pos),
            ),
            Module(
                "rook-in-front",
                "Rook in front of its 7th-rank pawn",
                "Tier 6 · rook endings",
                "theme+material",
                themes_all=frozenset({"rookEndgame"}),
                material=lambda pos: rook_and_pawn_vs_rook(pos)
                and solver_pawn_on_seventh(pos),
            ),
            Module(
                "rook-pawn-4th-5th",
                "Rook and pawn (4th/5th) vs rook",
                "Tier 6 · rook endings",
                "theme+material",
                themes_all=frozenset({"rookEndgame"}),
                material=rook_and_pawn_vs_rook,
            ),
            Module(
                "opposite-bishops-passers",
                "Opposite bishops: two passers vs lone bishop",
                "Tier 6 · bishop endings",
                "theme+material",
                themes_all=frozenset({"bishopEndgame"}),
                material=opposite_coloured_bishops,
            ),
            Module(
                "bishop-fortress",
                "Fortresses in bishop-up endgames",
                "Tier 6 · bishop endings",
                "theme+material",
                themes_all=frozenset({"bishopEndgame"}),
                themes_any=frozenset({"defensiveMove", "quietMove"}),
                material=bishop_and_pawn_vs_bishop,
            ),
            Module(
                "queen-tricks",
                "Trick wins vs rook- and bishop-pawns on the 7th",
                "Tier 6 · queen endings",
                "theme+material",
                themes_all=frozenset({"queenEndgame"}),
                material=queen_vs_seventh_pawn,
            ),
        ),
        7: (
            Module(
                "flowchart",
                "The flowchart",
                "Tier 7 · rook endings",
                "proxy",
                themes_all=frozenset({"rookEndgame"}),
                material=rook_each_side,
            ),
            Module(
                "rook-two-passers",
                "Rook and two connected passers vs rook and pawn",
                "Tier 7 · rook endings",
                "theme+material",
                themes_all=frozenset({"rookEndgame"}),
                material=rook_two_pawns_vs_rook,
            ),
            Module(
                "philidor-gone-bad",
                "When a Philidor goes bad",
                "Tier 7 · rook endings",
                "proxy",
                themes_all=frozenset({"rookEndgame"}),
                themes_any=frozenset({"defensiveMove", "quietMove"}),
                material=rook_each_side,
            ),
            Module(
                "one-side-pawns",
                "Pawns on one side of the board",
                "Tier 7 · rook endings",
                "theme+material",
                themes_all=frozenset({"rookEndgame"}),
                material=lambda pos: rook_each_side(pos) and pawns_on_one_wing(pos),
            ),
            Module(
                "bishop-same-colour",
                "Bishop and pawn(s) vs lone bishop (same colour)",
                "Tier 7 · bishop endings",
                "theme+material",
                themes_all=frozenset({"bishopEndgame"}),
                material=bishop_and_pawn_vs_bishop,
            ),
            Module(
                "queen-blockade-rook-pawn",
                "Blockade: queen vs rook and pawn",
                "Tier 7 · queen endings",
                "theme+material",
                themes_all=frozenset({"queenEndgame"}),
                material=queen_vs_rook_and_pawn,
            ),
            Module(
                "queen-blockade-rook-two-pawns",
                "Blockade: queen and pawn vs rook and two pawns",
                "Tier 7 · queen endings",
                "theme+material",
                themes_all=frozenset({"queenEndgame"}),
                material=queen_pawn_vs_rook_two_pawns,
            ),
        ),
        8: (
            Module(
                "cat-and-mouse",
                "Cat and mouse",
                "Tier 8 · manoeuvring",
                "proxy",
                themes_any=frozenset({"queenRookEndgame", "quietMove"}),
                material=lambda pos: queens_and_pawns(pos) or two_weaknesses(pos),
            ),
            Module(
                "two-weaknesses",
                "The principle of two weaknesses",
                "Tier 8 · positional endings",
                "proxy",
                themes_any=frozenset({"quietMove", "zugzwang", "defensiveMove"}),
                material=two_weaknesses,
            ),
            Module(
                "confusing-kp",
                "All king and pawn endgames are confusing!",
                "Tier 8 · pawn endings",
                "proxy",
                themes_all=frozenset({"pawnEndgame"}),
                themes_any=frozenset({"veryLong", "long"}),
                material=kings_and_pawns,
            ),
            Module(
                "pleasures-knight",
                "The pleasures of a knight",
                "Tier 8 · knight endings",
                "theme+material",
                themes_all=frozenset({"knightEndgame"}),
                material=knight_pawns,
            ),
            Module(
                "king-fighting",
                "The king is a fighting piece!",
                "Tier 8 · king activity",
                "proxy",
                themes_any=frozenset({"quietMove", "defensiveMove"}),
                material=sparse_kings,
            ),
            Module(
                "queen-pawn-endgames",
                "Queen and pawn endgames",
                "Tier 8 · queen endings",
                "theme+material",
                themes_all=frozenset({"queenEndgame"}),
                material=queens_and_pawns,
            ),
        ),
    }


# --------------------------------------------------------------------------- #
#                                 Ingestion                                   #
# --------------------------------------------------------------------------- #


@dataclass
class Row:
    puzzle_id: str
    fen: str
    moves: str
    rating: int
    rating_deviation: float
    popularity: int
    plays: int
    themes: list[str]
    game_url: str
    opening_tags: list[str]

    def as_json(self) -> dict:
        payload = {
            "puzzle_id": self.puzzle_id,
            "fen": self.fen,
            "moves": self.moves,
            "rating": self.rating,
            "rating_chesscom": self.rating + CHESSCOM_SHIFT,
            "rating_deviation": self.rating_deviation,
            "popularity": self.popularity,
            "plays": self.plays,
            "themes": self.themes,
            "solution_moves": solution_move_count(self.moves),
        }
        if self.game_url:
            payload["game_url"] = self.game_url
        if self.opening_tags:
            payload["opening_tags"] = self.opening_tags
        return payload


def solution_move_count(moves: str) -> int:
    """Moves the solver must find; Lichess sequences start with the setup move."""
    return len(moves.split()) // 2


def open_input(path: str) -> TextIO:
    if path == "-":
        return sys.stdin
    suffix = Path(path).suffix.lower()
    if suffix == ".gz":
        return gzip.open(path, "rt", encoding="utf-8-sig", newline="")
    if suffix == ".zst":
        try:
            import zstandard  # optional third-party package; not stdlib on 3.13
        except ImportError:
            raise SystemExit(
                "Cannot read .zst with this Python. Decompress it first:\n"
                "  zstd -d lichess_db_puzzle.csv.zst\n"
                "then pass the .csv."
            ) from None
        stream = zstandard.ZstdDecompressor().stream_reader(
            open(path, "rb"), read_across_frames=True
        )
        return io.TextIOWrapper(stream, encoding="utf-8-sig", newline="")
    return open(path, "rt", encoding="utf-8-sig", newline="")


def column_map(header: list[str]) -> dict[str, int]:
    columns = {name.strip(): index for index, name in enumerate(header)}
    missing = [name for name in REQUIRED_COLUMNS if name not in columns]
    if missing:
        raise SystemExit(f"CSV header is missing {', '.join(missing)}; found: {', '.join(header)}")
    return columns


def parse_row(values: list[str], columns: dict[str, int]) -> Row | None:
    """Structural parse only. Returns None for rows we cannot use at all."""
    try:
        puzzle_id = values[columns["PuzzleId"]].strip()
        fen = values[columns["FEN"]].strip()
        moves = " ".join(values[columns["Moves"]].split())
        rating = int(float(values[columns["Rating"]]))
    except (IndexError, ValueError):
        return None
    if not puzzle_id or not fen or not moves:
        return None

    def optional(name: str) -> str:
        index = columns.get(name)
        return values[index].strip() if index is not None and index < len(values) else ""

    def number(name: str, fallback: float = 0.0) -> float:
        raw = optional(name)
        try:
            return float(raw) if raw else fallback
        except ValueError:
            return fallback

    return Row(
        puzzle_id=puzzle_id,
        fen=fen,
        moves=moves,
        rating=rating,
        rating_deviation=number("RatingDeviation"),
        popularity=int(number("Popularity")),
        plays=int(number("NbPlays")),
        themes=sorted(set(optional("Themes").split())),
        game_url=optional("GameUrl"),
        opening_tags=sorted(set(optional("OpeningTags").split())),
    )


def tier_for(rating: int) -> int | None:
    for tier, low, high, _ in TIER_BANDS:
        if low <= rating <= high:
            return tier
    return None


def walk_rows(rows: Iterable[list[str]], columns: dict[str, int]) -> Iterator[Row | None]:
    """Yield parsed rows (None for unusable ones) without materialising the file."""
    for values in rows:
        if not values:
            continue
        yield parse_row(values, columns)


class Bucket:
    """Bounded top-N collector: memory is O(per_module), not O(file)."""

    __slots__ = (
        "module",
        "capacity",
        "heap",
        "ids",
        "considered",
        "duplicates",
        "below_cut",
    )

    def __init__(self, module: Module, capacity: int) -> None:
        self.module = module
        self.capacity = capacity
        self.heap: list[tuple[int, int, int, Row]] = []
        self.ids: set[str] = set()
        self.considered = 0
        self.duplicates = 0
        self.below_cut = 0

    def offer(self, row: Row, sequence: int) -> None:
        self.considered += 1
        if row.puzzle_id in self.ids:
            self.duplicates += 1
            return
        key = (row.popularity, row.plays, sequence)
        if len(self.heap) < self.capacity:
            heapq.heappush(self.heap, (key[0], key[1], key[2], row))
            self.ids.add(row.puzzle_id)
            return
        worst = (self.heap[0][0], self.heap[0][1])
        if key[:2] <= worst:
            self.below_cut += 1
            return
        evicted = heapq.heapreplace(self.heap, (key[0], key[1], key[2], row))
        self.ids.discard(evicted[3].puzzle_id)
        self.ids.add(row.puzzle_id)

    def ordered(self) -> list[Row]:
        return [
            entry[3]
            for entry in sorted(self.heap, key=lambda entry: (-entry[0], -entry[1], entry[3].puzzle_id))
        ]


# --------------------------------------------------------------------------- #
#                                    Main                                     #
# --------------------------------------------------------------------------- #


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build a six-tier endgame curriculum from the Lichess puzzle database.",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument(
        "--input",
        "-i",
        help="CSV, .gz (or .zst with the zstandard package), or - for stdin",
    )
    parser.add_argument(
        "--out",
        default="endgame_curriculum_puzzles.json",
        help="Output JSON path",
    )
    parser.add_argument("--per-module", type=int, default=50, help="Puzzles kept per module")
    parser.add_argument("--min-popularity", type=int, default=80, help="Lichess popularity floor")
    parser.add_argument("--max-rd", type=float, default=100, help="Rating-deviation ceiling")
    parser.add_argument("--min-plays", type=int, default=50, help="Minimum Lichess plays")
    parser.add_argument(
        "--min-solution-moves",
        type=int,
        default=0,
        help="Drop puzzles needing fewer solver moves (1 excludes one-move puzzles)",
    )
    parser.add_argument("--max-rows", type=int, default=0, help="Stop after N rows (0 = all)")
    parser.add_argument("--dry-run", action="store_true", help="Report without writing JSON")
    parser.add_argument(
        "--list-modules", action="store_true", help="Print the module table and exit"
    )
    parser.add_argument("--quiet", action="store_true", help="Suppress progress lines")
    args = parser.parse_args(argv)
    if args.per_module < 1:
        parser.error("--per-module must be at least 1")
    if not args.input and not args.list_modules:
        parser.error("--input is required")
    return args


def print_modules(modules: dict[int, tuple[Module, ...]]) -> None:
    for tier, low, high, label in TIER_BANDS:
        print(f"Tier {tier}  {low}-{high}  {label}")
        for module in modules[tier]:
            print(f"  {module.module_id:<28} {module.match:<16} {module.name}")


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    modules = build_modules()
    if args.list_modules:
        print_modules(modules)
        return 0

    started = time.monotonic()
    buckets = {
        tier: [Bucket(module, args.per_module) for module in modules[tier]] for tier in modules
    }

    stats = {
        "rows_read": 0,
        "endgame_rows": 0,
        "selected": 0,
        "rejected_structure": 0,
        "outside_bands": 0,
        "below_quality": 0,
        "too_few_moves": 0,
        "duplicates": 0,
        "below_module_cut": 0,
        "unclassified": 0,
    }
    quality_skips: dict[str, int] = {"popularity": 0, "rd": 0, "plays": 0}

    with open_input(args.input) as stream:
        reader = csv.reader(stream)
        try:
            header = next(reader)
        except StopIteration:
            raise SystemExit("Input is empty.")
        columns = column_map(header)

        for row in walk_rows(reader, columns):
            if args.max_rows and stats["rows_read"] >= args.max_rows:
                break
            stats["rows_read"] += 1
            if row is None:
                stats["rejected_structure"] += 1
                continue

            themes = frozenset(row.themes)
            if not (themes & ENDGAME_THEMES):
                continue
            stats["endgame_rows"] += 1

            if row.popularity < args.min_popularity:
                quality_skips["popularity"] += 1
                stats["below_quality"] += 1
                continue
            if 0 < args.max_rd < row.rating_deviation:
                quality_skips["rd"] += 1
                stats["below_quality"] += 1
                continue
            if row.plays < args.min_plays:
                quality_skips["plays"] += 1
                stats["below_quality"] += 1
                continue
            if args.min_solution_moves and solution_move_count(row.moves) < args.min_solution_moves:
                stats["too_few_moves"] += 1
                continue

            tier = tier_for(row.rating)
            if tier is None:
                stats["outside_bands"] += 1
                continue
            try:
                position = Position.from_fen(row.fen)
            except ValueError:
                stats["rejected_structure"] += 1
                continue

            target = next(
                (bucket for bucket in buckets[tier] if bucket.module.accepts(themes, position)),
                None,
            )
            if target is None:
                stats["unclassified"] += 1
                continue
            target.offer(row, stats["rows_read"])

            if not args.quiet and stats["rows_read"] % 250_000 == 0:
                print(
                    f"… {stats['rows_read']:,} rows, {stats['endgame_rows']:,} endgame",
                    file=sys.stderr,
                    flush=True,
                )

    stats["duplicates"] = sum(bucket.duplicates for tier in buckets for bucket in buckets[tier])
    stats["below_module_cut"] = sum(bucket.below_cut for tier in buckets for bucket in buckets[tier])

    tiers_payload = []
    for tier, low, high, label in TIER_BANDS:
        module_payload = []
        for bucket in buckets[tier]:
            rows = bucket.ordered()
            stats["selected"] += len(rows)
            module_payload.append(
                {
                    "module_id": bucket.module.module_id,
                    "name": bucket.module.name,
                    "concept": bucket.module.concept,
                    "match": bucket.module.match,
                    "count": len(rows),
                    "target": args.per_module,
                    "shortfall": max(0, args.per_module - len(rows)),
                    "eligible_seen": bucket.considered,
                    "puzzles": [row.as_json() for row in rows],
                }
            )
        tiers_payload.append(
            {
                "tier": tier,
                "slug": f"tier-{tier}",
                "name": label,
                "rating": {"min": low, "max": high, "scale": "lichess"},
                "module_count": len(module_payload),
                "puzzle_count": sum(entry["count"] for entry in module_payload),
                "modules": module_payload,
            }
        )

    payload = {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": {
            "file": args.input,
            "database": "lichess-open-puzzle-database",
            "endgame_themes": sorted(ENDGAME_THEMES),
        },
        "selection": {
            "per_module": args.per_module,
            "min_popularity": args.min_popularity,
            "max_rating_deviation": args.max_rd,
            "min_plays": args.min_plays,
            "min_solution_moves": args.min_solution_moves,
            "ranked_by": ["popularity", "plays", "puzzle_id"],
        },
        "ratings": {
            "source_scale": "lichess",
            "chesscom_offset": CHESSCOM_SHIFT,
            "note": "rating is the CSV value; rating_chesscom adds the app's +200 shift.",
        },
        "totals": {
            **stats,
            "quality_skips": quality_skips,
            "elapsed_seconds": round(time.monotonic() - started, 2),
        },
        "tiers": tiers_payload,
    }

    summary = {
        "rows_read": stats["rows_read"],
        "endgame_rows": stats["endgame_rows"],
        "selected": stats["selected"],
        "per_tier": {tier["tier"]: tier["puzzle_count"] for tier in tiers_payload},
        "shortfalls": {
            f"tier-{tier['tier']}/{module['module_id']}": module["shortfall"]
            for tier in tiers_payload
            for module in tier["modules"]
            if module["shortfall"]
        },
    }
    print(json.dumps(summary, indent=2))

    if args.dry_run:
        print("Dry run — no file written.", file=sys.stderr)
        return 0

    out_path = Path(args.out)
    if out_path.parent and not out_path.parent.exists():
        out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {stats['selected']} puzzles to {out_path}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
