/**
 * TierMasteryQuiz — ten questions drawn from a tier's modules, sat under test
 * conditions: no hints, no retries, and the first wrong move ends the question.
 *
 * The quiz is the tier gate: 8/10 (scaled down only if the tier cannot supply
 * ten puzzles) unlocks the next tier. The result view breaks the score down by
 * module, so a failed quiz points at the exact lesson to revisit.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import EndgameTrainer from './EndgameTrainer';
import ConfettiBurst from './ConfettiBurst';
import {
  buildMasteryQuiz,
  masteryPassMark,
  type CurriculumTier,
  type QuizQuestion,
} from '../endgames/curriculum';
import { TIER_COUNT, type QuizBreakdownEntry, type TierQuizResult } from '../endgames/progress';
import { playTone } from '../play/audio/soundManager.ts';
import './EndgameRoadmap.css';

export interface TierMasteryQuizProps {
  tier: CurriculumTier;
  onExit: () => void;
  /** Called once, with the finished result, before the breakdown is shown. */
  onFinish: (result: TierQuizResult) => void;
}

function breakdownFor(
  questions: QuizQuestion[],
  answers: boolean[],
): QuizBreakdownEntry[] {
  const byModule = new Map<string, QuizBreakdownEntry>();
  questions.forEach((question, index) => {
    const entry =
      byModule.get(question.moduleId) ?? {
        moduleId: question.moduleId,
        moduleName: question.moduleName,
        correct: 0,
        total: 0,
      };
    entry.total += 1;
    if (answers[index]) entry.correct += 1;
    byModule.set(question.moduleId, entry);
  });
  return [...byModule.values()];
}

export default function TierMasteryQuiz({ tier, onExit, onFinish }: TierMasteryQuizProps) {
  /* One draw per sitting: a re-render must not swap the questions. */
  const [questions] = useState(() => buildMasteryQuiz(tier));
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<boolean[]>([]);
  const [result, setResult] = useState<TierQuizResult | null>(null);
  const answersRef = useRef<boolean[]>([]);
  const finishedRef = useRef(false);
  /** Brief pause so the fail state is readable before the next question. */
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (advanceTimer.current) clearTimeout(advanceTimer.current);
    },
    [],
  );

  const total = questions.length;
  const passMark = masteryPassMark(total);
  const current = questions[index] ?? null;
  const correctSoFar = answers.filter(Boolean).length;

  const answer = useCallback(
    (correct: boolean) => {
      if (finishedRef.current) return;
      const next = [...answersRef.current, correct];
      answersRef.current = next;
      setAnswers(next);

      if (next.length >= total) {
        finishedRef.current = true;
        const score = next.filter(Boolean).length;
        const finished: TierQuizResult = {
          score,
          total,
          passed: score >= masteryPassMark(total),
          passedAt: Date.now(),
          breakdown: breakdownFor(questions, next),
        };
        setResult(finished);
        if (finished.passed) playTone('achievement');
        else playTone('wrong');
        onFinish(finished);
        return;
      }
      /* The answer cue: the same pair the study drills use, so a right and a
         wrong answer sound the same everywhere in the app. */
      playTone(correct ? 'correct' : 'wrong');
      advanceTimer.current = setTimeout(
        () => setIndex(next.length),
        correct ? 380 : 1100,
      );
    },
    [onFinish, questions, total],
  );

  const moduleProgress = useMemo(() => {
    if (!current) return '';
    return `${index + 1} of ${total}`;
  }, [current, index, total]);

  if (total === 0) {
    return (
      <section className="egr-quiz" aria-label="Tier mastery quiz">
        <header className="egr-quiz__head">
          <p className="et-eyebrow">Tier {tier.tier} mastery quiz</p>
          <h2 className="egr-quiz__title">No quiz is available yet</h2>
          <p className="egr-quiz__copy">
            This tier has no puzzles in the loaded set. Its sparring positions still work from
            the roadmap.
          </p>
        </header>
        <div className="egr-quiz__actions">
          <button type="button" className="button" onClick={onExit}>
            Back to roadmap
          </button>
        </div>
      </section>
    );
  }

  if (result) {
    const practice = result.breakdown.filter((entry) => entry.correct < entry.total);
    return (
      <section className="egr-quiz" aria-label="Tier mastery quiz result">
        {result.passed ? <ConfettiBurst /> : null}
        <header className={`egr-quiz__head egr-quiz__head--${result.passed ? 'pass' : 'fail'}`}>
          <p className="et-eyebrow">Tier {tier.tier} mastery quiz</p>
          <h2 className="egr-quiz__title">
            {result.passed ? 'Tier passed' : 'Not this time'}
          </h2>
          <p className="egr-quiz__score">
            <strong>{result.score}</strong> / {result.total}
            <span className="egr-quiz__pass">
              {result.passed
                ? tier.tier >= TIER_COUNT
                  ? `Roadmap complete — ${passMark} needed.`
                  : `Next tier unlocked — ${passMark} needed.`
                : `${passMark} of ${result.total} needed to unlock Tier ${Math.min(TIER_COUNT, tier.tier + 1)}.`}
            </span>
          </p>
        </header>

        <div className="egr-quiz__breakdown" role="table" aria-label="Result by module">
          <div className="egr-quiz__breakdown-head" role="row">
            <span role="columnheader">Module</span>
            <span role="columnheader">Score</span>
          </div>
          {result.breakdown.map((entry) => (
            <div
              key={entry.moduleId}
              className={`egr-quiz__row${entry.correct === 0 ? ' is-weak' : ''}`}
              role="row"
            >
              <span role="cell">{entry.moduleName}</span>
              <span role="cell" className="egr-quiz__row-score">
                {entry.correct}/{entry.total}
              </span>
            </div>
          ))}
        </div>

        {practice.length > 0 ? (
          <p className="egr-quiz__advice">
            {practice
              .map((entry) => `Practice ${entry.moduleName}`)
              .join(' · ')}
          </p>
        ) : (
          <p className="egr-quiz__advice">Every module answered perfectly.</p>
        )}

        <div className="egr-quiz__actions">
          <button type="button" className="button" onClick={onExit}>
            Back to roadmap
          </button>
        </div>
      </section>
    );
  }

  if (!current) return null;

  const quizModule = {
    module_id: `quiz-${tier.tier}-${current.puzzle.puzzle_id}`,
    name: current.moduleName,
    puzzles: [current.puzzle],
  };

  return (
    <section className="egr-quiz" aria-label="Tier mastery quiz">
      <header className="egr-quiz__head">
        <p className="et-eyebrow">
          Tier {tier.tier} mastery quiz · question {moduleProgress}
        </p>
        <h2 className="egr-quiz__title">Pass mark {passMark} of {total}</h2>
        <div className="egr-quiz__meter" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={answers.length}>
          <span style={{ width: `${(answers.length / total) * 100}%` }} />
        </div>
        <p className="egr-quiz__copy">
          Correct: {correctSoFar} · one wrong move ends the question · hints and retries are off.
        </p>
      </header>

      <EndgameTrainer
        key={current.puzzle.puzzle_id}
        test
        module={quizModule}
        tierLabel={`Tier ${tier.tier} · ${current.moduleName}`}
        onSolved={() => answer(true)}
        onFail={() => answer(false)}
      />

      <div className="egr-quiz__actions">
        <button type="button" className="button button--ghost" onClick={onExit}>
          Abandon quiz
        </button>
      </div>
    </section>
  );
}
