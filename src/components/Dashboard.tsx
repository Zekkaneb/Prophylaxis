import { memo, useEffect, useMemo, useState } from 'react';
import { db, type ActivityRow, type LineProgress, type SavedReview, type WoodpeckerSet } from '../db';
import {
  gameOutcome,
  resultReasonLabel,
  type ActiveGameRecord,
  type PlayedGameRecord,
} from '../play/types';
import { listCourses, lineKey } from '../courses/courseService';
import { summarizeReview } from '../review/gameReviewService';
import type { PgnCourseRecord } from '../courses/types';
import { usePlayerProfile } from '../profile/usePlayerProfile.ts';
import { playTone } from '../play/audio/soundManager.ts';
import { readProgress, type EndgameProgress } from '../endgames/progress';
import {
  daysFromActivity,
  dayKey,
  listRecentActivity,
  streakLength,
  weekStrip,
} from '../activity/activity.ts';
import { SYLLABUS } from '../endgames/syllabus';
import type { StudyMode } from './StudyView';
import type { TabId } from './SideNav';
import StreakFlame from './StreakFlame';
import StreakIgnite from './StreakIgnite';
import './Dashboard.css';

/**
 * The command centre: the habit (streak and today's goals), one clear way back
 * into training, the four rooms, and what to work on next.
 *
 * Every number is read from IndexedDB or the roadmap's local progress; nothing
 * here is invented. The focus card is derived from the move classifications of
 * the most recent game reviews, which is the only honest signal the app has
 * about what is actually going wrong.
 */

const BAD_MOVES = new Set(['inaccuracy', 'mistake', 'miss', 'blunder', 'throw']);

function formatWhen(timestamp: number): string {
  if (!timestamp) return '';
  const diff = Date.now() - timestamp;
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function startOfToday(): number {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return 'Still up';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

interface ActivityEntry {
  id: string;
  title: string;
  detail: string;
  at: number;
  tone: 'gold' | 'accent' | 'good' | 'bad' | 'muted';
}

interface FocusCard {
  kicker: string;
  title: string;
  body: string;
  action: string;
  run: () => void;
}

export interface DashboardProps {
  onNavigate: (tab: TabId) => void;
  onOpenCourse: (courseId: string, mode?: StudyMode, chapterIndex?: number | null) => void;
  onOpenDrill: () => void;
  onOpenReview: () => void;
  onOpenPuzzles: () => void;
  onOpenEndgames: () => void;
}

function Dashboard({
  onNavigate,
  onOpenCourse,
  onOpenDrill,
  onOpenReview,
  onOpenPuzzles,
  onOpenEndgames,
}: DashboardProps) {
  const [courses, setCourses] = useState<PgnCourseRecord[]>([]);
  const [reviews, setReviews] = useState<SavedReview[]>([]);
  const [progress, setProgress] = useState<LineProgress[]>([]);
  const [woodpeckerSets, setWoodpeckerSets] = useState<WoodpeckerSet[]>([]);
  const [played, setPlayed] = useState<PlayedGameRecord[]>([]);
  const [activityRows, setActivityRows] = useState<ActivityRow[]>([]);
  const [activeGame, setActiveGame] = useState<ActiveGameRecord | null>(null);
  const [endgames] = useState<EndgameProgress>(() => readProgress());
  const [loading, setLoading] = useState(true);
  /* The ring draws itself in on arrival instead of appearing already full. */
  const [ringReady, setRingReady] = useState(false);

  /* Only for the greeting: the editable player card lives behind the account
     button now, not on this page. */
  const profile = usePlayerProfile();

  useEffect(() => {
    const frame = requestAnimationFrame(() => setRingReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [courseRows, reviewRows, progressRows, setRows, gameRows, liveRows, activity] =
          await Promise.all([
            listCourses(),
            db.saved_reviews.orderBy('created_at').reverse().limit(40).toArray(),
            db.line_progress.orderBy('last_drilled').reverse().limit(80).toArray(),
            db.woodpecker_sets.orderBy('created_at').reverse().toArray(),
            db.played_games.orderBy('ended_at').reverse().limit(80).toArray(),
            db.active_game.toArray(),
            listRecentActivity(),
          ]);
        if (cancelled) return;
        setCourses(courseRows);
        setReviews(reviewRows);
        setProgress(progressRows);
        setWoodpeckerSets(setRows);
        setPlayed(gameRows);
        setActivityRows(activity);
        setActiveGame(
          liveRows
            .filter((row) => row.status === 'playing')
            .sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0))[0] ?? null,
        );
      } catch {
        /* An empty dashboard is better than a crashed one. */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Consecutive days ending today (or yesterday, before today's session) with
   * any completed work behind them, plus the same evidence laid out as the last
   * seven days so the ring has a week behind it rather than a single number.
   *
   * The activity log is the main source, so a puzzle cycle, an endgame module or
   * an analysis session earns the day exactly like a drill does. The three older
   * tables are still read, which keeps the streak that was earned before the log
   * existed.
   */
  const practice = useMemo(() => {
    const days = new Set<string>();
    for (const row of progress) if (row.last_drilled) days.add(dayKey(row.last_drilled));
    for (const row of reviews) if (row.created_at) days.add(dayKey(row.created_at));
    for (const row of played) if (row.ended_at) days.add(dayKey(row.ended_at));
    for (const day of daysFromActivity(activityRows)) days.add(day);

    return { streak: streakLength(days), week: weekStrip(days) };
  }, [activityRows, played, progress, reviews]);

  const streakDays = practice.streak;

  /*
   * Arriving with a streak lights the fire once, in the middle of the screen.
   * `sessionStorage` holds the day, so a reload or a hop between rooms does not
   * replay it, while the next day — a fresh visit — does.
   */
  const [igniteStreak, setIgniteStreak] = useState<number | null>(null);
  useEffect(() => {
    if (loading || streakDays <= 0) return;
    const key = `chess-trainer.streak-ignite.${new Date().toDateString()}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch {
      /* Private mode cannot remember: the fire simply greets every visit. */
    }
    setIgniteStreak(streakDays);
    playTone('achievement');
  }, [loading, streakDays]);

  /** Woodpecker programme numbers: cycles finished, accuracy and the live set. */
  const puzzles = useMemo(() => {
    let correct = 0;
    let total = 0;
    let cycles = 0;
    let planned = 0;
    for (const entry of woodpeckerSets) {
      planned += entry.cycle_target ?? 0;
      for (const cycle of entry.history) {
        correct += cycle.correct_count;
        total += cycle.total_count;
        cycles += 1;
      }
    }
    const active =
      woodpeckerSets.find(
        (entry) => !entry.cycle_target || entry.history.length < entry.cycle_target,
      ) ??
      woodpeckerSets[0] ??
      null;
    return {
      accuracy: total > 0 ? Math.round((correct / total) * 100) : null,
      cycles,
      planned,
      active,
    };
  }, [woodpeckerSets]);

  const today = useMemo(startOfToday, []);

  const drilledToday = progress.some((row) => (row.last_drilled ?? 0) >= today);
  const playedToday = played.some((game) => (game.ended_at ?? 0) >= today);
  const reviewedToday = reviews.some((review) => (review.created_at ?? 0) >= today);

  const goals = [
    { label: 'Drill a line', done: drilledToday },
    { label: 'Play a game', done: playedToday },
    { label: 'Review a game', done: reviewedToday },
  ];
  const doneGoals = goals.filter((goal) => goal.done).length;

  /* The roadmap position: the first module of the furthest unlocked tier that
     is still unmastered, and how far through that tier the learner is. */
  const roadmap = useMemo(() => {
    for (const tier of SYLLABUS) {
      if (tier.tier > endgames.unlockedTier) break;
      const done = tier.modules.filter((module) => endgames.mastered.includes(module.id)).length;
      const next = tier.modules.find((module) => !endgames.mastered.includes(module.id));
      if (next) return { tier, next, done, total: tier.modules.length };
    }
    const last = SYLLABUS[SYLLABUS.length - 1];
    return {
      tier: last,
      next: null,
      done: last.modules.filter((module) => endgames.mastered.includes(module.id)).length,
      total: last.modules.length,
    };
  }, [endgames]);

  const chapterTitle = (courseId: string, chapterId: string): string => {
    const course = courses.find((entry) => entry.course_id === courseId);
    return course?.chapters.find((chapter) => chapter.chapter_id === chapterId)?.title ?? 'Line';
  };

  const courseTitle = (courseId: string): string =>
    courses.find((entry) => entry.course_id === courseId)?.title ?? 'Course';

  /* Resume target: the newest line that is still short of full mastery. */
  const resumeLine = useMemo(
    () =>
      progress.find(
        (row) => row.mastery < 3 && courses.some((course) => course.course_id === row.course_id),
      ) ?? null,
    [courses, progress],
  );

  const lineIndex = useMemo(() => {
    if (!resumeLine) return -1;
    const course = courses.find((entry) => entry.course_id === resumeLine.course_id);
    return course
      ? course.chapters.findIndex((chapter) => chapter.chapter_id === resumeLine.chapter_id)
      : -1;
  }, [courses, resumeLine]);

  /** One clear next action, in the order a player would actually want it. */
  const cta = useMemo(() => {
    if (activeGame) {
      const moves = Math.ceil((activeGame.sans?.length ?? 0) / 2);
      return {
        eyebrow: 'Unfinished game',
        title: `Resume against ${activeGame.opponent_name}`,
        meta: `${activeGame.player_color === 'w' ? 'White' : 'Black'} · ${
          activeGame.untimed ? 'untimed' : activeGame.time_control_id
        } · ${moves} ${moves === 1 ? 'move' : 'moves'} played`,
        label: 'Resume game',
        hint: 'Saved on this device',
        run: () => onNavigate('play'),
      };
    }
    if (resumeLine && lineIndex >= 0) {
      return {
        eyebrow: 'Continue course',
        title: courseTitle(resumeLine.course_id),
        meta: `${chapterTitle(resumeLine.course_id, resumeLine.chapter_id)} · mastery ${
          resumeLine.mastery
        }/3 · ${formatWhen(resumeLine.last_drilled)}`,
        label: 'Continue',
        hint: `${resumeLine.last_percent}% clean last time`,
        run: () => onOpenCourse(resumeLine.course_id, 'learn', lineIndex),
      };
    }
    if (roadmap.next) {
      return {
        eyebrow: 'Endgame roadmap',
        title: `Next up: ${roadmap.next.name}`,
        meta: `Tier ${roadmap.tier.tier} · ${roadmap.done} of ${roadmap.total} modules mastered`,
        label: roadmap.next.mode === 'sparring' ? 'Spar it' : 'Start drill',
        hint: roadmap.next.concept,
        run: onOpenEndgames,
      };
    }
    if (endgames.mastered.length > 0) {
      return {
        eyebrow: 'Endgame roadmap',
        title: 'Every module mastered',
        meta: `All ${SYLLABUS.length} tiers cleared — replay a tier to keep the patterns sharp.`,
        label: 'Open roadmap',
        hint: 'Tier 8 · Woodpecker',
        run: onOpenEndgames,
      };
    }
    return {
      eyebrow: 'Start here',
      title: 'Import your first course',
      meta: 'A PGN study becomes chapters you read, test and drill.',
      label: 'Browse courses',
      hint: 'Nothing leaves this device',
      run: () => onNavigate('courses'),
    };
  }, [
    activeGame,
    courseTitle,
    chapterTitle,
    endgames.mastered.length,
    lineIndex,
    onNavigate,
    onOpenCourse,
    onOpenEndgames,
    resumeLine,
    roadmap,
  ]);

  /** Recent finishes, newest first: drills, reviews and played games. */
  const activity = useMemo(() => {
    const entries: ActivityEntry[] = [];
    for (const row of progress.slice(0, 24)) {
      entries.push({
        id: `drill:${lineKey(row.course_id, row.chapter_id)}`,
        title: chapterTitle(row.course_id, row.chapter_id),
        detail: `Drill · ${row.last_percent}% clean · ${courseTitle(row.course_id)}`,
        at: row.last_drilled,
        tone: 'gold',
      });
    }
    for (const review of reviews.slice(0, 12)) {
      const summary = summarizeReview(review);
      entries.push({
        id: `review:${review.game_id}`,
        title: `${review.white_player} vs ${review.black_player}`,
        detail: `Review · ${Math.max(summary.whiteAccuracy, summary.blackAccuracy).toFixed(
          0,
        )}% accuracy`,
        at: review.created_at,
        tone: 'accent',
      });
    }
    for (const game of played.slice(0, 12)) {
      const outcome = gameOutcome(game);
      entries.push({
        id: `game:${game.game_id}`,
        title: `${outcome.label} vs ${game.opponent_name}`,
        detail: `Game · ${resultReasonLabel(game.reason)}`,
        at: game.ended_at,
        tone: outcome.tone === 'win' ? 'good' : outcome.tone === 'loss' ? 'bad' : 'muted',
      });
    }
    return entries.sort((a, b) => b.at - a.at).slice(0, 6);
  }, [chapterTitle, courseTitle, played, progress, reviews]);

  /**
   * The focus card. With reviews on file the phase that produces most errors
   * decides the recommendation; without them it falls back to the weakest
   * drilled line, then to puzzle accuracy, then to the habit itself.
   */
  const focus = useMemo<FocusCard>(() => {
    const recent = reviews.slice(0, 6);
    let opening = 0;
    let middlegame = 0;
    let endgame = 0;
    let total = 0;

    for (const review of recent) {
      const summary = summarizeReview(review);
      const side: 'w' | 'b' = summary.whiteAccuracy <= summary.blackAccuracy ? 'w' : 'b';
      for (const evaluation of review.evaluations) {
        if (evaluation.color !== side) continue;
        if (!BAD_MOVES.has(evaluation.classification)) continue;
        total += 1;
        if (evaluation.move_number <= 10) opening += 1;
        else if (evaluation.move_number <= 30) middlegame += 1;
        else endgame += 1;
      }
    }

    if (total >= 3) {
      const worst = Math.max(opening, middlegame, endgame);
      const share = Math.round((worst / total) * 100);
      if (worst === endgame) {
        return {
          kicker: 'Focus · endgames',
          title: 'Your slips come late',
          body: `${share}% of the errors in your recent reviews happened after move 30. Tier ${roadmap.tier.tier} technique is where those half-points are.`,
          action: 'Open the roadmap',
          run: onOpenEndgames,
        };
      }
      if (worst === middlegame) {
        return {
          kicker: 'Focus · calculation',
          title: 'Middlegame errors lead',
          body: `${share}% of recent errors landed between moves 11 and 30. Re-run one game and retry the positions where the engine disagreed.`,
          action: 'Review a game',
          run: onOpenReview,
        };
      }
      return {
        kicker: 'Focus · openings',
        title: 'Early slips add up',
        body: `${share}% of recent errors came in the first ten moves. Check the line against your course notes before the next game.`,
        action: 'Open courses',
        run: () => onNavigate('courses'),
      };
    }

    const weakest = progress
      .filter((row) => row.mastery < 3)
      .reduce<LineProgress | null>(
        (worst, row) => (!worst || row.last_percent < worst.last_percent ? row : worst),
        null,
      );
    if (weakest) {
      return {
        kicker: 'Focus · repertoire',
        title: chapterTitle(weakest.course_id, weakest.chapter_id),
        body:
          weakest.last_percent >= 85
            ? `Last pass was ${weakest.last_percent}% clean — one more clean pass locks in mastery ${Math.min(
                3,
                weakest.mastery + 1,
              )}/3.`
            : `Your last pass was ${weakest.last_percent}% clean. One more drill before it comes up in a game.`,
        action: 'Open the course',
        run: () => onOpenCourse(weakest.course_id),
      };
    }

    if (puzzles.accuracy !== null && puzzles.accuracy < 70) {
      return {
        kicker: 'Focus · tactics',
        title: 'Accuracy under 70%',
        body: `Your first attempts are landing at ${puzzles.accuracy}%. Take two seconds longer before the first move; the pattern matters more than the clock.`,
        action: 'Cycle puzzles',
        run: onOpenPuzzles,
      };
    }

    return {
      kicker: 'Focus',
      title: streakDays > 0 ? `${streakDays}-day streak — keep it` : 'Build the daily habit',
      body:
        streakDays > 0
          ? 'Anything you finish today keeps the run alive: a drill, a puzzle cycle, a game, a review, an endgame module or an analysis.'
          : 'One completed drill, puzzle cycle, game review or analysis session is enough to start a streak. Pick whichever fits the time you have.',
      action: 'Start a drill',
      run: onOpenDrill,
    };
  }, [
    chapterTitle,
    onNavigate,
    onOpenCourse,
    onOpenDrill,
    onOpenEndgames,
    onOpenPuzzles,
    onOpenReview,
    progress,
    puzzles.accuracy,
    reviews,
    roadmap.tier.tier,
    streakDays,
  ]);

  const ringRadius = 31;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - doneGoals / goals.length);

  return (
    <div className="page page--dashboard">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Dashboard</p>
          <h1>
            {greeting()}, <em>{profile.firstName || 'player'}.</em>
          </h1>
          <p className="subheading">
            Where you left off, what is due today, and what to work on next.
          </p>
        </div>
      </div>

      {/* Habit, goals and ratings: one strip, read left to right. */}
      <section className="dash-brief" aria-label="Today">
        <div
          className={`dash-ring${
            doneGoals === goals.length && doneGoals > 0 ? ' is-complete' : ''
          }`}
        >
          <svg
            viewBox="0 0 72 72"
            role="img"
            aria-label={`${doneGoals} of ${goals.length} daily goals complete`}
          >
            <circle className="dash-ring__track" cx="36" cy="36" r={ringRadius} />
            <circle
              className="dash-ring__fill"
              cx="36"
              cy="36"
              r={ringRadius}
              strokeDasharray={ringCircumference}
              strokeDashoffset={ringReady ? ringOffset : ringCircumference}
            />
          </svg>
          <span className="dash-ring__centre">
            <span className="dash-ring__value">{loading ? '—' : streakDays}</span>
            <span className="dash-ring__caption">
              {streakDays === 0 ? 'no streak' : 'day streak'}
            </span>
          </span>
          {/* Beside the count it belongs to: grey when the habit has lapsed,
              lit and flickering while a run is alive. */}
          <span className={`dash-flame${streakDays > 0 ? ' is-lit' : ''}`}>
            <StreakFlame active={streakDays > 0} size={26} />
          </span>
        </div>

        <div className="dash-goals">
          <div className="dash-goals__head">
            <span className="dash-goals__title">Today</span>
            <span className="dash-goals__count">
              {doneGoals} of {goals.length} done
            </span>
          </div>
          <ul className="dash-goals__list">
            {goals.map((goal) => (
              <li
                key={goal.label}
                className={`dash-goal${goal.done ? ' is-done' : ''}`}
              >
                <span className="dash-goal__tick" aria-hidden="true">
                  {goal.done ? '✓' : ''}
                </span>
                <span>{goal.label}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="dash-week-block" aria-label="Practice over the last seven days">
          <span className="dash-goals__title">This week</span>
          <div className="dash-week">
            {practice.week.map((day) => (
              <span
                key={day.dayKey}
                className={`dash-week__day${day.active ? ' is-active' : ''}${
                  day.today ? ' is-today' : ''
                }`}
                title={`${day.label}${day.active ? ' — practiced' : ''}`}
              >
                <span className="dash-week__dot" aria-hidden="true" />
                <span className="dash-week__letter" aria-hidden="true">
                  {day.letter}
                </span>
              </span>
            ))}
          </div>
        </div>

      </section>

      {/* The single most useful next move. */}
      <section className="dash-cta" aria-labelledby="dash-cta-title">
        <div className="dash-cta__body">
          <p className="dash-cta__eyebrow">{cta.eyebrow}</p>
          <h2 id="dash-cta-title">{cta.title}</h2>
          <p className="dash-cta__meta">{cta.meta}</p>
        </div>
        <div className="dash-cta__action">
          <button type="button" className="primary-btn" onClick={cta.run}>
            {cta.label}
          </button>
        </div>
      </section>

      {/* The four rooms, one click each. */}
      <section className="dash-tiles" aria-label="Quick actions">
        <button type="button" className="dash-tile" onClick={() => onNavigate('play')}>
          <span className="dash-tile__icon" aria-hidden="true">
            ♟
          </span>
          <strong>Play &amp; spar</strong>
          <p>
            {played.length > 0
              ? `${played.length} game${played.length === 1 ? '' : 's'} saved — bots, clocks and history.`
              : 'Bots, real clocks and a saved history.'}
          </p>
          <span className="dash-tile__foot">
            <span>Play</span>
            <span aria-hidden="true">→</span>
          </span>
        </button>

        <button type="button" className="dash-tile" onClick={onOpenPuzzles}>
          <span className="dash-tile__icon" aria-hidden="true">
            ✧
          </span>
          <strong>Puzzles</strong>
          <p>
            {puzzles.accuracy !== null
              ? `${puzzles.accuracy}% first-attempt accuracy · ${puzzles.cycles} ${
                  puzzles.cycles === 1 ? 'cycle' : 'cycles'
                } done.`
              : 'Freeze a set and cycle it until the pattern is automatic.'}
          </p>
          <span className="dash-tile__foot">
            <span>Train</span>
            <span aria-hidden="true">→</span>
          </span>
        </button>

        <button type="button" className="dash-tile" onClick={onOpenEndgames}>
          <span className="dash-tile__icon" aria-hidden="true">
            ♚
          </span>
          <strong>Endgame roadmap</strong>
          <p>
            Tier {roadmap.tier.tier}: {roadmap.done} of {roadmap.total} modules mastered.
          </p>
          <span className="dash-tile__foot">
            <span>Open</span>
            <span aria-hidden="true">→</span>
          </span>
        </button>

        <button type="button" className="dash-tile" onClick={onOpenReview}>
          <span className="dash-tile__icon" aria-hidden="true">
            ⌕
          </span>
          <strong>Game analysis</strong>
          <p>
            {reviews.length > 0
              ? `${reviews.length} review${reviews.length === 1 ? '' : 's'} saved — upload a PGN to add one.`
              : 'Upload a PGN and grade every move locally.'}
          </p>
          <span className="dash-tile__foot">
            <span>Review</span>
            <span aria-hidden="true">→</span>
          </span>
        </button>
      </section>

      <div className="dash-columns">
        <section className="dash-card" aria-labelledby="dash-recent-title">
          <header className="dash-card__head">
            <h2 id="dash-recent-title">Recent activity</h2>
            <button type="button" className="link-btn" onClick={onOpenReview}>
              Review a game
            </button>
          </header>
          {activity.length === 0 ? (
            <p className="dash-empty">
              Nothing yet. Drill a line or review a game and it lands here.
            </p>
          ) : (
            <ul className="dash-activity">
              {activity.map((entry) => (
                <li key={entry.id}>
                  <span
                    className={`dash-activity__dot dash-activity__dot--${entry.tone}`}
                    aria-hidden="true"
                  />
                  <div>
                    <strong>{entry.title}</strong>
                    <span>{entry.detail}</span>
                  </div>
                  <time className="dash-activity__when" dateTime={new Date(entry.at).toISOString()}>
                    {formatWhen(entry.at)}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="dash-card dash-focus" aria-labelledby="dash-focus-title">
          <p className="dash-focus__kicker">{focus.kicker}</p>
          <h2 id="dash-focus-title" className="dash-focus__title">
            {focus.title}
          </h2>
          <p className="dash-focus__body">{focus.body}</p>
          <button type="button" className="secondary-btn" onClick={focus.run}>
            {focus.action}
          </button>
        </section>
      </div>

      {igniteStreak !== null ? (
        <StreakIgnite streak={igniteStreak} onDone={() => setIgniteStreak(null)} />
      ) : null}
    </div>
  );
}

export default memo(Dashboard);
