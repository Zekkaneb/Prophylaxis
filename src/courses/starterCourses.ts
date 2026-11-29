/**
 * The courses everybody starts with.
 *
 * These are compiled into the app instead of living in IndexedDB: they are the
 * same for every visitor, signed in or not, so a new device opens Courses and
 * finds something to read rather than an empty drop zone. They are parsed by the
 * same importer as a uploaded PGN (`parseCoursePgn`), so they behave exactly
 * like a course the user brought themselves — chapters, notes, side lines,
 * reading progress, drills — with one difference: they cannot be deleted or
 * edited, because they are not this device's records.
 *
 * Keep them short and beginner-shaped: a rule per move, one plan per chapter.
 */

export interface StarterCourse {
  /** Fixed id, prefixed `starter-` so the service can recognise it. */
  course_id: string;
  title: string;
  /** The side the study is written for; the quiz asks for that side's moves. */
  repertoire_color: 'w' | 'b';
  source_name: string;
  pgn: string;
}

export const STARTER_COURSES: readonly StarterCourse[] = [
  {
    course_id: 'starter-opening-principles',
    title: 'First Steps — Opening Principles',
    repertoire_color: 'w',
    source_name: 'Included with Prophylaxis',
    pgn: `[Event "First Steps"]
[ChapterName "The three opening rules"]
[White "You"]
[Black "Opponent"]
[Result "*"]

1. e4 {Rule one: take the centre. A pawn on e4 gives the queen and both bishops a
square to work from.} e5 {Black answers in the same file — both sides are
arguing over the same four squares.} 2. Nf3 {Rule two: knights before bishops.
The knight goes to its best square straight away; a bishop has two good squares
and can wait.} Nc6 {Black develops toward the centre too, not to the edge.}
3. Bc4 {The Italian bishop, aimed at f7 — the weakest square in Black's camp.}
Bc5 {Black mirrors it, watching f2.} 4. c3 {A quiet move with a plan: d4 is
coming and the d4 pawn will be protected.} Nf6 {Black hits e4 while developing:
two jobs with one move.} (4... Qe7 {The old way: it defends e5 but blocks the
bishop and the rook.}) 5. d3 {Holds e4 and keeps the centre solid.} d6 {Black
does the same and opens a path for the c8 bishop.} 6. O-O {Rule three: get the
king out of the middle before the lines open.} O-O {Both kings are safe, so the
middlegame can start.} 7. Re1 {The rook goes to the file that will open first.}
a6 {Stops Nb5 and Bb5 ideas on the queenside.} *

[Event "First Steps"]
[ChapterName "A system you can play tomorrow"]
[White "You"]
[Black "Opponent"]
[Result "*"]

1. d4 {Another first move with the same idea: a pawn in the centre.} d5 {Black
meets it head-on.} 2. Nf3 {Develop, and keep c4 in reserve.} Nf6 {Black
develops and watches e4.} 3. Bf4 {The London bishop: outside the pawn chain
before e3 closes the door on it.} e6 {Black frees the f8 bishop.} 4. e3 {Now
the bishop is out, e3 supports d4 without shutting anything in.} Bd6 {Black
offers to trade the good bishop.} 5. Bg3 {Step aside. In this structure the
bishop is worth more than the knight that would take it.} O-O {Black castles.}
6. Bd3 {The bishop points at h7, where the pawn in front of the king lives.}
c5 {The standard strike at White's centre.} 7. c3 {Hold d4 and keep the c-file
closed to Black's rook.} Nc6 {Black adds a third attacker to d4.} *`,
  },
  {
    course_id: 'starter-italian',
    title: 'Italian Game — White',
    repertoire_color: 'w',
    source_name: 'Included with Prophylaxis',
    pgn: `[Event "Italian Game"]
[ChapterName "Giuoco Pianissimo"]
[White "You"]
[Black "Opponent"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 {The Italian: the bishop on c4 is the whole point of
the opening. It stares at f7 and makes Black think about castling.} Bc5 {Black
copies the idea on f2.} 4. c3 {Prepares d4, and gives the bishop a retreat to c2
if Black ever plays ...Na5.} Nf6 {Black develops and hits e4.} 5. d3 {The quiet
Italian. d4 waits until Black has committed a square.} d6 {Black keeps the
centre closed.} 6. O-O O-O 7. Re1 {The rook takes the file that opens when d4
finally comes.} a6 {Stops Nb5 and prepares ...b5, the queenside expansion.}
(7... d5 {The freeing break — but only once Black's development is finished and
the e5 pawn is safe.}) 8. Bb3 {The bishop steps out of ...Na5's way and keeps
the long diagonal aimed at f7.} Ba7 {Black keeps the bishop on the a7–g1
diagonal, where it still watches f2.} *

[Event "Italian Game"]
[ChapterName "The d3 plan"]
[White "You"]
[Black "Opponent"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. d3 {Slower than c3, and very hard to break:
the centre is held by pawns, so the pieces get the time to find good squares.}
Nf6 5. c3 d6 6. O-O {King first, always.} h6 {Stops Bg5 and Ng5 tricks before
they appear.} 7. Re1 O-O 8. Nbd2 {The knight heads for f1 and then g3 — the
standard reroute when the f3 knight is needed elsewhere.} Re8 {Black mirrors it
and defends e5 a second time.} *`,
  },
  {
    course_id: 'starter-caro-kann',
    title: 'Caro-Kann — Black',
    repertoire_color: 'b',
    source_name: 'Included with Prophylaxis',
    pgn: `[Event "Caro-Kann"]
[ChapterName "Classical main line"]
[White "Opponent"]
[Black "You"]
[Result "*"]

1. e4 {White takes the centre.} c6 {The Caro-Kann idea: prepare d5 with a pawn
that is already defended, so the centre can be challenged without weakening
anything.} 2. d4 d5 {Now e4 has to make a decision.} 3. Nc3 dxe4 {Trade first,
then develop — the c8 bishop stays free, which is the whole reason to play this
opening.} 4. Nxe4 Bf5 {The bishop comes out before ...e6. Somebody has to be the
good bishop.} 5. Ng3 Bg6 {The bishop is safe on g6. Do not trade it for a
knight unless the position demands it.} 6. h4 {White grabs space and threatens
h5.} h6 {Stops h5 from hitting the bishop.} 7. Nf3 Nd7 {Develops and prepares
...Ngf6 without ever blocking the bishop.} 8. h5 Bh7 {The bishop keeps its
diagonal; White's pawn on h5 is a target later, not a threat now.} *

[Event "Caro-Kann"]
[ChapterName "Advance Variation"]
[White "Opponent"]
[Black "You"]
[Result "*"]

1. e4 c6 2. d4 d5 3. e5 {The Advance: White closes the centre and plays on the
kingside, where the extra space is.} Bf5 {Develop the bishop outside the pawn
chain while there is still a square for it.} 4. Nf3 e6 {Now the chain is fixed:
White's pawns point at the kingside, Black's at the queenside.} 5. Be2 c5 {The
standard break — attack the base of White's chain, not its head.} 6. Be3 Nc6
{Pressure on d4 grows and every Black piece has a job.} *`,
  },
  {
    course_id: 'starter-qgd',
    title: "Queen's Gambit Declined — Black",
    repertoire_color: 'b',
    source_name: 'Included with Prophylaxis',
    pgn: `[Event "Queen's Gambit Declined"]
[ChapterName "Orthodox main line"]
[White "Opponent"]
[Black "You"]
[Result "*"]

1. d4 {White starts with the queen's pawn: slower than e4, and much harder to
crack.} d5 {Meet it head-on. A pawn on d5 is the anchor of Black's whole
setup.} 2. c4 {The Queen's Gambit. It is an offer, not really a gambit — the
pawn can be taken, but holding it costs more than it is worth.} e6 {Decline it.
The pawn on e6 supports d5 and opens the f8 bishop.} 3. Nc3 Nf6 {Develop and
keep an eye on e4.} 4. Bg5 {The pin: the knight on f6 is the defender of d5.}
Be7 {Break the pin by defending the defender, and keep the option of castling
short.} 5. e3 O-O {King to safety as soon as the bishop is out.} 6. Nf3 h6
{Ask the bishop a question before it becomes annoying.} 7. Bh4 b6 {The
Tartakower idea: the bishop goes to b7 and d5 gets a second defender on the long
diagonal.} *`,
  },
];
