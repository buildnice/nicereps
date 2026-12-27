import assert from 'node:assert/strict';
import test from 'node:test';

import { openDb } from '../cli/db.ts';
import { seed } from '../cli/fixtures.ts';
import { bodyweight } from '../assets/catalog/bodyweight.ts';
import { catalog } from '../assets/catalog/exercises.ts';
import type { Db } from '../src/data/db.ts';
import { exerciseId } from '../src/data/queries.ts';
import { addMeasurement, bodyWeight, bodyWeightLookup, logBodyWeight } from '../src/domain/measurements.ts';
import { advance, e1rm, localDate, personalBests, progressed, recordedFields, repMaxes, shownFields, unusual, wholeIn } from '../src/domain/rules.ts';
import {
  addExercise,
  addSet,
  calendar,
  correctSet,
  createTemplate,
  deleteWorkout,
  finishWorkout,
  getSetting,
  getWorkout,
  history,
  homeLayout,
  intensityScale,
  logWorkout,
  moveWorkout,
  muscleTotals,
  progress,
  prSets,
  remapExercise,
  renameWorkout,
  setSetting,
  startWorkout,
  weeklyGoal,
  workoutLiveTotals,
  workoutsOn,
  lifts,
  totalVolume,
  weeklyVolume,
  workoutSummary,
  suggest,
  personalRecords,
  starRecord,
} from '../src/domain/workouts.ts';

const setup = () => {
  const db = openDb(':memory:');
  const [pushA, pullB, legs, pushA2] = seed(db);
  return { db, pushA: getWorkout(db, pushA), pullB, legs, pushA2: getWorkout(db, pushA2) };
};

const totals = (db: ReturnType<typeof openDb>, date = '2026-10-04') => Object.fromEntries(muscleTotals(db, date).totals.map((t) => [t.muscle, t.sets]));

const fixtureWeek = { back: 7.5, chest: 5, shoulders: 3.5, biceps: 3, glutes: 3, hamstrings: 3, quads: 3, triceps: 2.5 };

test('muscle sets over the last 7 days count completed normal and drop sets only', () => {
  const { db } = setup();
  const week = muscleTotals(db, '2026-10-04');
  assert.deepEqual([week.from, week.to], ['2026-09-28', '2026-10-04']);
  assert.deepEqual(totals(db), fixtureWeek);
});

test('each muscle breaks down into the exercises that make up its sets', () => {
  const { db } = setup();
  for (const m of muscleTotals(db, '2026-10-04').totals)
    assert.equal(m.exercises.reduce((sum, e) => sum + e.sets, 0), m.sets, m.muscle);
  const by = (muscle: string) => muscleTotals(db, '2026-10-04').totals.find((m) => m.muscle === muscle)?.exercises.map((e) => `${e.exercise} ${e.sets}`);
  assert.deepEqual(by('back'), ['Barbell Row 3', 'Pull-up 3', 'Romanian Deadlift 1.5']);
  assert.deepEqual(by('triceps'), ['Bench Press 1.5', 'Overhead Press 1']);
});

test('muscle sets cover the 7 days ending on the given date', () => {
  const { db } = setup();
  assert.equal(totals(db, '2026-10-03').quads, undefined);
  assert.equal(totals(db, '2026-10-10').quads, 3);
  assert.equal(totals(db, '2026-10-11').quads, undefined);
  assert.equal(totals(db, '2026-10-05').chest, 5);
  assert.throws(() => setSetting(db, 'weightUnit', 'stone'));
});

test('workout date is the local date of its time zone', () => {
  const { pushA } = setup();
  assert.equal(pushA.date, '2026-09-29');
  assert.equal(pushA.startedAt, '2026-09-28T20:30:00.000Z');
  assert.equal(localDate(new Date('2026-09-28T20:30:00Z'), 'UTC'), '2026-09-28');
});

test('corrections update totals', () => {
  const { db, pushA, legs } = setup();
  const [bench, press] = pushA.exercises;
  correctSet(db, bench.sets[0].id, { type: 'normal' });
  correctSet(db, press.sets[2].id, { reps: 8, completed: true });
  moveWorkout(db, legs, '2026-10-06');
  assert.deepEqual(totals(db), { back: 6, chest: 6, shoulders: 5, biceps: 3, triceps: 3.5 });
});

test('a workout can be renamed but not blanked', () => {
  const { db, pushA } = setup();
  renameWorkout(db, pushA.id, '  Push heavy ');
  assert.equal(getWorkout(db, pushA.id).name, 'Push heavy');
  assert.throws(() => renameWorkout(db, pushA.id, ' '), /name is required/);
});

test('a mapping correction changes only that workout', () => {
  const { db, pushA, pushA2 } = setup();
  remapExercise(db, pushA.exercises[2].id, [{ muscle: 'shoulders', role: 'primary' }]);
  assert.deepEqual(totals(db), { ...fixtureWeek, chest: 3, shoulders: 5.5 });
  assert.deepEqual(getWorkout(db, pushA2.id).exercises[2].mapping, [{ muscle: 'chest', role: 'primary' }]);
});

test('workouts are independent of their template', () => {
  const { db, pushA } = setup();
  correctSet(db, pushA.exercises[0].sets[1].id, { weight: 200 });
  const next = getWorkout(db, startWorkout(db, { templateId: db.all("SELECT id FROM template WHERE name = 'Push A'")[0].id as string }));
  assert.equal(next.exercises[0].sets[1].weight, 82.5);
  assert.ok(next.exercises.every((e) => e.sets.every((s) => !s.completed)));
  assert.equal(history(db).length, 4);
});

test('invalid input is rejected without writes', () => {
  const { db, pushA } = setup();
  const exercise = pushA.exercises[0];
  assert.throws(() => addSet(db, exercise.id, { type: 'cluster' as never, weight: 1, reps: 1 }), /set type/);
  assert.throws(() => addSet(db, exercise.id, { type: 'normal', weight: -1, reps: 1 }));
  assert.throws(() => correctSet(db, exercise.sets[0].id, { reps: 1.5 }));
  assert.throws(() => moveWorkout(db, pushA.id, '2026-02-30'), /Invalid date/);
  assert.throws(() => moveWorkout(db, pushA.id, '2999-01-01'), /Cannot move a workout to a future date/);
  assert.throws(() => remapExercise(db, exercise.id, [{ muscle: ' ', role: 'primary' }]));
  assert.deepEqual(getWorkout(db, pushA.id), pushA);
});

test('mapping muscles are trimmed and impossible dates rejected', () => {
  const { db, pushA } = setup();
  remapExercise(db, pushA.exercises[0].id, [{ muscle: ' chest ', role: 'primary' }]);
  assert.deepEqual(getWorkout(db, pushA.id).exercises[0].mapping, [{ muscle: 'chest', role: 'primary' }]);
  assert.throws(() => moveWorkout(db, pushA.id, '2026-13-01'), /Invalid date/);
  assert.throws(() => muscleTotals(db, '2026-13-01'), /Invalid date/);
});

test('records use working sets, keep the earliest tie and name their source set', () => {
  const { db, pushA } = setup();
  const bench = pushA.exercises[0];
  const p = progress(db, 'Bench Press');
  assert.equal(p.sessions.length, 2);
  assert.equal(p.weight?.set.id, bench.sets[1].id);
  assert.equal(p.weight?.workoutId, pushA.id);
  assert.equal(p.estimate?.value, e1rm(82.5, 8));
  assert.deepEqual(
    p.reps.map((r) => [r.set.weight, r.set.reps, r.date]),
    [[82.5, 8, '2026-09-29']],
  );
  assert.equal(e1rm(100, 30), 200);
});

test('weights by rep count keep the heaviest, earliest on ties, and skip warm-ups', () => {
  const { db, pushA2 } = setup();
  const bench = pushA2.exercises[0];
  correctSet(db, bench.sets[2].id, { weight: 90, reps: 5 });
  correctSet(db, bench.sets[3].id, { weight: 80, reps: 8 });
  assert.deepEqual(
    progress(db, 'Bench Press').weights.map((r) => [r.set.weight, r.set.reps, r.date]),
    [[90, 5, '2026-10-06'], [82.5, 8, '2026-09-29']],
  );
});

test('editing an old workout updates its totals and records', () => {
  const { db, pushA } = setup();
  const bench = pushA.exercises[0];
  correctSet(db, bench.sets[2].id, { weight: 90, reps: 5 });
  correctSet(db, bench.sets[0].id, { weight: 120 });
  const p = progress(db, 'Bench Press');
  assert.equal(p.weight?.set.id, bench.sets[2].id);
  assert.deepEqual([p.estimate?.value, p.estimate?.set.id], [105, bench.sets[2].id]);
  assert.deepEqual(
    p.reps.map((r) => [r.set.weight, r.set.reps]),
    [
      [90, 5],
      [82.5, 8],
    ],
  );
  correctSet(db, bench.sets[2].id, { completed: false });
  correctSet(db, bench.sets[1].id, { type: 'warm-up' });
  assert.deepEqual(totals(db), { ...fixtureWeek, chest: 3, shoulders: 2.5, triceps: 1.5 });
  moveWorkout(db, pushA.id, '2026-10-05');
  assert.equal(progress(db, 'Bench Press').weight?.date, '2026-10-05');
  assert.equal(totals(db).chest, undefined);
  assert.equal(totals(db, '2026-10-06').chest, 7);
});

test('a workout logged on a past date is finished, editable and deletable', () => {
  const { db } = setup();
  assert.throws(() => logWorkout(db, '2026-02-30'));
  assert.throws(() => logWorkout(db, '2999-01-01'));
  const id = logWorkout(db, '2026-09-30', 'Australia/Brisbane');
  const logged = getWorkout(db, id);
  assert.equal(logged.date, '2026-09-30');
  assert.ok(logged.finishedAt);
  assert.deepEqual(workoutsOn(db, '2026-09-30').map((w) => w.id), [id]);
  const squat = addExercise(db, id, db.all("SELECT id FROM exercise WHERE name = 'Back Squat'")[0].id as string);
  addSet(db, squat, { weight: 100, reps: 5, completed: true });
  assert.equal(totals(db).quads, 4);
  assert.equal(progress(db, 'Back Squat').weight?.set.weight, 102.5);
  startWorkout(db);
  deleteWorkout(db, id);
  assert.equal(totals(db).quads, 3);
  assert.throws(() => deleteWorkout(db, id));
});

test('history loads every workout\'s exercises, mappings and sets as each workout alone does', () => {
  const { db } = setup();
  logWorkout(db, '2026-09-30', 'Australia/Brisbane');
  const all = history(db);
  assert.equal(all.length, 5);
  assert.deepEqual(all, all.map((w) => getWorkout(db, w.id)));
  assert.deepEqual(all.find((w) => w.date === '2026-09-30')?.exercises, []);
  const bench = history(db, 'Bench Press');
  assert.deepEqual(bench.map((w) => w.exercises.map((e) => e.name)), [['Bench Press'], ['Bench Press']]);
  assert.deepEqual(bench.map((w) => w.exercises[0]), bench.map((w) => getWorkout(db, w.id).exercises.find((e) => e.name === 'Bench Press')));
});

test('equal records across sessions keep the earliest, including equal e1RM', () => {
  const { db, pushA, pushA2 } = setup();
  correctSet(db, pushA.exercises[0].sets[1].id, { weight: 35, reps: 10 });
  correctSet(db, pushA2.exercises[0].sets[1].id, { weight: 40, reps: 5 });
  for (const w of [pushA, pushA2]) for (const s of w.exercises[0].sets.slice(2)) correctSet(db, s.id, { completed: false });
  const p = progress(db, 'Bench Press');
  assert.equal(p.estimate?.set.id, pushA.exercises[0].sets[1].id);
  correctSet(db, pushA2.exercises[0].sets[1].id, { weight: 35, reps: 10 });
  assert.equal(progress(db, 'Bench Press').weight?.workoutId, pushA.id);
});

test('earlier sessions follow a corrected date', () => {
  const { db, pushA, pushA2 } = setup();
  assert.equal(history(db, 'Bench Press', 1, pushA2)[0].id, pushA.id);
  moveWorkout(db, pushA2.id, '2026-09-20');
  assert.equal(history(db, 'Bench Press', 1, { ...pushA2, date: '2026-09-20' }).length, 0);
  assert.equal(history(db, 'Bench Press', 1, pushA)[0].id, pushA2.id);
  correctSet(db, pushA2.exercises[0].sets[1].id, { weight: 70 });
  const fresh = addExercise(db, logWorkout(db, '2026-09-25', 'Australia/Brisbane'), pushA.exercises[0].exerciseId);
  addSet(db, fresh);
  assert.equal(getWorkout(db, db.all('SELECT workout_id FROM workout_exercise WHERE id = ?', [fresh])[0].workout_id as string).exercises[0].sets[0].weight, 70);
});

test('volume adds the body weight logged on or before the workout date, else the first, to bodyweight lifts', () => {
  const { db } = setup();
  assert.ok([...bodyweight].every((source) => catalog[source]?.mode === 'reps'));
  const week = totalVolume(db, '2026-10-09', 'week');
  const pullups = db.all("SELECT id FROM exercise WHERE source = 'Pullups'")[0].id as string;
  const workout = logWorkout(db, '2026-10-08', 'Australia/Brisbane');
  const exercise = addExercise(db, workout, pullups);
  addSet(db, exercise);
  addSet(db, exercise);
  const [plain, weighted] = getWorkout(db, workout).exercises[0].sets;
  correctSet(db, plain.id, { weight: 0, reps: 10, completed: true });
  correctSet(db, weighted.id, { weight: 20, unit: 'kg', reps: 5, completed: true });
  assert.equal(bodyWeight(db, '2026-10-08'), null);
  assert.equal(totalVolume(db, '2026-10-09', 'week'), week + 100);
  addMeasurement(db, { preset: 'body-weight' }, 80, '2026-10-09');
  assert.equal(totalVolume(db, '2026-10-09', 'week'), week + 100 + 80 * 15);
  logBodyWeight(db, 70, '2026-10-01');
  logBodyWeight(db, 75, '2026-10-01');
  assert.equal(db.all('SELECT * FROM measurement').length, 2);
  assert.equal(totalVolume(db, '2026-10-09', 'week'), week + 100 + 75 * 15);
  assert.equal(bodyWeight(db, '2026-10-09'), 80);
});

test('volume sums weight × reps of completed working sets in kg over the chosen range', () => {
  const { db, pushA2 } = setup();
  assert.equal(totalVolume(db, '2026-10-09', 'week'), 3060 + 3697.5);
  assert.equal(totalVolume(db, '2026-10-09', 'month'), 3060 + 3697.5 + 2860 + 1740);
  assert.equal(totalVolume(db, '2026-10-09', 'all'), totalVolume(db, '2026-10-09', 'month'));
  assert.equal(totalVolume(db, '2026-10-05', 'week'), 3697.5 + 1740 + 2860);
  correctSet(db, pushA2.exercises[0].sets[1].id, { weight: 100, unit: 'lb' });
  assert.equal(totalVolume(db, '2026-10-09', 'week'), 3060 + 3697.5 - 660 + 100 * 0.45359237 * 8);
  assert.throws(() => totalVolume(db, '2026-10-09', 'year' as 'all'), /Range must be/);
  assert.throws(() => totalVolume(db, '2026-10-09', 'toString' as 'all'), /Range must be/);
  assert.equal(wholeIn(1234.46 * 0.45359237, 'lb'), 1234);
  db.run("UPDATE exercise SET mode = 'duration'");
  assert.equal(totalVolume(db, '2026-10-09', 'all'), 0);
});

test('lifts list reps and duration exercises with working sets, most recent first, with an e1RM per session', () => {
  const { db, pushA, pushA2 } = setup();
  assert.deepEqual(lifts(db).map((l) => l.name), ['Bench Press', 'Cable Fly', 'Overhead Press', 'Back Squat', 'Romanian Deadlift', 'Barbell Row', 'Pull-up']);
  correctSet(db, pushA.exercises[0].sets[1].id, { weight: 90, reps: 3 });
  correctSet(db, pushA2.exercises[0].sets[2].id, { weight: 200, unit: 'lb', reps: 5 });
  assert.deepEqual(progress(db, 'Bench Press').trend, [
    { date: '2026-09-29', value: e1rm(82.5, 8) },
    { date: '2026-10-06', value: e1rm(200 * 0.45359237, 5) },
  ]);
  assert.deepEqual(progress(db, 'Pull-up').trend, []);
});

test('weekly volume buckets the 7-day windows ending today back to the first workout, the last matching Past week', () => {
  const { db } = setup();
  assert.deepEqual(weeklyVolume(db, '2026-10-09'), [
    { date: '2026-10-02', value: 2860 + 1740 },
    { date: '2026-10-09', value: 3060 + 3697.5 },
  ]);
  assert.equal(weeklyVolume(db, '2026-10-23').at(-1)?.value, totalVolume(db, '2026-10-23', 'week'));
  assert.deepEqual(weeklyVolume(db, '2026-10-23').map((w) => w.value), [2860 + 1740, 3060 + 3697.5, 0, 0]);
  assert.deepEqual(weeklyVolume(db, '2026-09-01'), []);
  assert.throws(() => weeklyVolume(db, '2026-13-01'), /Invalid date/);
});

test('record trends hold each workout\'s heaviest weight, best e1RM and longest hold, oldest first', () => {
  const { db, pushA, pushA2 } = setup();
  correctSet(db, pushA2.exercises[0].sets[2].id, { weight: 200, unit: 'lb', reps: 5 });
  const p = progress(db, 'Bench Press');
  assert.deepEqual(p.trends.e1rm, p.trend);
  assert.deepEqual(p.trends.weight.map((t) => t.date), p.trend.map((t) => t.date));
  assert.equal(p.trends.weight.at(-1)?.value, 200 * 0.45359237);
  assert.deepEqual(p.trends.hold, []);
  correctSet(db, pushA.exercises[0].sets[0].id, { type: 'warm-up', weight: 500 });
  assert.ok(progress(db, 'Bench Press').trends.weight[0].value < 500);
  db.run("UPDATE exercise SET mode = 'duration' WHERE name = 'Cable Fly'");
  correctSet(db, getWorkout(db, pushA2.id).exercises.find((e) => e.name === 'Cable Fly')!.sets[0].id, { duration: 45 });
  assert.deepEqual(progress(db, 'Cable Fly').trends.hold, [{ date: pushA2.date, value: 45 }]);
});

test('PRs list each lift\'s current weight, e1RM and hold record, starred first, then most recent first', () => {
  const { db, pushA2 } = setup();
  const prs = () => personalRecords(db).map((r) => `${r.starred ? '*' : ''}${r.name} ${r.kind} ${r.date}`);
  assert.deepEqual(prs().slice(0, 3), ['Back Squat weight 2026-10-04', 'Back Squat e1rm 2026-10-04', 'Romanian Deadlift weight 2026-10-04']);
  const bench = personalRecords(db).find((r) => r.name === 'Bench Press' && r.kind === 'e1rm')!;
  assert.equal(bench.value, progress(db, 'Bench Press').estimate!.value);
  starRecord(db, bench.exerciseId, 'e1rm', true);
  starRecord(db, bench.exerciseId, 'e1rm', true);
  assert.equal(prs()[0], '*Bench Press e1rm 2026-09-29');
  assert.deepEqual(personalRecords(db, true).map((r) => `${r.name} ${r.kind}`), ['Bench Press e1rm']);
  correctSet(db, pushA2.exercises[0].sets[1].id, { weight: 100, reps: 5 });
  assert.deepEqual(prs().slice(0, 2), ['*Bench Press e1rm 2026-10-06', 'Bench Press weight 2026-10-06']);
  const change = (kind: string) => personalRecords(db).find((r) => r.name === 'Bench Press' && r.kind === kind)!.change;
  assert.deepEqual(change('weight'), { since: '2026-09-29', gain: 100 - 82.5 });
  assert.equal(change('e1rm')!.gain, personalRecords(db).find((r) => r.name === 'Bench Press' && r.kind === 'e1rm')!.trend.at(-1)!.value - progress(db, 'Bench Press').trend[0].value);
  assert.equal(personalRecords(db).find((r) => r.name === 'Back Squat')!.change, null);
  starRecord(db, bench.exerciseId, 'e1rm', false);
  assert.ok(!prs().some((r) => r.startsWith('*')));
  assert.throws(() => starRecord(db, bench.exerciseId, 'reps' as 'hold', true), /Record must be/);
  db.run("UPDATE exercise SET mode = 'duration' WHERE name = 'Cable Fly'");
  correctSet(db, getWorkout(db, pushA2.id).exercises.find((e) => e.name === 'Cable Fly')!.sets[0].id, { duration: 45 });
  assert.deepEqual(prs().filter((r) => r.startsWith('Cable Fly')), ['Cable Fly hold 2026-10-06']);
  assert.throws(() => starRecord(db, personalRecords(db).find((r) => r.name === 'Cable Fly')!.exerciseId, 'weight', true), /duration exercise has no weight record/);
});

const hints = (db: ReturnType<typeof openDb>, before?: { date: string; startedAt: string }) =>
  ['Bench Press', 'Overhead Press', 'Cable Fly'].map((name) => [name, suggest(db, name, before)]);

test('a session where every working set met its target flags its working sets for an increment', () => {
  const { db, pushA2 } = setup();
  const raised = [['Bench Press', [false, true, true, true]], ['Overhead Press', [true, true, true]], ['Cable Fly', [false, false]]];
  assert.deepEqual(hints(db), raised);
  const repeat = getWorkout(db, startWorkout(db, { fromWorkoutId: pushA2.id }));
  assert.deepEqual(repeat.exercises[0].sets.map((s) => s.weight), [40, 82.5, 82.5, 82.5]);
  assert.deepEqual(hints(db, repeat), raised);
  assert.deepEqual(suggest(db, 'Pull-up'), [false, false, false]);
});

test('a missed target, a blank target or an incomplete set flags no increment', () => {
  const { db, pushA2 } = setup();
  const [bench, press, fly] = pushA2.exercises;
  correctSet(db, bench.sets[3].id, { reps: 7 });
  correctSet(db, press.sets[0].id, { targetReps: null });
  for (const s of fly.sets) correctSet(db, s.id, { reps: s.targetReps!, completed: true });
  assert.deepEqual(hints(db), [['Bench Press', [false, false, false, false]], ['Overhead Press', [false, false, false]], ['Cable Fly', [true, true]]]);
  correctSet(db, bench.sets[3].id, { reps: 8, completed: false });
  assert.deepEqual(hints(db)[0], ['Bench Press', [false, false, false, false]]);
});

test('a bodyweight lift adds the body weight on the workout date to its e1RM; weight records stay on the added weight', () => {
  const { db } = setup();
  const pullups = db.all("SELECT id FROM exercise WHERE source = 'Pullups'")[0].id as string;
  const name = db.all('SELECT name FROM exercise WHERE id = ?', [pullups])[0].name as string;
  const workout = logWorkout(db, '2026-10-08', 'Australia/Brisbane');
  const exercise = addExercise(db, workout, pullups);
  addSet(db, exercise);
  addSet(db, exercise);
  const [plain, weighted] = getWorkout(db, workout).exercises[0].sets;
  correctSet(db, plain.id, { weight: 0, reps: 12, completed: true });
  correctSet(db, weighted.id, { weight: 10, unit: 'kg', reps: 5, completed: true });
  assert.equal(progress(db, name).estimate?.value, e1rm(10, 5));
  addMeasurement(db, { preset: 'body-weight' }, 80, '2026-10-01');
  const p = progress(db, name);
  assert.deepEqual([p.weight?.set.id, p.estimate?.set.id, p.estimate?.value], [weighted.id, plain.id, e1rm(80, 12)]);
  assert.deepEqual(p.trend, [{ date: '2026-10-08', value: e1rm(80, 12) }]);
  const summary = workoutSummary(db, workout).exercises[0];
  assert.deepEqual([summary.top?.id, summary.estimate, summary.trend], [plain.id, e1rm(80, 12), [{ date: '2026-10-08', value: e1rm(80, 12) }]]);
  correctSet(db, plain.id, { unit: 'lb' });
  const lb = e1rm(80 / 0.45359237, 12);
  assert.deepEqual([progress(db, name).estimate?.value, workoutSummary(db, workout).exercises[0].estimate], [lb, lb]);
  assert.equal(progress(db, 'Bench Press').estimate?.value, e1rm(82.5, 8));
});

test('rep maxes invert the Epley estimate at 3, 5, 8 and 10 reps', () => {
  assert.deepEqual(repMaxes(e1rm(100, 5)).map((r) => [r.reps, Math.round(r.weight * 10) / 10]), [[3, 106.1], [5, 100], [8, 92.1], [10, 87.5]]);
});

test('home sections keep their stored order and visibility, appending unknown ones', () => {
  const db = openDb(':memory:');
  assert.deepEqual(homeLayout(db).map((s) => s.id), ['heatmap', 'muscles', 'stats', 'recent', 'templates', 'measurements']);
  setSetting(db, 'homeOrder', 'recent,stats');
  setSetting(db, 'homeHidden', 'muscles,stats');
  assert.deepEqual(homeLayout(db).map((s) => `${s.shown ? '' : '-'}${s.id}`), ['recent', '-stats', 'heatmap', '-muscles', 'templates', 'measurements']);
  assert.throws(() => setSetting(db, 'homeOrder', 'recent,start'), /Home order must be/);
  assert.throws(() => setSetting(db, 'homeHidden', 'stats,stats'), /Hidden home sections must be/);
});

test('a set shows its stored fields, else every field when its old options were open or used', () => {
  assert.deepEqual(shownFields({ fields: 'plates,rpe,bogus' }), ['rpe', 'plates']);
  assert.deepEqual(shownFields({ fields: '', options: true }), []);
  assert.deepEqual(shownFields({ options: true }), ['targetRpe', 'rpe', 'rest', 'comment', 'plates']);
  assert.deepEqual(shownFields({ rest: 90 }), ['targetRpe', 'rpe', 'rest', 'comment', 'plates']);
  assert.deepEqual(shownFields({ rest: 90, options: false }), []);
  assert.deepEqual(shownFields({}), []);
});

test('recorded fields skip plates, empty comments and unset values', () => {
  assert.deepEqual(recordedFields({ rpe: 8, rest: 150, comment: '' }), ['rpe', 'rest']);
  assert.deepEqual(recordedFields({ comment: 'slow descent', targetRpe: null }), ['comment']);
  assert.deepEqual(recordedFields({ fields: 'rpe,plates', rpe: 9, rest: 90 }), ['rpe']);
  assert.deepEqual(recordedFields({ rpe: 0 }), ['rpe']);
  assert.deepEqual(recordedFields({}), []);
});

test('completing a set advances to the superset partner, then the next unfinished exercise', () => {
  const ex = (id: string, superset: string | null, ...done: boolean[]) => ({ id, superset, sets: done.map((completed) => ({ completed })) });
  const plan = (...items: ReturnType<typeof ex>[]) => items;
  assert.equal(advance(plan(ex('a', null, true, false), ex('b', null, false)), 'a'), 'a');
  assert.equal(advance(plan(ex('a', null, true, true), ex('b', null, false)), 'a'), 'b');
  assert.equal(advance(plan(ex('a', 's', true, false), ex('b', 's', false, false), ex('c', null, false)), 'a'), 'b');
  assert.equal(advance(plan(ex('a', 's', true, false), ex('b', 's', true, false), ex('c', null, false)), 'b'), 'a');
  assert.equal(advance(plan(ex('a', 's', true, false), ex('b', 's', true, true), ex('c', null, false)), 'b'), 'a');
  assert.equal(advance(plan(ex('a', 's', true, true), ex('b', 's', true, true), ex('c', null, false)), 'b'), 'c');
  assert.equal(advance(plan(ex('a', 's', true), ex('c', null, false), ex('b', 's', true)), 'b'), 'c');
  assert.equal(advance(plan(ex('a', null, false), ex('b', null, true), ex('c', null, true)), 'c'), 'a');
  assert.equal(advance(plan(ex('a', null, true), ex('b', null, true)), 'b'), null);
});

test('unusual flags a weight far from recent bests or reps far from the last set at that weight', () => {
  const set = (weight: number, reps: number, extra: object = {}) => ({ type: 'normal' as const, completed: true, weight, reps, ...extra });
  const recent = [[set(100, 5), set(60, 10, { type: 'warm-up' })], [set(95, 8), set(100, 6, { completed: false })]];
  assert.deepEqual(unusual(set(1000, 5), recent), { field: 'weight', usual: 100 });
  assert.equal(unusual(set(40, 5), recent)?.field, 'weight');
  assert.equal(unusual(set(150, 5), recent), null);
  assert.equal(unusual(set(50, 5), recent), null);
  assert.deepEqual(unusual(set(100, 15), recent), { field: 'reps', last: 5 });
  assert.equal(unusual(set(95, 2), recent)?.field, 'reps');
  assert.equal(unusual(set(100, 14), recent), null);
  assert.equal(unusual(set(97.5, 30), recent), null);
  assert.equal(unusual(set(220, 5, { unit: 'lb' }), recent), null);
  assert.equal(unusual(set(1000, 5, { type: 'warm-up' }), recent), null);
  assert.equal(unusual(set(30, 5, { type: 'drop' }), recent), null);
  assert.equal(unusual(set(1000, 5), []), null);
  assert.equal(unusual(set(100, 2), [[set(100, 10), set(100, 3)]]), null);
});

test('failure set type counts as a working set across heatmap, muscles, volume, records, PRs and progressed()', () => {
  const { db } = setup();
  const benchId = exerciseId(db, 'Bench Press');
  const w = startWorkout(db, { now: new Date('2026-10-08T07:00:00+10:00'), timeZone: 'Australia/Brisbane' });
  const bench = addExercise(db, w, benchId);
  const failDone = addSet(db, bench, { type: 'failure', weight: 95, reps: 6, targetReps: 6, completed: true });
  const failOpen = addSet(db, bench, { type: 'failure', weight: 150, reps: 10, targetReps: 6, completed: false });

  // Live PR detection before finishing counts completed failure set, ignores incomplete failure set
  assert.deepEqual([...prSets(db, getWorkout(db, w))], [failDone]);
  finishWorkout(db, w, new Date('2026-10-08T07:45:00+10:00'));

  // Heatmap / calendar counts only the completed failure set
  const day = calendar(db, '2026-10-08', 1).find((d) => d.date === '2026-10-08');
  assert.equal(day?.sets, 1);

  // Muscle sets count completed failure set (Bench Press: chest 1, shoulders 0.5, triceps 0.5)
  const dayMuscles = Object.fromEntries(muscleTotals(db, '2026-10-14').totals.map((m) => [m.muscle, m.sets]));
  assert.deepEqual(dayMuscles, { chest: 1, shoulders: 0.5, triceps: 0.5 });

  // Volume counts completed failure set (95 * 6 = 570 kg)
  assert.equal(totalVolume(db, '2026-10-14', 'week'), 95 * 6);

  // Records and personalRecords include the completed failure set and ignore the incomplete one
  const p = progress(db, 'Bench Press');
  assert.equal(p.weight?.set.id, failDone);
  assert.equal(p.estimate?.set.id, failDone);
  const prWeight = personalRecords(db).find((r) => r.name === 'Bench Press' && r.kind === 'weight');
  assert.equal(prWeight?.set.id, failDone);
  assert.equal(prWeight?.value, 95);

  // progressed() treats failure sets as working sets
  assert.deepEqual(
    progressed([
      { type: 'warm-up', completed: true, weight: 40, reps: 10, targetReps: 10 },
      { type: 'failure', completed: true, weight: 95, reps: 6, targetReps: 6 },
    ]),
    [false, true],
  );
  assert.deepEqual(
    progressed([
      { type: 'normal', completed: true, weight: 95, reps: 6, targetReps: 6 },
      { type: 'failure', completed: false, weight: 95, reps: 6, targetReps: 6 },
    ]),
    [false, false],
  );
  assert.deepEqual(suggest(db, 'Bench Press'), [false, false]); // failOpen is incomplete
  correctSet(db, failOpen, { completed: true });
  assert.deepEqual(suggest(db, 'Bench Press'), [true, true]);
});

test('targetRepsMax rep-range progression requires hitting max reps and preserves through template, workout and addSet', () => {
  const { db } = setup();
  const benchId = exerciseId(db, 'Bench Press');

  // Direct progressed() checks: 8-12 range
  const rangeSet = (reps: number) => ({ type: 'normal' as const, completed: true, weight: 80, reps, targetReps: 8, targetRepsMax: 12 });
  assert.deepEqual(progressed([rangeSet(8), rangeSet(8)]), [false, false]);
  assert.deepEqual(progressed([rangeSet(11), rangeSet(12)]), [false, false]);
  assert.deepEqual(progressed([rangeSet(12), rangeSet(12)]), [true, true]);
  assert.deepEqual(progressed([rangeSet(13), rangeSet(12)]), [true, true]);

  // Template -> workout -> addSet preservation
  const tplId = createTemplate(db, 'Hypertrophy', [
    {
      exerciseId: benchId,
      sets: [
        { type: 'warm-up', weight: 40, reps: 10 },
        { type: 'normal', weight: 80, reps: 8, targetRepsMax: 12 },
      ],
    },
  ]);
  const w1 = startWorkout(db, { templateId: tplId, now: new Date('2026-10-08T07:00:00Z'), timeZone: 'UTC' });
  const we1 = getWorkout(db, w1).exercises[0];
  assert.deepEqual(
    we1.sets.map((s) => [s.targetReps, s.targetRepsMax]),
    [
      [10, null],
      [8, 12],
    ],
  );

  // addSet preserves 8-12 before logging, after logging within range, and even after exceeding max
  const sAdded1 = addSet(db, we1.id);
  correctSet(db, we1.sets[0].id, { reps: 10, completed: true });
  correctSet(db, we1.sets[1].id, { reps: 10, completed: true });
  correctSet(db, sAdded1, { reps: 14, completed: true });
  const sAdded2 = addSet(db, we1.id);
  assert.deepEqual(
    getWorkout(db, w1).exercises[0].sets.map((s) => [s.targetReps, s.targetRepsMax]),
    [
      [10, null],
      [8, 12],
      [8, 12],
      [8, 12],
    ],
  );

  // Hitting min 8 on all working sets does NOT prompt increment
  correctSet(db, we1.sets[1].id, { reps: 8, completed: true });
  correctSet(db, sAdded1, { reps: 8, completed: true });
  correctSet(db, sAdded2, { reps: 8, completed: true });
  finishWorkout(db, w1);
  assert.deepEqual(suggest(db, 'Bench Press'), [false, false, false, false]);

  // Hitting max 12 on all working sets DOES prompt increment
  correctSet(db, we1.sets[1].id, { reps: 12 });
  correctSet(db, sAdded1, { reps: 12 });
  correctSet(db, sAdded2, { reps: 12 });
  assert.deepEqual(suggest(db, 'Bench Press'), [false, true, true, true]);

  // Overriding targetReps above an inherited targetRepsMax clears the inherited max cleanly
  const sOver = addSet(db, we1.id, { targetReps: 15 });
  assert.deepEqual(
    getWorkout(db, w1).exercises[0].sets.find((s) => s.id === sOver) && [
      getWorkout(db, w1).exercises[0].sets.find((s) => s.id === sOver)!.targetReps,
      getWorkout(db, w1).exercises[0].sets.find((s) => s.id === sOver)!.targetRepsMax,
    ],
    [15, null],
  );

  // Invalid targetRepsMax < targetReps is rejected (including 0 when targetReps > 0)
  assert.throws(() => correctSet(db, sAdded2, { targetReps: 12, targetRepsMax: 8 }), /Max target reps/);
  assert.throws(() => correctSet(db, sAdded2, { targetReps: 8, targetRepsMax: 0 }), /Max target reps/);
  assert.throws(
    () => createTemplate(db, 'Bad Range', [{ exerciseId: benchId, sets: [{ type: 'normal', weight: 80, reps: 12, targetRepsMax: 8 }] }]),
    /Max target reps/,
  );
  assert.throws(
    () => createTemplate(db, 'Bad Zero Max', [{ exerciseId: benchId, sets: [{ type: 'normal', weight: 80, reps: 8, targetRepsMax: 0 }] }]),
    /Max target reps/,
  );
});

test('workoutLiveTotals matches workoutSummary tiles and muscles and runs without N+1 queries', () => {
  const { db, pushA2 } = setup();
  // Finished workout with earlier history and no PRs (pushA2)
  const summary2 = workoutSummary(db, pushA2.id);
  const live2 = workoutLiveTotals(db, pushA2);
  assert.deepEqual(live2, {
    minutes: summary2.minutes,
    sets: summary2.sets,
    volume: summary2.volume,
    records: summary2.records,
    muscles: summary2.muscles,
  });

  // Bodyweight lift + new PR during active logging and after finishing
  addMeasurement(db, { preset: 'body-weight' }, 80, '2026-10-01');
  const pullupsId = db.all("SELECT id FROM exercise WHERE source = 'Pullups'")[0].id as string;
  const benchId = exerciseId(db, 'Bench Press');
  const w = startWorkout(db, { now: new Date('2026-10-08T07:00:00Z'), timeZone: 'UTC' });
  const pullWe = addExercise(db, w, pullupsId);
  const benchWe = addExercise(db, w, benchId);
  addSet(db, pullWe, { weight: 10, reps: 8, completed: true });
  addSet(db, benchWe, { weight: 100, reps: 5, completed: true });
  addSet(db, benchWe, { weight: 40, reps: 10, type: 'warm-up', completed: true });

  const active = getWorkout(db, w);
  const liveActive = workoutLiveTotals(db, active);
  assert.equal(liveActive.sets, 2);
  assert.equal(liveActive.volume, (80 + 10) * 8 + 100 * 5);
  assert.equal(liveActive.records, prSets(db, active).size);
  assert.equal(liveActive.records, 1); // Bench beats earlier 82.5x8; Pullups first session is not a PR

  finishWorkout(db, w, new Date('2026-10-08T07:50:00Z'));
  const finished = getWorkout(db, w);
  const finSummary = workoutSummary(db, w);
  const finLive = workoutLiveTotals(db, finished);
  assert.equal(finLive.minutes, finSummary.minutes);
  assert.equal(finLive.sets, finSummary.sets);
  assert.equal(finLive.volume, finSummary.volume);
  assert.deepEqual(finLive.muscles, finSummary.muscles);

  // Query count check: non-bodyweight workoutLiveTotals runs 1 SQL query regardless of exercise count
  let queries = 0;
  const counted: Db = { all: (sql, params) => ((queries += 1), db.all(sql, params)), run: (sql, params) => db.run(sql, params) };
  workoutLiveTotals(counted, pushA2);
  assert.equal(queries, 1);
});

test('optimized personalRecords and prSets match reference progress/history results identically with O(1) SQL queries', () => {
  const { db } = setup();
  addMeasurement(db, { preset: 'body-weight' }, 78, '2026-09-25');
  addMeasurement(db, { preset: 'body-weight' }, 82, '2026-10-08');

  const benchId = exerciseId(db, 'Bench Press');
  const plankId = exerciseId(db, 'Plank');
  const runId = exerciseId(db, 'Run');
  const pullupsId = db.all("SELECT id FROM exercise WHERE source = 'Pullups'")[0].id as string;

  // Add mixed-unit, bodyweight, duration, distance, failure, warm-up, incomplete, tie and same-day sessions
  const w1 = startWorkout(db, { now: new Date('2026-10-07T07:00:00Z'), timeZone: 'UTC' });
  const p1 = addExercise(db, w1, plankId);
  addSet(db, p1, { duration: 60, completed: true });
  addSet(db, p1, { duration: 120, type: 'warm-up', completed: true });
  const pu1 = addExercise(db, w1, pullupsId);
  addSet(db, pu1, { weight: 0, reps: 10, completed: true });
  addSet(db, pu1, { weight: 15, reps: 5, type: 'failure', completed: true });
  const r1 = addExercise(db, w1, runId);
  addSet(db, r1, { distance: 5, duration: 1500, completed: true });
  finishWorkout(db, w1, new Date('2026-10-07T07:45:00Z'));

  // Same-day second workout + duplicate exercise within one workout + lb set
  const w2 = startWorkout(db, { now: new Date('2026-10-07T18:00:00Z'), timeZone: 'UTC' });
  const b2a = addExercise(db, w2, benchId);
  addSet(db, b2a, { weight: 200, unit: 'lb', reps: 5, completed: true });
  addSet(db, b2a, { weight: 500, reps: 1, type: 'warm-up', completed: true });
  const b2b = addExercise(db, w2, benchId);
  addSet(db, b2b, { weight: 95, unit: 'kg', reps: 4, type: 'failure', completed: true });
  addSet(db, b2b, { weight: 140, reps: 5, completed: false });
  const p2 = addExercise(db, w2, plankId);
  addSet(db, p2, { duration: 60, completed: true }); // tie
  addSet(db, p2, { duration: 75, completed: true }); // new hold PR
  finishWorkout(db, w2, new Date('2026-10-07T18:40:00Z'));

  // Active unfinished workout with PR candidates
  const activeId = startWorkout(db, { now: new Date('2026-10-09T07:00:00Z'), timeZone: 'UTC' });
  const ab1 = addExercise(db, activeId, benchId);
  addSet(db, ab1, { weight: 95, reps: 4, completed: true }); // tie, not PR
  addSet(db, ab1, { weight: 100, reps: 3, type: 'failure', completed: true }); // weight PR
  const ab2 = addExercise(db, activeId, benchId);
  addSet(db, ab2, { weight: 90, reps: 10, completed: true }); // e1RM PR
  const ap = addExercise(db, activeId, plankId);
  addSet(db, ap, { duration: 90, completed: true }); // hold PR
  const apu = addExercise(db, activeId, pullupsId);
  addSet(db, apu, { weight: 0, reps: 15, completed: true }); // e1RM PR with bodyweight
  addSet(db, apu, { weight: 20, reps: 3, completed: true }); // weight PR
  const ar = addExercise(db, activeId, runId);
  addSet(db, ar, { distance: 10, duration: 3000, completed: true });

  starRecord(db, benchId, 'e1rm', true);
  starRecord(db, plankId, 'hold', true);

  // Reference personalRecords via lifts() + progress()
  const refPersonalRecords = (starredOnly: boolean) => {
    const starred = new Set(db.all('SELECT exercise_id, kind FROM starred_record').map((r) => `${r.exercise_id} ${r.kind}`));
    const modeKinds = { reps: ['weight', 'e1rm'] as const, duration: ['hold'] as const };
    return lifts(db)
      .flatMap((lift) => {
        const kinds = (modeKinds[lift.mode as keyof typeof modeKinds] ?? []).filter((kind) => !starredOnly || starred.has(`${lift.id} ${kind}`));
        if (!kinds.length) return [];
        const p = progress(db, lift.name);
        const hits = { weight: p.weight && { ...p.weight, value: p.weight.set.weight }, e1rm: p.estimate, hold: p.longest && { ...p.longest, value: p.longest.set.duration ?? 0 } };
        return kinds.flatMap((kind) => {
          const hit = hits[kind];
          const trend = p.trends[kind];
          const change = trend.length > 1 ? { since: trend[0].date, gain: Math.max(...trend.map((t) => t.value)) - trend[0].value } : null;
          return hit ? [{ ...hit, exerciseId: lift.id, name: lift.name, kind, starred: starred.has(`${lift.id} ${kind}`), trend, change }] : [];
        });
      })
      .sort((a, b) => Number(b.starred) - Number(a.starred) || b.date.localeCompare(a.date));
  };

  assert.deepEqual(personalRecords(db, false), refPersonalRecords(false));
  assert.deepEqual(personalRecords(db, true), refPersonalRecords(true));

  // Reference prSets via history() per exercise
  const refPrSets = (workout: ReturnType<typeof getWorkout>) => {
    const weighOn = bodyWeightLookup(db);
    const weigh = (source: string | null, date: string) => (source && bodyweight.has(source) ? (weighOn(date) ?? 0) : 0);
    const names = [...new Set(workout.exercises.map((e) => e.name))];
    return new Set(
      names.flatMap((name) => {
        const own = workout.exercises.filter((e) => e.name === name);
        const earlier = history(db, name, undefined, workout).flatMap((w) => w.exercises.flatMap((e) => e.sets.map((s) => ({ ...s, bodyWeight: weigh(e.source, w.date) }))));
        return personalBests(own[0].mode, earlier, own.flatMap((e) => e.sets.map((s) => ({ ...s, bodyWeight: weigh(e.source, workout.date) }))));
      }),
    );
  };

  const active = getWorkout(db, activeId);
  assert.deepEqual(prSets(db, active), refPrSets(active));
  assert.deepEqual(prSets(db, getWorkout(db, w2)), refPrSets(getWorkout(db, w2)));
  assert.deepEqual(prSets(db, getWorkout(db, w1)), refPrSets(getWorkout(db, w1)));

  // Query count proof: constant O(1) SQL queries regardless of number of lifts/exercises
  let count = 0;
  const counted: Db = { all: (sql, params) => ((count += 1), db.all(sql, params)), run: (sql, params) => db.run(sql, params) };
  personalRecords(counted, false);
  assert.ok(count <= 4, `expected <= 4 SQL queries for personalRecords with ${lifts(db).length} lifts, got ${count}`);

  count = 0;
  personalRecords(counted, true);
  assert.ok(count <= 2, `expected <= 2 SQL queries for non-bodyweight starred personalRecords, got ${count}`);

  count = 0;
  prSets(counted, active);
  assert.ok(count <= 3, `expected <= 3 SQL queries for bodyweight prSets with ${active.exercises.length} exercises, got ${count}`);

  count = 0;
  prSets(counted, getWorkout(db, w2));
  assert.equal(count, 1, 'non-bodyweight prSets runs 1 SQL query');
});

test('intensityScale, weeklyGoal, autoSkipDropRest and warmupScheme settings validate and return defaults', () => {
  const db = openDb(':memory:');
  assert.equal(intensityScale(db), 'rpe');
  assert.equal(weeklyGoal(db), 3);
  setSetting(db, 'intensityScale', 'rir');
  setSetting(db, 'weeklyGoal', '5');
  setSetting(db, 'autoSkipDropRest', '1');
  setSetting(db, 'warmupScheme', 'heavy');
  assert.equal(intensityScale(db), 'rir');
  assert.equal(weeklyGoal(db), 5);
  assert.equal(getSetting(db, 'autoSkipDropRest'), '1');
  assert.equal(getSetting(db, 'warmupScheme'), 'heavy');
  assert.throws(() => setSetting(db, 'intensityScale', 'borg'), /Intensity scale must be/);
  assert.throws(() => setSetting(db, 'weeklyGoal', '0'), /Weekly workout goal must be/);
  assert.throws(() => setSetting(db, 'weeklyGoal', '8'), /Weekly workout goal must be/);
  assert.throws(() => setSetting(db, 'autoSkipDropRest', 'true'), /Skip rest before drop sets must be/);
  assert.throws(() => setSetting(db, 'warmupScheme', 'extreme'), /Warm-up style must be/);
});
