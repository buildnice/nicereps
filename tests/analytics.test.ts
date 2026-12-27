import assert from 'node:assert/strict';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { createId } from '@paralleldrive/cuid2';

import { openDb } from '../cli/db.ts';
import { seed } from '../cli/fixtures.ts';
import { transaction, type Db } from '../src/data/db.ts';
import { exerciseId, templateId } from '../src/data/queries.ts';
import {
  calendarMonth,
  consistency,
  fastLiftSummaries,
  formatWorkoutText,
  historyMonths,
  liftAnalytics,
  muscleAnalysis,
  readinessSummary,
  searchWorkouts,
  workoutDelta,
} from '../src/domain/analytics.ts';
import { logBodyWeight } from '../src/domain/measurements.ts';
import { addDays, e1rm, kg } from '../src/domain/rules.ts';
import {
  addExercise,
  addSet,
  changeDay,
  createExercise,
  createTemplate,
  finishWorkout,
  logWorkout,
  noteExercise,
  noteWorkout,
  progress,
  rateWorkout,
  renameWorkout,
  scheduleWeekday,
  setSetting,
  startWorkout,
} from '../src/domain/workouts.ts';

const counted = (db: Db) => {
  let queries = 0;
  const wrapped: Db = {
    all: (sql, params) => {
      queries++;
      return db.all(sql, params);
    },
    run: (sql, params) => {
      queries++;
      db.run(sql, params);
    },
  };
  return { db: wrapped, count: () => queries, reset: () => (queries = 0) };
};

const addFinished = (
  db: Db,
  date: string,
  {
    name = 'Workout',
    minutes = 60,
    hour = 9,
    template = null as string | null,
    sets = [] as { exerciseId: string; weight: number; unit?: 'kg' | 'lb'; reps: number; type?: 'normal' | 'warm-up' | 'drop' | 'failure'; rpe?: number | null; duration?: number | null; comment?: string | null; completed?: boolean }[],
  } = {},
) => {
  const start = new Date(`${date}T${String(hour).padStart(2, '0')}:00:00.000Z`);
  const id = startWorkout(db, { templateId: template, now: start, timeZone: 'UTC' });
  if (!template && name !== 'Workout') renameWorkout(db, id, name);
  const byEx = new Map<string, string>();
  for (const s of sets) {
    const weId = byEx.get(s.exerciseId) ?? addExercise(db, id, s.exerciseId);
    byEx.set(s.exerciseId, weId);
    addSet(db, weId, {
      type: s.type ?? 'normal',
      weight: s.weight,
      unit: s.unit ?? 'kg',
      reps: s.reps,
      rpe: s.rpe ?? null,
      duration: s.duration ?? null,
      comment: s.comment ?? null,
      completed: s.completed ?? true,
    });
  }
  finishWorkout(db, id, new Date(start.getTime() + minutes * 60000));
  return id;
};

// ---------------------------------------------------------------------------
// 1. Consistency & Streaks
// ---------------------------------------------------------------------------

test('consistency handles empty db and validates inputs', () => {
  const db = openDb(':memory:');
  const c = counted(db);
  assert.deepEqual(consistency(c.db, '2026-10-05', 4), {
    currentStreak: 0,
    longestStreak: 0,
    weeklyGoal: 4,
    workoutsThisWeek: 0,
    workoutsMonth: 0,
    workoutsAll: 0,
    workingSetsMonth: 0,
    avgMinutes: 0,
    avgPerWeek: 0,
    activeDays: 0,
  });
  assert.ok(c.count() <= 2);
  assert.throws(() => consistency(db, '2026-02-30'), /Invalid date/);
  assert.throws(() => consistency(db, '2026-10-05', 0), /Weekly goal/);
});

test('consistency preserves streak on Monday morning, breaks after missed week, and handles year boundaries', () => {
  const db = openDb(':memory:');
  const bench = createExercise(db, 'Bench Press', [{ muscle: 'chest', role: 'primary' }]);

  // Week 1: Mon 2025-12-29 .. Sun 2026-01-04 (spans year boundary!) -> 3 workouts
  addFinished(db, '2025-12-29', { minutes: 45, sets: [{ exerciseId: bench, weight: 80, reps: 8 }, { exerciseId: bench, weight: 40, reps: 10, type: 'warm-up' }] });
  addFinished(db, '2025-12-31', { minutes: 60, sets: [{ exerciseId: bench, weight: 80, reps: 8 }] });
  addFinished(db, '2026-01-04', { minutes: 75, sets: [{ exerciseId: bench, weight: 80, reps: 8 }] });

  // Week 2: Mon 2026-01-05 .. Sun 2026-01-11 -> 3 workouts (2 on same day to test activeDays)
  addFinished(db, '2026-01-05', { minutes: 60, hour: 8, sets: [{ exerciseId: bench, weight: 80, reps: 8 }] });
  addFinished(db, '2026-01-05', { minutes: 30, hour: 18, sets: [{ exerciseId: bench, weight: 80, reps: 8 }] });
  // Zero-minute past logged workout: counts toward streak & workouts, excluded from avgMinutes
  const zeroMin = logWorkout(db, '2026-01-08', 'UTC');
  addSet(db, addExercise(db, zeroMin, bench), { weight: 80, reps: 8, completed: true });

  // Unfinished workout should be completely ignored
  const open = startWorkout(db, { now: new Date('2026-01-12T08:00:00Z'), timeZone: 'UTC' });
  addSet(db, addExercise(db, open, bench), { weight: 80, reps: 8, completed: true });

  // Monday morning of Week 3 (2026-01-12): 0 workouts this week, streak still alive at 2!
  const c = counted(db);
  const mon = consistency(c.db, '2026-01-12', 3);
  assert.ok(c.count() <= 2, `expected <= 2 SQL queries, got ${c.count()}`);
  assert.equal(mon.currentStreak, 2);
  assert.equal(mon.longestStreak, 2);
  assert.equal(mon.workoutsThisWeek, 0);
  assert.equal(mon.workoutsAll, 6);
  assert.equal(mon.workoutsMonth, 6);
  assert.equal(mon.workingSetsMonth, 6); // warm-up & unfinished excluded
  assert.equal(mon.activeDays, 5); // 2026-01-05 had two workouts
  assert.equal(mon.avgMinutes, Math.round((45 + 60 + 75 + 60 + 30) / 5)); // 54 min
  assert.equal(mon.avgPerWeek, 2); // 6 workouts across 3 ISO weeks

  // Finish the open workout + 2 more in Week 3 -> currentStreak reaches 3!
  finishWorkout(db, open, new Date('2026-01-12T09:00:00Z'));
  addFinished(db, '2026-01-14', { minutes: 60 });
  addFinished(db, '2026-01-16', { minutes: 60 });
  const fri = consistency(db, '2026-01-16', 3);
  assert.equal(fri.currentStreak, 3);
  assert.equal(fri.longestStreak, 3);
  assert.equal(fri.workoutsThisWeek, 3);

  // Skip Week 4 (only 1 workout), then check Week 5 (2026-01-26) -> streak broken!
  addFinished(db, '2026-01-20', { minutes: 50 });
  const broken = consistency(db, '2026-01-26', 3);
  assert.equal(broken.currentStreak, 0);
  assert.equal(broken.longestStreak, 3);
  assert.equal(broken.workoutsThisWeek, 0);

  // Hit goal in Week 5 -> currentStreak restarts at 1 while longestStreak stays 3
  addFinished(db, '2026-01-26', { minutes: 50 });
  addFinished(db, '2026-01-28', { minutes: 50 });
  addFinished(db, '2026-01-30', { minutes: 50 });
  const restarted = consistency(db, '2026-01-31', 3);
  assert.equal(restarted.currentStreak, 1);
  assert.equal(restarted.longestStreak, 3);
  assert.equal(restarted.workoutsMonth, 11); // 2026-01-02..2026-01-31 (13 total minus Dec 29 and Dec 31)
  assert.equal(restarted.workoutsAll, 13);
});

// ---------------------------------------------------------------------------
// 2. Muscle Analysis, Delta & Recovery Freshness
// ---------------------------------------------------------------------------

test('muscleAnalysis computes deltas, recovery status, Push/Pull and Upper/Lower ratios in <= 2 queries', () => {
  const db = openDb(':memory:');
  const empty = muscleAnalysis(db, '2026-10-06', 'week');
  assert.deepEqual(empty.muscles, []);
  assert.equal(empty.balances.length, 2);
  assert.equal(empty.balances[0].ratio, null);
  assert.equal(empty.balances[1].ratio, null);

  seed(db);
  // Fixtures:
  // 2026-09-29: Push A (chest 5, shoulders 3.5, triceps 2.5) -> in previous week for today=2026-10-06
  // 2026-10-01: Pull B (back 6, biceps 3) -> 5 days ago -> 'fresh'
  // 2026-10-04: Legs (quads 3, glutes 3, hamstrings 3, back 1.5) -> 2 days ago -> 'recovering'
  // 2026-10-06: Push A (chest 4, shoulders 4.5, triceps 3) -> 0 days ago -> 'worked'
  // Wait: let's check exact Push A2 (2026-10-06) sets in cli/fixtures.ts:
  //   Bench: [1(W), 1, 1, 1] -> 3 working sets (chest 3, shoulders 1.5, triceps 1.5)
  //   OHP: [1, 1, 1] -> 3 working sets (shoulders 3, triceps 1.5)
  //   Cable Fly: [1, 0] -> 1 working set (chest 1)
  //   Total Push A2: chest 4, shoulders 4.5, triceps 3

  const c = counted(db);
  const week = muscleAnalysis(c.db, '2026-10-06', 'week');
  assert.ok(c.count() <= 2, `expected <= 2 SQL queries, got ${c.count()}`);
  assert.deepEqual([week.from, week.to, week.range], ['2026-09-30', '2026-10-06', 'week']);

  const byMuscle = new Map(week.muscles.map((m) => [m.muscle, m]));
  // Chest: cur=4, prev=5 (from Sep 29), delta=-1, lastDate=2026-10-06, daysSince=0 -> worked
  assert.equal(byMuscle.get('chest')?.sets, 4);
  assert.equal(byMuscle.get('chest')?.previousSets, 5);
  assert.equal(byMuscle.get('chest')?.delta, -1);
  assert.equal(byMuscle.get('chest')?.lastDate, '2026-10-06');
  assert.equal(byMuscle.get('chest')?.daysSince, 0);
  assert.equal(byMuscle.get('chest')?.status, 'worked');
  assert.deepEqual(byMuscle.get('chest')?.exercises, [{ exercise: 'Bench Press', sets: 3 }, { exercise: 'Cable Fly', sets: 1 }]);

  // Quads: cur=3, prev=0, delta=+3, lastDate=2026-10-04, daysSince=2 -> recovering
  assert.equal(byMuscle.get('quads')?.sets, 3);
  assert.equal(byMuscle.get('quads')?.previousSets, 0);
  assert.equal(byMuscle.get('quads')?.delta, 3);
  assert.equal(byMuscle.get('quads')?.daysSince, 2);
  assert.equal(byMuscle.get('quads')?.status, 'recovering');

  // Biceps: cur=3, prev=0, lastDate=2026-10-01, daysSince=5 -> fresh
  assert.equal(byMuscle.get('biceps')?.daysSince, 5);
  assert.equal(byMuscle.get('biceps')?.status, 'fresh');

  // Push = chest(4) + shoulders(4.5) + triceps(3) = 11.5
  // Pull = back(7.5) + biceps(3) = 10.5
  // Upper = 11.5 + 10.5 = 22
  // Lower = quads(3) + glutes(3) + hamstrings(3) = 9
  const [pushPull, upperLower] = week.balances;
  assert.equal(pushPull.leftSets, 11.5);
  assert.equal(pushPull.rightSets, 10.5);
  assert.equal(pushPull.ratio, Math.round((11.5 / 10.5) * 100) / 100);
  assert.equal(upperLower.leftSets, 22);
  assert.equal(upperLower.rightSets, 9);
  assert.equal(upperLower.ratio, Math.round((22 / 9) * 100) / 100);

  // 'all' range sets previousSets=0 and delta=0
  const all = muscleAnalysis(db, '2026-10-06', 'all');
  assert.equal(all.muscles.find((m) => m.muscle === 'chest')?.sets, 9);
  assert.equal(all.muscles.find((m) => m.muscle === 'chest')?.previousSets, 0);
  assert.equal(all.muscles.find((m) => m.muscle === 'chest')?.delta, 0);

  // 'month' range compares 30 days ending today vs preceding 30 days
  const month = muscleAnalysis(db, '2026-10-06', 'month');
  assert.deepEqual([month.from, month.to], ['2026-09-07', '2026-10-06']);
  assert.equal(month.muscles.find((m) => m.muscle === 'chest')?.sets, 9);

  // Muscle worked only in previous week shows negative delta and empty exercises
  const later = muscleAnalysis(db, '2026-10-12', 'week');
  const prevQuads = later.muscles.find((m) => m.muscle === 'quads');
  assert.equal(prevQuads?.sets, 0);
  assert.equal(prevQuads?.previousSets, 3);
  assert.equal(prevQuads?.delta, -3);
  assert.equal(prevQuads?.status, 'fresh');
  assert.deepEqual(prevQuads?.exercises, []);

  assert.throws(() => muscleAnalysis(db, 'bad-date'), /Invalid date/);
  assert.throws(() => muscleAnalysis(db, '2026-10-06', 'year' as never), /Range/);
});

// ---------------------------------------------------------------------------
// 3. Check-In / Readiness Summary
// ---------------------------------------------------------------------------

test('readinessSummary aggregates check-ins and correlates high vs low readiness volume', () => {
  const db = openDb(':memory:');
  assert.deepEqual(readinessSummary(db, '2026-10-10'), {
    count: 0,
    avgSleep: null,
    avgFeel: null,
    avgEnergy: null,
    points: [],
    highReadinessAvgVolume: null,
    lowReadinessAvgVolume: null,
  });

  const bench = createExercise(db, 'Bench Press', [{ muscle: 'chest', role: 'primary' }]);
  const pullups = db.all("SELECT id FROM exercise WHERE source = 'Pullups'")[0].id as string;
  logBodyWeight(db, 80, '2026-10-01');

  // High readiness workout 1 (avg = 4.67, vol = 100*10 = 1000)
  const w1 = addFinished(db, '2026-10-01', { name: 'Great Push', sets: [{ exerciseId: bench, weight: 100, reps: 10 }] });
  rateWorkout(db, w1, 'sleep', 5);
  rateWorkout(db, w1, 'feel', 4);
  rateWorkout(db, w1, 'energy', 5);

  // Only high bucket present so far -> both comparison averages must be null
  const onlyHigh = readinessSummary(db, '2026-10-10');
  assert.equal(onlyHigh.count, 1);
  assert.equal(onlyHigh.highReadinessAvgVolume, null);
  assert.equal(onlyHigh.lowReadinessAvgVolume, null);

  // Low readiness workout with 0 volume should not enable comparison yet
  const wZero = addFinished(db, '2026-10-02', { name: 'Empty Low' });
  rateWorkout(db, wZero, 'sleep', 1);
  const stillNoLowVol = readinessSummary(db, '2026-10-10');
  assert.equal(stillNoLowVol.highReadinessAvgVolume, null);
  assert.equal(stillNoLowVol.lowReadinessAvgVolume, null);

  // Low readiness workout (avg = 2.0, vol = 60*10 = 600)
  const w2 = addFinished(db, '2026-10-03', { name: 'Tired Day', sets: [{ exerciseId: bench, weight: 60, reps: 10 }] });
  rateWorkout(db, w2, 'sleep', 2);
  rateWorkout(db, w2, 'energy', 2);

  // High readiness workout 2 with bodyweight lift (avg = 4.0, vol = (80+20)*10 = 1000 + 1000 = 2000)
  const w3 = addFinished(db, '2026-10-06', {
    name: 'Weighted Pulls',
    sets: [
      { exerciseId: pullups, weight: 20, reps: 10 },
      { exerciseId: bench, weight: 100, reps: 10 },
    ],
  });
  rateWorkout(db, w3, 'sleep', 4);
  rateWorkout(db, w3, 'feel', 4);

  // Workout with no check-in is ignored
  addFinished(db, '2026-10-07', { name: 'No CheckIn', sets: [{ exerciseId: bench, weight: 90, reps: 5 }] });

  // Workout outside 10-day window is ignored
  const old = addFinished(db, '2026-09-01', { name: 'Old', sets: [{ exerciseId: bench, weight: 50, reps: 5 }] });
  rateWorkout(db, old, 'sleep', 1);

  const summary = readinessSummary(db, '2026-10-10', 15);
  assert.equal(summary.count, 4);
  assert.equal(summary.avgSleep, 3); // (5 + 1 + 2 + 4) / 4 = 3.0
  assert.equal(summary.avgFeel, 4); // (4 + 4) / 2 = 4.0
  assert.equal(summary.avgEnergy, 3.5); // (5 + 2) / 2 = 3.5
  assert.deepEqual(summary.points.map((p) => p.workoutId), [w1, wZero, w2, w3]);
  assert.equal(summary.points[3].volume, 2000);
  assert.equal(summary.highReadinessAvgVolume, 1500); // (1000 + 2000) / 2
  assert.equal(summary.lowReadinessAvgVolume, 600);
});

// ---------------------------------------------------------------------------
// 4. Fast Batched Lift Analytics & PR Timeline + Fast Lift Summaries
// ---------------------------------------------------------------------------

test('liftAnalytics computes trends, RPE, bodyweight PRs, tie handling, and duration holds in O(1) queries', () => {
  const db = openDb(':memory:');
  const bench = createExercise(db, 'Bench Press', [{ muscle: 'chest', role: 'primary' }]);
  const plank = exerciseId(db, 'Plank');
  const pullups = db.all("SELECT id FROM exercise WHERE source = 'Pullups'")[0].id as string;

  // Empty lift
  assert.deepEqual(liftAnalytics(db, bench), {
    volumeTrend: [],
    repsTrend: [],
    rpeTrend: [],
    avgRpe: null,
    totalWorkingSets: 0,
    totalReps: 0,
    totalVolume: 0,
    prTimeline: [],
  });

  // Session 1: 35 kg x 10 (e1RM = 35*(1+10/30) = 46.667), RPE 7 and 8
  const w1 = addFinished(db, '2026-10-01', {
    name: 'Push 1',
    sets: [
      { exerciseId: bench, weight: 20, reps: 10, type: 'warm-up' }, // excluded
      { exerciseId: bench, weight: 35, reps: 10, rpe: 7 },
      { exerciseId: bench, weight: 35, reps: 10, rpe: 8 },
    ],
  });
  // Session 2: 40 kg x 5 -> EXACT same e1RM (40*35 === 35*40 === 1400!), new WEIGHT PR only! No RPE.
  const w2 = addFinished(db, '2026-10-04', {
    name: 'Push 2',
    sets: [{ exerciseId: bench, weight: 40, reps: 5 }],
  });
  // Session 3: 35 kg x 8 -> no PR at all, plus a 0-rep failed working set
  addFinished(db, '2026-10-07', {
    name: 'Push 3',
    sets: [
      { exerciseId: bench, weight: 35, reps: 8, rpe: 9 },
      { exerciseId: bench, weight: 60, reps: 0, type: 'failure' },
    ],
  });
  // Session 4: 50 kg x 8 -> BOTH new weight PR and new e1RM PR!
  const w4 = addFinished(db, '2026-10-10', {
    name: 'Push 4',
    sets: [{ exerciseId: bench, weight: 50, reps: 8, rpe: 8.5 }],
  });

  const c = counted(db);
  const stats = liftAnalytics(c.db, bench);
  assert.equal(c.count(), 1, 'non-bodyweight liftAnalytics should run in 1 SQL query');
  assert.equal(stats.totalWorkingSets, 6); // 2 + 1 + 2 + 1
  assert.equal(stats.totalReps, 41); // 20 + 5 + 8 + 0 + 8
  assert.equal(stats.totalVolume, 700 + 200 + 280 + 400); // 1580
  assert.deepEqual(stats.volumeTrend, [
    { date: '2026-10-01', value: 700 },
    { date: '2026-10-04', value: 200 },
    { date: '2026-10-07', value: 280 },
    { date: '2026-10-10', value: 400 },
  ]);
  assert.deepEqual(stats.repsTrend, [
    { date: '2026-10-01', value: 20 },
    { date: '2026-10-04', value: 5 },
    { date: '2026-10-07', value: 8 },
    { date: '2026-10-10', value: 8 },
  ]);
  assert.deepEqual(stats.rpeTrend, [
    { date: '2026-10-01', value: 7.5 },
    { date: '2026-10-07', value: 9 },
    { date: '2026-10-10', value: 8.5 },
  ]);
  assert.equal(stats.avgRpe, 8.1); // (7 + 8 + 9 + 8.5) / 4 = 8.125 -> 8.1

  // PR timeline: newest first!
  assert.deepEqual(
    stats.prTimeline.map((m) => [m.date, m.workoutId, m.kind, m.weight, m.reps]),
    [
      ['2026-10-10', w4, 'weight', 50, 8],
      ['2026-10-10', w4, 'e1rm', 50, 8],
      ['2026-10-04', w2, 'weight', 40, 5],
      ['2026-10-01', w1, 'weight', 35, 10],
      ['2026-10-01', w1, 'e1rm', 35, 10],
    ],
  );
  assert.equal(stats.prTimeline[1].value, e1rm(50, 8));

  // Duration lift PR timeline
  const d1 = addFinished(db, '2026-10-02', { name: 'Core 1', sets: [{ exerciseId: plank, weight: 0, reps: 0, duration: 60 }] });
  addFinished(db, '2026-10-05', { name: 'Core 2', sets: [{ exerciseId: plank, weight: 0, reps: 0, duration: 55 }] });
  const d3 = addFinished(db, '2026-10-09', { name: 'Core 3', sets: [{ exerciseId: plank, weight: 10, reps: 0, duration: 90 }] });
  const plankStats = liftAnalytics(db, plank);
  assert.deepEqual(plankStats.volumeTrend, []);
  assert.deepEqual(plankStats.repsTrend, []);
  assert.equal(plankStats.totalWorkingSets, 3);
  assert.deepEqual(
    plankStats.prTimeline.map((m) => [m.workoutId, m.kind, m.duration, m.value]),
    [
      [d3, 'hold', 90, 90],
      [d1, 'hold', 60, 60],
    ],
  );

  // Bodyweight lift uses logged body weight for e1RM & volume, added weight for weight PR
  logBodyWeight(db, 80, '2026-10-01');
  addFinished(db, '2026-10-03', { name: 'Pull 1', sets: [{ exerciseId: pullups, weight: 0, reps: 10 }] });
  addFinished(db, '2026-10-08', { name: 'Pull 2', sets: [{ exerciseId: pullups, weight: 15, reps: 8 }] });
  c.reset();
  const bwStats = liftAnalytics(c.db, pullups);
  assert.ok(c.count() <= 2);
  assert.equal(bwStats.totalVolume, 80 * 10 + (80 + 15) * 8);
  assert.deepEqual(
    bwStats.prTimeline.map((m) => [m.date, m.kind, m.weight, m.bodyWeight]),
    [
      ['2026-10-08', 'weight', 15, 80],
      ['2026-10-08', 'e1rm', 15, 80],
      ['2026-10-03', 'e1rm', 0, 80],
    ],
  );
});

test('fastLiftSummaries matches progress() across lifts in <= 2 SQL queries total', () => {
  const db = openDb(':memory:');
  assert.deepEqual(fastLiftSummaries(db), []);

  seed(db);
  const plank = exerciseId(db, 'Plank');
  const run = exerciseId(db, 'Run');
  const pullups = db.all("SELECT id FROM exercise WHERE source = 'Pullups'")[0].id as string;
  logBodyWeight(db, 80, '2026-10-01');
  addFinished(db, '2026-10-07', {
    name: 'Mixed',
    sets: [
      { exerciseId: plank, weight: 0, reps: 0, duration: 75 },
      { exerciseId: run, weight: 0, reps: 0, duration: 1200 },
      { exerciseId: pullups, weight: 0, reps: 12 },
    ],
  });

  const c = counted(db);
  const rows = fastLiftSummaries(c.db);
  assert.ok(c.count() <= 2, `expected <= 2 SQL queries, got ${c.count()}`);

  // Distance mode ('Run') excluded
  assert.equal(rows.find((r) => r.name === 'Run'), undefined);
  // Most recently trained first
  assert.equal(rows[0].lastDate, '2026-10-07');

  const benchRow = rows.find((r) => r.name === 'Bench Press')!;
  const benchProg = progress(db, 'Bench Press');
  assert.equal(benchRow.sessions, 2);
  assert.equal(benchRow.lastDate, '2026-10-06');
  assert.equal(benchRow.bestWeight, benchProg.weight?.set.weight);
  assert.equal(benchRow.bestWeightReps, benchProg.weight?.set.reps);
  assert.equal(benchRow.bestE1rm, benchProg.estimate?.value);
  assert.equal(benchRow.bestE1rmWithBw, false);
  assert.equal(benchRow.longestHold, null);

  const plankRow = rows.find((r) => r.name === 'Plank')!;
  assert.equal(plankRow.mode, 'duration');
  assert.equal(plankRow.longestHold, 75);
  assert.equal(plankRow.bestWeight, null);
  assert.equal(plankRow.bestE1rm, null);

  const pullupsRow = rows.find((r) => r.id === pullups)!;
  assert.equal(pullupsRow.bestWeight, null);
  assert.equal(pullupsRow.bestE1rm, e1rm(80, 12));
  assert.equal(pullupsRow.bestE1rmWithBw, true);

  // Mixed lb / kg sets compare properly in kg and preserve winning set unit
  const benchId = exerciseId(db, 'Bench Press');
  addFinished(db, '2026-10-08', {
    name: 'Imperial Bench',
    sets: [{ exerciseId: benchId, weight: 225, unit: 'lb', reps: 5 }],
  });
  const updatedBench = fastLiftSummaries(db).find((r) => r.id === benchId)!;
  assert.equal(updatedBench.bestWeight, 225);
  assert.equal(updatedBench.bestWeightUnit, 'lb');
  assert.equal(updatedBench.bestWeightReps, 5);
  assert.equal(updatedBench.bestE1rm, e1rm(kg({ weight: 225, unit: 'lb' }), 5));
});

// ---------------------------------------------------------------------------
// 5. Full History Search, History Months & Monthly Calendar Browser
// ---------------------------------------------------------------------------

test('searchWorkouts filters multi-word queries across name/note/exercise with LIKE escaping in <= 2 queries', () => {
  const db = openDb(':memory:');
  assert.deepEqual(searchWorkouts(db), []);

  const [pushA, pullB, legs, pushA2] = seed(db);
  noteWorkout(db, pullB, '100% effort_test \\ PR day');
  rateWorkout(db, pushA2, 'sleep', 5);

  const c = counted(db);
  const all = searchWorkouts(c.db);
  assert.ok(c.count() <= 2, `expected <= 2 SQL queries, got ${c.count()}`);
  assert.deepEqual(all.map((w) => w.id), [pushA2, legs, pullB, pushA]);
  assert.equal(all[0].hasCheckIn, true);
  assert.equal(all[1].hasCheckIn, false);
  assert.deepEqual(all[0].exerciseNames, ['Bench Press', 'Overhead Press', 'Cable Fly']);
  assert.equal(all[0].workingSets, 7);
  assert.equal(all[0].minutes, 60);

  // Multi-word cross-field search: workout name + exercise name
  c.reset();
  const multi = searchWorkouts(c.db, { query: 'push overhead' });
  assert.ok(c.count() <= 2);
  assert.deepEqual(multi.map((w) => w.id), [pushA2, pushA]);

  // Search by note with escaped LIKE wildcards %, _, \
  assert.deepEqual(searchWorkouts(db, { query: '100%' }).map((w) => w.id), [pullB]);
  assert.deepEqual(searchWorkouts(db, { query: 'effort_test' }).map((w) => w.id), [pullB]);
  assert.deepEqual(searchWorkouts(db, { query: '\\' }).map((w) => w.id), [pullB]);
  assert.deepEqual(searchWorkouts(db, { query: 'effortXtest' }), []); // '_' was NOT treated as wildcard
  assert.deepEqual(searchWorkouts(db, { query: '%' }), [all.find((w) => w.id === pullB)!]); // '%' matched ONLY literal '%'

  // Filter by yearMonth
  assert.deepEqual(searchWorkouts(db, { yearMonth: '2026-09' }).map((w) => w.id), [pushA]);
  assert.deepEqual(searchWorkouts(db, { yearMonth: '2026-10' }).map((w) => w.id), [pushA2, legs, pullB]);
  assert.throws(() => searchWorkouts(db, { yearMonth: '2026-13' }), /Invalid yearMonth/);

  // Pagination with limit & offset
  assert.deepEqual(searchWorkouts(db, { limit: 2, offset: 1 }).map((w) => w.id), [legs, pullB]);
});

test('historyMonths summarizes finished workouts per month newest first', () => {
  const db = openDb(':memory:');
  assert.deepEqual(historyMonths(db), []);

  seed(db);
  logWorkout(db, '2026-08-15', 'UTC'); // 0 sets, 0 volume, still a finished workout!
  const months = historyMonths(db);
  assert.deepEqual(months.map((m) => m.month), ['2026-10', '2026-09', '2026-08']);
  assert.equal(months[0].workouts, 3);
  assert.equal(months[0].workingSets, 6 + 6 + 7);
  assert.equal(months[1].workouts, 1);
  assert.equal(months[1].workingSets, 7);
  assert.deepEqual(months[2], { month: '2026-08', workouts: 1, workingSets: 0, volume: 0 });
});

test('calendarMonth builds Monday-starting 35/42-day grids across leap years, Feb, and planned workouts', () => {
  const db = openDb(':memory:');
  seed(db);
  scheduleWeekday(db, 'tuesday', templateId(db, 'Push A'));
  scheduleWeekday(db, 'thursday', templateId(db, 'Pull B'));
  changeDay(db, '2026-10-08', null); // Override Thursday to rest
  changeDay(db, '2026-10-10', templateId(db, 'Legs')); // One-off Saturday plan

  // Oct 2026: Oct 1 is Thursday (leading=3) + 31 = 34 -> 35 days (2026-09-28 Mon .. 2026-11-01 Sun)
  const oct = calendarMonth(db, 2026, 10, '2026-10-06');
  assert.equal(oct.length, 35);
  assert.equal(oct[0].date, '2026-09-28');
  assert.equal(oct[0].inMonth, false);
  assert.equal(oct.at(-1)?.date, '2026-11-01');
  assert.equal(oct.at(-1)?.inMonth, false);
  assert.equal(oct.filter((d) => d.inMonth).length, 31);

  // Past Tuesday (2026-09-29 < today): workouts & sets shown, plannedName is null
  const sep29 = oct.find((d) => d.date === '2026-09-29')!;
  assert.equal(sep29.workouts, 1);
  assert.equal(sep29.sets, 7);
  assert.equal(sep29.plannedName, null);
  assert.equal(sep29.plannedDone, false);

  // Today Tuesday (2026-10-06): planned Push A AND finished -> plannedDone true
  const oct6 = oct.find((d) => d.date === '2026-10-06')!;
  assert.equal(oct6.plannedName, 'Push A');
  assert.equal(oct6.plannedDone, true);
  assert.equal(oct6.sets, 7);

  // Future overridden rest day (2026-10-08)
  const oct8 = oct.find((d) => d.date === '2026-10-08')!;
  assert.equal(oct8.plannedName, null);
  assert.equal(oct8.plannedDone, false);

  // Future one-off plan (2026-10-10)
  const oct10 = oct.find((d) => d.date === '2026-10-10')!;
  assert.equal(oct10.plannedName, 'Legs');
  assert.equal(oct10.plannedDone, false);

  // Future weekly plan (2026-10-13 Tue)
  assert.equal(oct.find((d) => d.date === '2026-10-13')?.plannedName, 'Push A');

  // Leap year Feb 2024: 29 days inMonth, starts Monday 2024-01-29, 35 days
  const feb24 = calendarMonth(db, 2024, 2, '2026-10-06');
  assert.equal(feb24.length, 35);
  assert.equal(feb24[0].date, '2024-01-29');
  assert.equal(feb24.filter((d) => d.inMonth).length, 29);
  assert.equal(feb24.find((d) => d.date === '2024-02-29')?.inMonth, true);

  // Non-leap Feb 2026: 28 days inMonth, starts Monday 2026-01-26, 35 days
  const feb26 = calendarMonth(db, 2026, 2, '2026-10-06');
  assert.equal(feb26.length, 35);
  assert.equal(feb26.filter((d) => d.inMonth).length, 28);
  assert.equal(feb26.find((d) => d.date === '2026-02-29'), undefined);

  // Non-leap Feb 2027 (Feb 1 is Monday -> 0 + 28 = 28 -> padded to 35 days)
  const feb27 = calendarMonth(db, 2027, 2, '2026-10-06');
  assert.equal(feb27.length, 35);
  assert.equal(feb27[0].date, '2027-02-01');
  assert.equal(feb27.filter((d) => d.inMonth).length, 28);

  // 42-day grid: Aug 2026 (Aug 1 is Saturday -> leading 5 + 31 = 36 > 35 -> 42 days)
  const aug26 = calendarMonth(db, 2026, 8, '2026-10-06');
  assert.equal(aug26.length, 42);
  assert.equal(aug26[0].date, '2026-07-27');
  assert.equal(aug26.at(-1)?.date, '2026-09-06');

  assert.throws(() => calendarMonth(db, 2026, 0, '2026-10-06'), /Month/);
  assert.throws(() => calendarMonth(db, 2026, 13, '2026-10-06'), /Month/);
  assert.throws(() => calendarMonth(db, 2026, 10, 'bad'), /Invalid date/);
});

// ---------------------------------------------------------------------------
// 6. Session Delta & Plain-Text Workout Formatter
// ---------------------------------------------------------------------------

test('workoutDelta compares against previous template or case-insensitive name match', () => {
  const db = openDb(':memory:');
  const [pushA, pullB, , pushA2] = seed(db);

  assert.throws(() => workoutDelta(db, 'missing-id'), /Not found/);
  assert.equal(workoutDelta(db, pushA), null);
  assert.equal(workoutDelta(db, pullB), null);

  // Push A2 (Oct 6) vs Push A (Sep 29): same template_id
  // Push A: Bench 82.5*8*3=1980, OHP 50*6*2=600, Fly 15*12+10*10=280 -> total 2860 kg, 7 sets
  // Push A2: Bench 82.5*8*3=1980, OHP 50*6*3=900, Fly 15*12=180 -> total 3060 kg, 7 sets
  const d = workoutDelta(db, pushA2);
  assert.deepEqual(d, {
    prevWorkoutId: pushA,
    prevDate: '2026-09-29',
    prevName: 'Push A',
    volumeDiff: 200,
    setsDiff: 0,
  });

  // Template match still works if renamed
  renameWorkout(db, pushA2, 'Push Heavy');
  assert.equal(workoutDelta(db, pushA2)?.prevWorkoutId, pushA);

  // Case-insensitive name match when template_id is NULL
  const bench = exerciseId(db, 'Bench Press');
  const manual1 = addFinished(db, '2026-10-08', { name: 'Upper Power', sets: [{ exerciseId: bench, weight: 100, reps: 5 }] });
  const manual2 = addFinished(db, '2026-10-12', {
    name: 'upper power',
    sets: [
      { exerciseId: bench, weight: 100, reps: 5 },
      { exerciseId: bench, weight: 100, reps: 5 },
    ],
  });
  assert.deepEqual(workoutDelta(db, manual2), {
    prevWorkoutId: manual1,
    prevDate: '2026-10-08',
    prevName: 'Upper Power',
    volumeDiff: 500,
    setsDiff: 1,
  });

  // Different template with same renamed title does not match another template's run
  const otherTpl = createTemplate(db, 'Other Plan', [{ exerciseId: bench, sets: [{ type: 'normal', weight: 50, reps: 5 }] }]);
  const otherRun = addFinished(db, '2026-10-13', { template: otherTpl, sets: [{ exerciseId: bench, weight: 50, reps: 5 }] });
  renameWorkout(db, otherRun, 'Push A');
  assert.equal(workoutDelta(db, otherRun), null);

  // Bodyweight delta uses each workout's own date for bodyweight lookup (not latest measurement for both)
  const pullups = db.all("SELECT id FROM exercise WHERE source = 'Pullups'")[0].id as string;
  logBodyWeight(db, 70, '2026-01-01');
  logBodyWeight(db, 80, '2026-02-01');
  const bw1 = addFinished(db, '2026-01-10', { name: 'Calisthenics', sets: [{ exerciseId: pullups, weight: 0, reps: 10 }] });
  const bw2 = addFinished(db, '2026-02-10', { name: 'Calisthenics', sets: [{ exerciseId: pullups, weight: 0, reps: 10 }] });
  assert.deepEqual(workoutDelta(db, bw2), {
    prevWorkoutId: bw1,
    prevDate: '2026-01-10',
    prevName: 'Calisthenics',
    volumeDiff: 100,
    setsDiff: 0,
  });
});

test('formatWorkoutText renders header, check-in, set types, RPE/RIR, PRs, comments, and all modes', () => {
  const db = openDb(':memory:');
  const bench = createExercise(db, 'Bench Press', [{ muscle: 'chest', role: 'primary' }]);
  const plank = exerciseId(db, 'Plank');
  const run = createExercise(db, 'Easy Run', [{ muscle: 'quads', role: 'primary' }], { mode: 'distance' });
  const sprints = createExercise(db, 'Sprints', [{ muscle: 'quads', role: 'primary' }], { mode: 'interval' });
  const stretch = createExercise(db, 'Stretch', [], { mode: 'check' });
  const pullups = db.all("SELECT id FROM exercise WHERE source = 'Pullups'")[0].id as string;
  logBodyWeight(db, 80, '2026-10-01');

  // Earlier baseline session so Session 2 triggers ★ PR
  addFinished(db, '2026-10-01', {
    name: 'Baseline',
    sets: [
      { exerciseId: bench, weight: 80, reps: 8 },
      { exerciseId: plank, weight: 0, reps: 0, duration: 60 },
    ],
  });

  const wId = startWorkout(db, { now: new Date('2026-10-05T08:00:00Z'), timeZone: 'UTC' });
  renameWorkout(db, wId, 'Full Mix');
  noteWorkout(db, wId, 'Felt locked in');
  rateWorkout(db, wId, 'sleep', 4);
  rateWorkout(db, wId, 'feel', 5);
  rateWorkout(db, wId, 'energy', 4);

  const weBench = addExercise(db, wId, bench);
  noteExercise(db, weBench, 'Paused reps');
  addSet(db, weBench, { type: 'warm-up', weight: 40, reps: 10, completed: true });
  addSet(db, weBench, { type: 'normal', weight: 85, reps: 8, rpe: 8.5, comment: 'smooth', completed: true }); // ★ PR!
  addSet(db, weBench, { type: 'drop', weight: 60, reps: 10, completed: true });
  addSet(db, weBench, { type: 'failure', weight: 60, reps: 7, rpe: 10, completed: true });
  addSet(db, weBench, { type: 'normal', weight: 85, reps: 5, completed: false }); // incomplete -> omitted

  const wePull = addExercise(db, wId, pullups);
  addSet(db, wePull, { weight: 0, reps: 10, completed: true });
  addSet(db, wePull, { weight: 10, reps: 6, completed: true });

  const wePlank = addExercise(db, wId, plank);
  addSet(db, wePlank, { weight: 0, reps: 0, duration: 90, completed: true }); // ★ PR!

  const weRun = addExercise(db, wId, run);
  addSet(db, weRun, { weight: 0, reps: 0, distance: 5, distanceUnit: 'km', duration: 1500, completed: true });

  const weSprints = addExercise(db, wId, sprints);
  addSet(db, weSprints, { weight: 0, reps: 0, rounds: 4, duration: 30, recovery: 90, completed: true });

  const weStretch = addExercise(db, wId, stretch);
  addSet(db, weStretch, { weight: 0, reps: 0, completed: true });

  finishWorkout(db, wId, new Date('2026-10-05T08:50:00Z'));

  const textRpe = formatWorkoutText(db, wId, { weightUnit: 'kg', distanceUnit: 'km', intensityScale: 'rpe' });
  assert.match(textRpe, /^Full Mix\n2026-10-05 · 50 min · 9 sets · /);
  assert.match(textRpe, /Sleep 4\/5 · Feeling 5\/5 · Energy 4\/5/);
  assert.match(textRpe, /Felt locked in/);
  assert.match(textRpe, /Note: Paused reps/);
  assert.match(textRpe, /\[W\] 40 kg × 10/);
  assert.match(textRpe, /1\. 85 kg × 8 · RPE 8\.5 ★ PR — smooth/);
  assert.match(textRpe, /\[D\] 60 kg × 10/);
  assert.match(textRpe, /\[F\] 60 kg × 7 · RPE 10/);
  assert.doesNotMatch(textRpe, /85 kg × 5/); // incomplete omitted
  assert.match(textRpe, /BW × 10/);
  assert.match(textRpe, /BW \+ 10 kg × 6/);
  assert.match(textRpe, /1:30 ★ PR/);
  assert.match(textRpe, /5 km in 25:00/);
  assert.match(textRpe, /4 × 0:30\/1:30/);
  assert.match(textRpe, /Done/);

  // RIR mode & imperial units
  const textRir = formatWorkoutText(db, wId, { weightUnit: 'lb', distanceUnit: 'mi', intensityScale: 'rir' });
  assert.match(textRir, /RIR 1\.5 ★ PR — smooth/);
  assert.match(textRir, /RIR 0/);
  assert.match(textRir, /lb/);
  assert.match(textRir, /mi in 25:00/);

  // Falls back to DB settings when opts omitted
  setSetting(db, 'intensityScale', 'rir');
  assert.match(formatWorkoutText(db, wId), /RIR 1\.5/);

  // 0-minute logged workout omits duration and check-in line when absent
  const quick = logWorkout(db, '2026-10-06', 'UTC');
  addSet(db, addExercise(db, quick, bench), { weight: 60, reps: 5, rpe: null, comment: null, completed: true });
  const quickText = formatWorkoutText(db, quick, { weightUnit: 'kg' });
  assert.match(quickText, /^Workout\n2026-10-06 · 1 set · 300 kg\n\nBench Press\n  1\. 60 kg × 5$/);
  assert.doesNotMatch(quickText, /min/);
});

// ---------------------------------------------------------------------------
// 7. Scale Benchmark: 300 workouts (3 years, ~6,000 working sets, 30 exercises)
// ---------------------------------------------------------------------------

test('scale benchmark: 300 workouts (~6,000 sets across 30 exercises) completes in < 500ms with O(1) queries', () => {
  const db = openDb(':memory:');
  const musclePool = [
    ['chest', 'triceps'],
    ['back', 'biceps'],
    ['quads', 'glutes'],
    ['hamstrings', 'lower back'],
    ['shoulders', 'triceps'],
    ['lats', 'biceps'],
  ];

  // Create 30 exercises (27 reps, 2 duration, 1 catalog bodyweight)
  const exIds: string[] = [];
  transaction(db, () => {
    for (let i = 0; i < 27; i++) {
      const [p, s] = musclePool[i % musclePool.length];
      const id = createId();
      db.run('INSERT INTO exercise (id, name, mode, rest) VALUES (?, ?, ?, ?)', [id, i === 0 ? 'Bench Press Benchmark' : `Lift ${i}`, 'reps', 120]);
      db.run("INSERT INTO exercise_muscle (exercise_id, muscle, role) VALUES (?, ?, 'primary')", [id, p]);
      db.run("INSERT INTO exercise_muscle (exercise_id, muscle, role) VALUES (?, ?, 'secondary')", [id, s]);
      exIds.push(id);
    }
    for (let i = 0; i < 2; i++) {
      const id = createId();
      db.run('INSERT INTO exercise (id, name, mode, rest) VALUES (?, ?, ?, ?)', [id, `Hold ${i}`, 'duration', 60]);
      db.run("INSERT INTO exercise_muscle (exercise_id, muscle, role) VALUES (?, ?, 'primary')", [id, 'abdominals']);
      exIds.push(id);
    }
    const pullupsId = db.all("SELECT id FROM exercise WHERE source = 'Pullups'")[0].id as string;
    exIds.push(pullupsId);

    // Seed 30 body weight measurements over 3 years
    const bwSeriesId = createId();
    db.run("INSERT INTO measurement_series (id, name, preset, kind) VALUES (?, 'Body weight', 'body-weight', 'weight')", [bwSeriesId]);
    for (let i = 0; i < 30; i++) {
      db.run("INSERT INTO measurement (id, series_id, date, value, unit) VALUES (?, ?, ?, ?, 'kg')", [
        createId(),
        bwSeriesId,
        addDays('2024-01-01', i * 36),
        78 + (i % 6) * 0.5,
      ]);
    }

    // Seed 300 workouts over ~3 years, 5 exercises × 4 working sets = 20 working sets/workout = 6,000 working sets!
    const tplIds = Array.from({ length: 6 }, (_, i) => {
      const id = createId();
      db.run('INSERT INTO template (id, name) VALUES (?, ?)', [id, `Split ${i + 1}`]);
      return id;
    });

    const startDate = '2024-01-01';
    for (let w = 0; w < 300; w++) {
      const date = addDays(startDate, Math.floor(w * 3.5));
      const wId = createId();
      const tpl = tplIds[w % tplIds.length];
      const sleep = w % 3 === 0 ? ((w % 5) + 1) : null;
      const feel = w % 3 === 0 ? (((w + 1) % 5) + 1) : null;
      const energy = w % 3 === 0 ? (((w + 2) % 5) + 1) : null;
      db.run(
        'INSERT INTO workout (id, template_id, name, date, time_zone, started_at, finished_at, note, sleep, feel, energy) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          wId,
          tpl,
          `Split ${(w % 6) + 1}`,
          date,
          'UTC',
          `${date}T08:00:00.000Z`,
          `${date}T08:55:00.000Z`,
          w % 10 === 0 ? `Bench focus cycle ${w}` : null,
          sleep,
          feel,
          energy,
        ],
      );

      for (let eIdx = 0; eIdx < 5; eIdx++) {
        const exSlot = ((w % 6) * 5 + eIdx) % 30;
        const exId = exIds[exSlot];
        const weId = createId();
        db.run('INSERT INTO workout_exercise (id, workout_id, exercise_id, position) VALUES (?, ?, ?, ?)', [weId, wId, exId, eIdx]);
        db.run('INSERT INTO workout_exercise_muscle (workout_exercise_id, muscle, role) SELECT ?, muscle, role FROM exercise_muscle WHERE exercise_id = ?', [weId, exId]);

        const isDuration = exSlot === 27 || exSlot === 28;
        for (let sIdx = 0; sIdx < 4; sIdx++) {
          db.run(
            `INSERT INTO workout_set (id, workout_exercise_id, position, type, weight, unit, reps, reps_entered, completed, duration, rpe)
             VALUES (?, ?, ?, 'normal', ?, 'kg', ?, 1, 1, ?, ?)`,
            [
              createId(),
              weId,
              sIdx,
              isDuration ? 0 : 60 + Math.floor(w / 10) * 2.5 + sIdx * 2.5,
              isDuration ? 0 : 8,
              isDuration ? 45 + Math.floor(w / 15) * 5 : null,
              7 + (sIdx % 3) * 0.5,
            ],
          );
        }
      }
    }
  });

  const today = '2026-11-20';
  const benchId = exIds[0];
  const c = counted(db);

  const measure = <T>(label: string, fn: () => T) => {
    c.reset();
    const t0 = performance.now();
    const result = fn();
    const ms = performance.now() - t0;
    return { label, result, ms, queries: c.count() };
  };

  const mLifts = measure('fastLiftSummaries', () => fastLiftSummaries(c.db));
  const mCons = measure('consistency', () => consistency(c.db, today, 2));
  const mMuscle = measure('muscleAnalysis', () => muscleAnalysis(c.db, today, 'month'));
  const mSearch = measure('searchWorkouts', () => searchWorkouts(c.db, { query: 'bench' }));
  const mLift = measure('liftAnalytics', () => liftAnalytics(c.db, benchId));
  const mReady = measure('readinessSummary', () => readinessSummary(c.db, today, 90));
  const mMonths = measure('historyMonths', () => historyMonths(c.db));
  const mCal = measure('calendarMonth', () => calendarMonth(c.db, 2026, 11, today));

  const coreTotalMs = mLifts.ms + mCons.ms + mMuscle.ms + mSearch.ms + mLift.ms;
  const allTotalMs = coreTotalMs + mReady.ms + mMonths.ms + mCal.ms;

  console.log(
    '[analytics benchmark 300 workouts / 6,000 sets]',
    [mLifts, mCons, mMuscle, mSearch, mLift, mReady, mMonths, mCal]
      .map((m) => `${m.label}=${m.ms.toFixed(1)}ms(${m.queries}q)`)
      .join(' | '),
    `| core=${coreTotalMs.toFixed(1)}ms | total=${allTotalMs.toFixed(1)}ms`,
  );

  // Verify correctness on scaled data
  assert.equal(mLifts.result.length, 30);
  assert.equal(mCons.result.workoutsAll, 300);
  assert.ok(mMuscle.result.muscles.length > 0);
  assert.ok(mSearch.result.length >= 50);
  assert.equal(mLift.result.totalWorkingSets, 200);
  assert.ok(mLift.result.prTimeline.length > 5);
  assert.ok(mMonths.result.length >= 30);
  assert.equal(mCal.result.length, 42); // Nov 2026 starts Sunday -> 42 days

  // Verify O(1) batched SQL query bounds
  assert.ok(mLifts.queries <= 2, `fastLiftSummaries used ${mLifts.queries} queries`);
  assert.ok(mCons.queries <= 2, `consistency used ${mCons.queries} queries`);
  assert.ok(mMuscle.queries <= 2, `muscleAnalysis used ${mMuscle.queries} queries`);
  assert.ok(mSearch.queries <= 2, `searchWorkouts used ${mSearch.queries} queries`);
  assert.ok(mLift.queries <= 2, `liftAnalytics used ${mLift.queries} queries`);

  // Verify strict latency budget (< 500ms combined)
  assert.ok(coreTotalMs < 500, `core analytics exceeded 500ms budget: ${coreTotalMs.toFixed(1)}ms`);
});
