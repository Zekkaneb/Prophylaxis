/**
 * Endgames room: the eight-tier Silman roadmap.
 *
 * Tiers are rating gates. Tier 1 is open; every later tier unlocks when the
 * previous tier's ten-question mastery quiz is passed (8/10). A placement test
 * skips the gates for players who already know the material.
 *
 * Progress (unlocked tier, mastered modules, quiz breakdowns) lives in
 * localStorage via `endgames/progress.ts`.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadingPanel } from './Progress';
import { recordActivity } from '../activity/activity.ts';
import EndgameTrainer from './EndgameTrainer';
import SparringBoard from './SparringBoard';
import TierMasteryQuiz from './TierMasteryQuiz';
import {
  loadCurriculum,
  masteryPassMark,
  type Curriculum,
  type CurriculumModule,
  type CurriculumTier,
} from '../endgames/curriculum';
import {
  TIER_COUNT,
  readProgress,
  withMastered,
  withModuleProgress,
  withPlacement,
  withQuizResult,
  writeProgress,
  type EndgameProgress,
  type TierQuizResult,
} from '../endgames/progress';
import './EndgameRoadmap.css';

type SessionMode = 'puzzles' | 'sparring';

interface Session {
  tier: CurriculumTier;
  module: CurriculumModule;
  mode: SessionMode;
}

function ratingLabel(tier: CurriculumTier): string {
  if (tier.rating.min <= 0) return `Unrated–${tier.rating.max}`;
  if (tier.rating.max >= 4000) return `${tier.rating.min}+`;
  return `${tier.rating.min}–${tier.rating.max}`;
}

function ProgressRing({
  value,
  max,
  label,
}: {
  value: number;
  max: number;
  label: string;
}) {
  const size = 46;
  const stroke = 4;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const ratio = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <span className="egr-ring" role="img" aria-label={label}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden="true">
        <circle
          className="egr-ring__track"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
        />
        <circle
          className="egr-ring__value"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - ratio)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
    </span>
  );
}

export default function EndgamesPage() {
  const [curriculum, setCurriculum] = useState<Curriculum | null>(null);
  const [progress, setProgress] = useState<EndgameProgress>(() => readProgress());
  const [session, setSession] = useState<Session | null>(null);
  const [quizTier, setQuizTier] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<number[]>([1]);
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadCurriculum()
      .then((next) => {
        if (!cancelled) setCurriculum(next);
      })
      .catch(() => {
        if (!cancelled) {
          setCurriculum({
            tiers: [],
            source: 'empty',
            note: 'The curriculum could not be loaded.',
          });
          setError('The curriculum could not be loaded.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const commit = useCallback((updater: (previous: EndgameProgress) => EndgameProgress) => {
    setProgress((previous) => {
      const next = updater(previous);
      writeProgress(next);
      return next;
    });
  }, []);

  const tiers = curriculum?.tiers ?? [];
  const totalModules = useMemo(
    () => tiers.reduce((sum, tier) => sum + tier.modules.length, 0),
    [tiers],
  );
  const masteredCount = useMemo(
    () =>
      tiers.reduce(
        (sum, tier) =>
          sum + tier.modules.filter((module) => progress.mastered.includes(module.module_id)).length,
        0,
      ),
    [progress.mastered, tiers],
  );

  const toggleTier = useCallback((tier: number) => {
    setExpanded((previous) =>
      previous.includes(tier)
        ? previous.filter((entry) => entry !== tier)
        : [...previous, tier],
    );
  }, []);

  const openModule = useCallback((tier: CurriculumTier, module: CurriculumModule, mode: SessionMode) => {
    setSession({ tier, module, mode });
    setQuizTier(null);
  }, []);

  const markMastered = useCallback(
    (moduleId: string) => {
      commit((previous) => withMastered(previous, moduleId));
      /* Cleared module: the day is earned here too. */
      void recordActivity('endgame', moduleId);
    },
    [commit],
  );

  const handleQuizFinish = useCallback(
    (tier: number, result: TierQuizResult) => {
      commit((previous) => {
        const recorded = withQuizResult(previous, tier, result);
        if (!result.passed) return recorded;
        /* The quiz is the tier's exit exam: passing it says the whole tier is
           known, so its modules stop asking for a separate perfect run. */
        const modules = tiers.find((entry) => entry.tier === tier)?.modules ?? [];
        return modules.reduce(
          (next, module) => withMastered(next, module.module_id),
          recorded,
        );
      });
      if (result.passed) {
        void recordActivity('endgame', `tier ${tier} quiz`);
        setExpanded((previous) =>
          previous.includes(tier + 1)
            ? previous
            : [...previous, Math.min(TIER_COUNT, tier + 1)],
        );
      }
    },
    [commit, tiers],
  );

  const startPlacement = useCallback(() => setPlacing(true), []);
  const confirmPlacement = useCallback(() => {
    commit(withPlacement);
    setPlacing(false);
    setExpanded(Array.from({ length: TIER_COUNT }, (_, index) => index + 1));
  }, [commit]);

  /* ------------------------------- Sessions ------------------------------- */

  if (session) {
    const { tier, module, mode } = session;
    const back = () => setSession(null);
    return (
      <div className="page page--endgames">
        <nav className="egr-crumbs" aria-label="Breadcrumb">
          <button type="button" className="egr-crumbs__back" onClick={back}>
            ← Roadmap
          </button>
          <span className="egr-crumbs__sep" aria-hidden="true">
            /
          </span>
          <span className="egr-crumbs__tier">Tier {tier.tier}</span>
          <span className="egr-crumbs__sep" aria-hidden="true">
            /
          </span>
          <span className="egr-crumbs__module">{module.name}</span>
        </nav>

        {mode === 'sparring' && module.sparring ? (
          <SparringBoard
            setup={module.sparring}
            moduleName={module.name}
            onExit={back}
            onComplete={(success) => {
              if (success) markMastered(module.module_id);
            }}
          />
        ) : (
          <EndgameTrainer
            module={module}
            tierLabel={`Tier ${tier.tier} · ${tier.name}`}
            /* Reopening a module resumes the puzzle it was left on instead of
               starting over; every move of the session is written through so a
               reload or a trip to the lobby cannot lose the work. */
            initialIndex={progress.modules[module.module_id]?.index ?? 0}
            onProgress={(entry) =>
              commit((previous) =>
                withModuleProgress(previous, module.module_id, {
                  index: entry.index,
                  solved: entry.solved,
                  total: entry.total,
                }),
              )
            }
            /* The completion card's primary action: back to the lobby. */
            onExit={back}
            onComplete={(summary) => {
              if (summary.total > 0 && summary.solved === summary.total) {
                markMastered(module.module_id);
              }
            }}
          />
        )}
      </div>
    );
  }

  if (quizTier !== null) {
    const tier = tiers.find((entry) => entry.tier === quizTier);
    if (tier) {
      return (
        <div className="page page--endgames">
          <TierMasteryQuiz
            tier={tier}
            onExit={() => setQuizTier(null)}
            onFinish={(result) => handleQuizFinish(tier.tier, result)}
          />
        </div>
      );
    }
  }

  /* -------------------------------- Roadmap ------------------------------- */

  return (
    <div className="page page--endgames">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Endgames</p>
          <h1>
            Technique, <em>tier by tier.</em>
          </h1>
          <p className="subheading">
            Eight rating gates, from overkill mates to the Woodpecker module. Clear a
            tier&apos;s ten-puzzle mastery quiz to open the next, or take the placement test
            if you already know the material.
          </p>
        </div>
      </div>

      {curriculum === null ? (
        <div className="egr-loading">
          <LoadingPanel compact title="Building the roadmap" />
        </div>
      ) : curriculum.tiers.length === 0 ? (
        <p className="et-empty">{error ?? curriculum.note}</p>
      ) : (
        <>
          <div className="egr-overview">
            <div className="egr-overview__stat">
              <span className="egr-overview__num">
                {masteredCount}
                <span>/{totalModules}</span>
              </span>
              <span className="egr-overview__label">Modules mastered</span>
            </div>
            <p className="egr-overview__note">{curriculum.note}</p>
            {placing ? (
              <div className="egr-placement" role="alertdialog" aria-label="Placement test">
                <p>
                  Unlock all {TIER_COUNT} tiers now? The mastery quizzes stay available, and
                  nothing is marked as mastered.
                </p>
                <div className="egr-placement__actions">
                  <button type="button" className="button button--small" onClick={confirmPlacement}>
                    Unlock all tiers
                  </button>
                  <button
                    type="button"
                    className="button button--ghost button--small"
                    onClick={() => setPlacing(false)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="button button--ghost egr-overview__action" onClick={startPlacement}>
                Skip ahead · Placement test
              </button>
            )}
          </div>

          <div className="egr-tiers">
            {curriculum.tiers.map((tier) => {
              const locked = tier.tier > progress.unlockedTier;
              const masteredInTier = tier.modules.filter((module) =>
                progress.mastered.includes(module.module_id),
              ).length;
              const quiz = progress.quizzes[String(tier.tier)];
              const open = expanded.includes(tier.tier);
              const passMark = masteryPassMark(10);
              const quizAvailable = tier.modules.some((module) => module.puzzles.length > 0);

              return (
                <section
                  key={tier.tier}
                  className={`egr-tier${locked ? ' is-locked' : ''}${open ? ' is-open' : ''}`}
                  aria-labelledby={`egr-tier-${tier.tier}`}
                >
                  <button
                    type="button"
                    className="egr-tier__head"
                    onClick={() => toggleTier(tier.tier)}
                    aria-expanded={open}
                    aria-controls={`egr-tier-body-${tier.tier}`}
                  >
                    <span className="egr-tier__badge">Tier {tier.tier}</span>
                    <span className="egr-tier__titles">
                      <span className="egr-tier__name" id={`egr-tier-${tier.tier}`}>
                        {tier.name}
                      </span>
                      <span className="egr-tier__rating">{ratingLabel(tier)}</span>
                    </span>

                    <span className="egr-tier__progress">
                      <ProgressRing
                        value={masteredInTier}
                        max={tier.modules.length}
                        label={`${masteredInTier} of ${tier.modules.length} modules mastered`}
                      />
                      <span className="egr-tier__count">
                        {masteredInTier} / {tier.modules.length} Modules Mastered
                      </span>
                    </span>

                    <span className="egr-tier__chips">
                      {locked ? (
                        <span className="egr-chip egr-chip--lock">Locked</span>
                      ) : quiz?.passed ? (
                        <span className="egr-chip egr-chip--pass">Quiz passed</span>
                      ) : quiz ? (
                        <span className="egr-chip egr-chip--fail">
                          Last {quiz.score}/{quiz.total}
                        </span>
                      ) : (
                        <span className="egr-chip egr-chip--open">Open</span>
                      )}
                      <span className="egr-tier__chevron" aria-hidden="true">
                        {open ? '▾' : '▸'}
                      </span>
                    </span>
                  </button>

                  {open ? (
                    <div className="egr-tier__body" id={`egr-tier-body-${tier.tier}`}>
                      {locked ? (
                        <div className="egr-lock">
                          <p className="egr-lock__title">Tier {tier.tier} is locked</p>
                          <p className="egr-lock__copy">
                            Pass the Tier {tier.tier - 1} mastery quiz with {passMark}/10 to open
                            this tier. The earlier lessons stay available for another attempt.
                          </p>
                          <button
                            type="button"
                            className="button button--small"
                            onClick={() => setQuizTier(tier.tier - 1)}
                          >
                            Take the Tier {tier.tier - 1} quiz
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="egr-modules">
                            {tier.modules.map((module) => {
                              const mastered = progress.mastered.includes(module.module_id);
                              const hasPuzzles = module.puzzles.length > 0;
                              return (
                                <article
                                  key={module.module_id}
                                  className={`egr-module${mastered ? ' is-mastered' : ''}`}
                                >
                                  <header className="egr-module__head">
                                    <h3 className="egr-module__name">{module.name}</h3>
                                    {mastered ? (
                                      <span className="egr-chip egr-chip--pass">Mastered</span>
                                    ) : module.sparring ? (
                                      <span className="egr-chip egr-chip--spar">Sparring</span>
                                    ) : null}
                                  </header>
                                  <p className="egr-module__meta">
                                    {hasPuzzles
                                      ? `${module.puzzles.length} puzzles · ${ratingLabel(tier)}`
                                      : 'Sparring position'}
                                    {module.sparring
                                      ? ` · ${module.sparring.moves} moves vs Stockfish`
                                      : ''}
                                  </p>
                                  <div className="egr-module__actions">
                                    {module.sparring ? (
                                      <button
                                        type="button"
                                        className="egr-action egr-action--primary"
                                        onClick={() => openModule(tier, module, 'sparring')}
                                      >
                                        Spar with engine
                                      </button>
                                    ) : null}
                                    {hasPuzzles ? (
                                      <button
                                        type="button"
                                        className={`egr-action${module.sparring ? '' : ' egr-action--primary'}`}
                                        onClick={() => openModule(tier, module, 'puzzles')}
                                      >
                                        Train puzzles
                                      </button>
                                    ) : null}
                                  </div>
                                </article>
                              );
                            })}
                          </div>

                          <footer className="egr-tier__footer">
                            <div>
                              <p className="egr-tier__footer-title">Tier {tier.tier} mastery quiz</p>
                              <p className="egr-tier__footer-copy">
                                Ten puzzles, balanced across this tier.{' '}
                                {tier.tier >= TIER_COUNT
                                  ? 'Pass it to finish the roadmap.'
                                  : `${passMark}/10 unlocks Tier ${tier.tier + 1}.`}{' '}
                                No hints, no retries.
                              </p>
                              {quiz ? (
                                <p className="egr-tier__footer-last">
                                  Last attempt: {quiz.score}/{quiz.total} —{' '}
                                  {quiz.passed ? 'passed' : 'not passed'}
                                </p>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              className="button button--small"
                              onClick={() => setQuizTier(tier.tier)}
                              disabled={!quizAvailable}
                              title={
                                quizAvailable
                                  ? 'Start the ten-puzzle mastery quiz'
                                  : 'No puzzles available for this tier'
                              }
                            >
                              {quiz ? 'Retake quiz' : 'Start mastery quiz'}
                            </button>
                          </footer>
                        </>
                      )}
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
