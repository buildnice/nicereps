import assert from 'node:assert/strict';
import test from 'node:test';

import { openDb } from '../cli/db.ts';
import { seed } from '../cli/fixtures.ts';
import { exerciseId } from '../src/data/queries.ts';
import {
  backoffWeights,
  estimate1rm,
  formatIntensity,
  parseIntensity,
  percentTable,
  quickStep,
  rirToRpe,
  rpeGrid,
  rpeLoad,
  rpeToRir,
  type Formula,
} from '../src/domain/calculators.ts';
import { kitDefaults, loadPlates } from '../src/domain/plates.ts';
import { e1rm } from '../src/domain/rules.ts';
import { applyWarmups, generateWarmups, warmupSchemes } from '../src/domain/warmups.ts';
import * as ops from '../src/domain/workouts.ts';

const { kg, lb } = kitDefaults;

const positions = (db: ReturnType<typeof openDb>, workoutExerciseId: string) =>
  db.all('SELECT position FROM workout_set WHERE workout_exercise_id = ? ORDER BY position', [workoutExerciseId]).map((r) => r.position);

test('warmupSchemes defines quick, standard and heavy progressions', () => {
  assert.deepEqual(Object.keys(warmupSchemes), ['quick', 'standard', 'heavy']);
  assert.equal(warmupSchemes.quick.steps.length, 2);
  assert.equal(warmupSchemes.standard.steps.length, 4);
  assert.equal(warmupSchemes.heavy.steps.length, 5);
  assert.equal(warmupSchemes.standard.steps[0].pct, 0);
  assert.equal(warmupSchemes.heavy.steps[4].pct, 0.92);
});

test('generateWarmups snaps barbell ramps to loadable plates for kg and lb kits', () => {
  assert.deepEqual(generateWarmups(100, 'kg', { kit: kg, scheme: 'standard' }), [
    { weight: 20, unit: 'kg', reps: 10, pct: 20, plates: [] },
    { weight: 50, unit: 'kg', reps: 6, pct: 50, plates: [15] },
    { weight: 70, unit: 'kg', reps: 4, pct: 70, plates: [25] },
    { weight: 85, unit: 'kg', reps: 2, pct: 85, plates: [25, 5, 2.5] },
  ]);

  assert.deepEqual(generateWarmups(100, 'kg', { kit: kg, scheme: 'quick' }), [
    { weight: 50, unit: 'kg', reps: 8, pct: 50, plates: [15] },
    { weight: 75, unit: 'kg', reps: 4, pct: 75, plates: [25, 2.5] },
  ]);

  assert.deepEqual(generateWarmups(100, 'kg', { kit: kg, scheme: 'heavy' }), [
    { weight: 20, unit: 'kg', reps: 8, pct: 20, plates: [] },
    { weight: 50, unit: 'kg', reps: 5, pct: 50, plates: [15] },
    { weight: 70, unit: 'kg', reps: 3, pct: 70, plates: [25] },
    { weight: 85, unit: 'kg', reps: 2, pct: 85, plates: [25, 5, 2.5] },
    { weight: 92.5, unit: 'kg', reps: 1, pct: 93, plates: [25, 10, 1.25] },
  ]);

  assert.deepEqual(generateWarmups(225, 'lb', { kit: lb }), [
    { weight: 45, unit: 'lb', reps: 10, pct: 20, plates: [] },
    { weight: 110, unit: 'lb', reps: 6, pct: 49, plates: [25, 5, 2.5] },
    { weight: 155, unit: 'lb', reps: 4, pct: 69, plates: [45, 10] },
    { weight: 190, unit: 'lb', reps: 2, pct: 84, plates: [45, 25, 2.5] },
  ]);

  const heavyLb = generateWarmups(315, 'lb', { kit: lb, scheme: 'heavy' });
  assert.equal(heavyLb.length, 5);
  for (let i = 0; i < heavyLb.length; i++) {
    assert.ok(heavyLb[i].weight < 315);
    if (i > 0) assert.ok(heavyLb[i].weight > heavyLb[i - 1].weight);
    assert.deepEqual(heavyLb[i].plates, loadPlates(heavyLb[i].weight, lb)?.side);
  }
});

test('generateWarmups handles empty bar, light working weights, empty plates, and invalid inputs', () => {
  for (const bad of [0, -50, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.deepEqual(generateWarmups(bad, 'kg', { kit: kg }), []);
    assert.deepEqual(generateWarmups(bad, 'lb'), []);
  }
  assert.deepEqual(generateWarmups(20, 'kg', { kit: kg }), []);
  assert.deepEqual(generateWarmups(15, 'kg', { kit: kg }), []);
  assert.deepEqual(generateWarmups(45, 'lb', { kit: lb }), []);
  assert.deepEqual(generateWarmups(35, 'lb', { kit: lb }), []);

  // Light barbell working weights deduplicate collapsed bar steps cleanly.
  assert.deepEqual(generateWarmups(22.5, 'kg', { kit: kg }), [{ weight: 20, unit: 'kg', reps: 10, pct: 89, plates: [] }]);
  assert.deepEqual(generateWarmups(30, 'kg', { kit: kg }), [
    { weight: 20, unit: 'kg', reps: 10, pct: 67, plates: [] },
    { weight: 25, unit: 'kg', reps: 2, pct: 83, plates: [2.5] },
  ]);

  // Empty plate list still yields a single empty-bar warm-up without duplicates.
  assert.deepEqual(generateWarmups(80, 'kg', { kit: { bar: 20, plates: [] } }), [
    { weight: 20, unit: 'kg', reps: 10, pct: 25, plates: [] },
  ]);

  // Unloadable astronomical target skips null loadPlates steps rather than throwing.
  assert.deepEqual(generateWarmups(1e9, 'kg', { kit: kg }), [{ weight: 20, unit: 'kg', reps: 10, pct: 0, plates: [] }]);
});

test('generateWarmups rounds non-bar exercises without plates and stays strictly ascending', () => {
  assert.deepEqual(generateWarmups(100, 'kg'), [
    { weight: 35, unit: 'kg', reps: 10, pct: 35, plates: null },
    { weight: 50, unit: 'kg', reps: 6, pct: 50, plates: null },
    { weight: 70, unit: 'kg', reps: 4, pct: 70, plates: null },
    { weight: 85, unit: 'kg', reps: 2, pct: 85, plates: null },
  ]);

  assert.deepEqual(generateWarmups(200, 'lb'), [
    { weight: 70, unit: 'lb', reps: 10, pct: 35, plates: null },
    { weight: 100, unit: 'lb', reps: 6, pct: 50, plates: null },
    { weight: 140, unit: 'lb', reps: 4, pct: 70, plates: null },
    { weight: 170, unit: 'lb', reps: 2, pct: 85, plates: null },
  ]);

  // Weights <= 15 use 1-unit increments.
  assert.deepEqual(generateWarmups(10, 'kg'), [
    { weight: 4, unit: 'kg', reps: 10, pct: 40, plates: null },
    { weight: 5, unit: 'kg', reps: 6, pct: 50, plates: null },
    { weight: 7, unit: 'kg', reps: 4, pct: 70, plates: null },
    { weight: 9, unit: 'kg', reps: 2, pct: 90, plates: null },
  ]);

  assert.deepEqual(generateWarmups(16, 'lb'), [
    { weight: 5, unit: 'lb', reps: 10, pct: 31, plates: null },
    { weight: 10, unit: 'lb', reps: 6, pct: 63, plates: null },
    { weight: 15, unit: 'lb', reps: 2, pct: 94, plates: null },
  ]);

  assert.deepEqual(generateWarmups(2, 'kg'), [{ weight: 1, unit: 'kg', reps: 10, pct: 50, plates: null }]);
  assert.deepEqual(generateWarmups(1, 'kg'), []);
});

test('applyWarmups inserts leading warm-ups, keeps positions contiguous, and respects replaceUncompleted', () => {
  const db = openDb(':memory:');
  seed(db);
  const w = ops.startWorkout(db, { now: new Date('2026-10-08T07:00:00Z'), timeZone: 'UTC' });
  const bench = ops.addExercise(db, w, exerciseId(db, 'Bench Press'));
  const work1 = ops.addSet(db, bench, { weight: 100, reps: 5, type: 'normal' });
  const work2 = ops.addSet(db, bench, { weight: 100, reps: 5, type: 'normal' });

  const quick = generateWarmups(100, 'kg', { kit: kg, scheme: 'quick' });
  const firstIds = applyWarmups(db, bench, quick);
  assert.equal(firstIds.length, 2);

  let sets = ops.getWorkout(db, w).exercises[0].sets;
  assert.deepEqual(sets.map((s) => s.id), [...firstIds, work1, work2]);
  assert.deepEqual(positions(db, bench), [0, 1, 2, 3]);
  assert.deepEqual(
    sets.slice(0, 2).map(({ type, weight, unit, reps, repsEntered, targetReps, completed }) => ({
      type,
      weight,
      unit,
      reps,
      repsEntered,
      targetReps,
      completed,
    })),
    [
      { type: 'warm-up', weight: 50, unit: 'kg', reps: 0, repsEntered: false, targetReps: 8, completed: false },
      { type: 'warm-up', weight: 75, unit: 'kg', reps: 0, repsEntered: false, targetReps: 4, completed: false },
    ],
  );

  // Replacing uncompleted warm-ups removes the leading uncompleted warm-ups and inserts the new ramp.
  const standard = generateWarmups(100, 'kg', { kit: kg, scheme: 'standard' });
  const replacedIds = applyWarmups(db, bench, standard, true);
  sets = ops.getWorkout(db, w).exercises[0].sets;
  assert.deepEqual(sets.map((s) => s.id), [...replacedIds, work1, work2]);
  assert.deepEqual(positions(db, bench), [0, 1, 2, 3, 4, 5]);

  // Completing the second warm-up splits the leading prefix: only the leading uncompleted warm-up before it is replaced.
  ops.correctSet(db, replacedIds[1], { reps: 6, completed: true });
  const single = generateWarmups(100, 'kg', { kit: kg, scheme: 'quick' }).slice(0, 1);
  const partialIds = applyWarmups(db, bench, single, true);
  sets = ops.getWorkout(db, w).exercises[0].sets;
  assert.deepEqual(sets.map((s) => s.id), [...partialIds, replacedIds[1], replacedIds[2], replacedIds[3], work1, work2]);
  assert.deepEqual(positions(db, bench), [0, 1, 2, 3, 4, 5]);
  assert.equal(sets[1].completed, true);

  // With replaceUncompleted = false, leading uncompleted warm-ups are kept after the newly prepended warm-ups.
  const prependedIds = applyWarmups(db, bench, [{ weight: 20, unit: 'kg', reps: 10, pct: 20, plates: [] }], false);
  sets = ops.getWorkout(db, w).exercises[0].sets;
  assert.deepEqual(sets.map((s) => s.id), [...prependedIds, ...partialIds, replacedIds[1], replacedIds[2], replacedIds[3], work1, work2]);
  assert.deepEqual(positions(db, bench), [0, 1, 2, 3, 4, 5, 6]);

  // Empty warmups with replaceUncompleted = true strips leading uncompleted warm-ups and preserves completed warm-ups.
  assert.deepEqual(applyWarmups(db, bench, [], true), []);
  sets = ops.getWorkout(db, w).exercises[0].sets;
  assert.deepEqual(sets.map((s) => s.id), [replacedIds[1], replacedIds[2], replacedIds[3], work1, work2]);
  assert.deepEqual(positions(db, bench), [0, 1, 2, 3, 4]);

  // A completed warm-up at position 0 stops deletion immediately; working-set-first stops deletion too.
  const keptBefore = sets.map((s) => s.id);
  const moreIds = applyWarmups(db, bench, single, true);
  sets = ops.getWorkout(db, w).exercises[0].sets;
  assert.deepEqual(sets.map((s) => s.id), [...moreIds, ...keptBefore]);
  assert.deepEqual(positions(db, bench), [0, 1, 2, 3, 4, 5]);
});

test('applyWarmups handles empty exercises, trailing warm-ups, missing exercises, and rolls back on error', () => {
  const db = openDb(':memory:');
  seed(db);
  const w = ops.startWorkout(db, { now: new Date('2026-10-08T07:00:00Z'), timeZone: 'UTC' });
  const squat = ops.addExercise(db, w, exerciseId(db, 'Back Squat'));

  const ids = applyWarmups(db, squat, generateWarmups(100, 'kg', { kit: kg, scheme: 'quick' }));
  assert.equal(ids.length, 2);
  assert.deepEqual(positions(db, squat), [0, 1]);

  // Working set followed by an uncompleted warm-up: the non-leading warm-up is preserved.
  const press = ops.addExercise(db, w, exerciseId(db, 'Overhead Press'));
  const n1 = ops.addSet(db, press, { weight: 60, reps: 5, type: 'normal' });
  const lateWarm = ops.addSet(db, press, { weight: 40, reps: 5, type: 'warm-up' });
  const added = applyWarmups(db, press, [{ weight: 20, unit: 'kg', reps: 10, pct: 33, plates: [] }], true);
  assert.deepEqual(ops.getWorkout(db, w).exercises[1].sets.map((s) => s.id), [...added, n1, lateWarm]);
  assert.deepEqual(positions(db, press), [0, 1, 2]);

  assert.throws(() => applyWarmups(db, 'missing', []), /Not found/);
  const before = ops.getWorkout(db, w).exercises[0].sets.map((s) => s.id);
  assert.throws(
    () => applyWarmups(db, squat, [{ weight: -10, unit: 'kg', reps: 5, pct: 0, plates: null }]),
    /non-negative/,
  );
  assert.deepEqual(ops.getWorkout(db, w).exercises[0].sets.map((s) => s.id), before);
});

test('RPE and RIR conversions, formatting, and validation round-trip cleanly', () => {
  for (let rpe = 1; rpe <= 10; rpe = Math.round((rpe + 0.5) * 10) / 10) {
    const rir = rpeToRir(rpe);
    assert.equal(rirToRpe(rir), rpe);
    assert.equal(formatIntensity(rpe, 'rpe'), String(rpe));
    assert.equal(formatIntensity(rpe, 'rir'), String(rir));
    assert.equal(parseIntensity(Number(formatIntensity(rpe, 'rpe')), 'rpe'), rpe);
    assert.equal(parseIntensity(Number(formatIntensity(rpe, 'rir')), 'rir'), rpe);
  }

  assert.equal(rpeToRir(8.5), 1.5);
  assert.equal(rirToRpe(1.5), 8.5);
  assert.equal(rpeToRir(10), 0);
  assert.equal(rirToRpe(0), 10);
  assert.equal(formatIntensity(10, 'rir'), '0');
  assert.equal(parseIntensity(0, 'rir'), 10);
  assert.equal(parseIntensity(9, 'rir'), 1);

  for (const bad of [-0.5, -1, 9.5, 10, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => parseIntensity(bad, 'rir'), /RIR must be between 0 and 9/);
  }
  for (const bad of [0, 0.5, 10.5, 11, Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => parseIntensity(bad, 'rpe'), /RPE must be between 1 and 10/);
  }
});

test('estimate1rm supports Epley, Brzycki, Lombardi, RPE adjustment, and guards', () => {
  const formulas: Formula[] = ['epley', 'brzycki', 'lombardi'];
  for (const formula of formulas) {
    assert.equal(estimate1rm(0, 5, { formula }), 0);
    assert.equal(estimate1rm(-100, 5, { formula }), 0);
    assert.equal(estimate1rm(100, 0, { formula }), 0);
    assert.equal(estimate1rm(Number.NaN, 5, { formula }), 0);
    assert.equal(estimate1rm(100, 1, { formula }), 100);
    assert.equal(estimate1rm(100, 1, { formula, rpe: 10 }), 100);
  }

  // Matches existing e1rm for Epley when reps > 1 without RPE.
  assert.equal(estimate1rm(100, 5), e1rm(100, 5));
  assert.equal(estimate1rm(120, 8, { formula: 'epley' }), e1rm(120, 8));

  // Brzycki and Lombardi exact formulas.
  assert.ok(Math.abs(estimate1rm(100, 5, { formula: 'brzycki' }) - 100 * (36 / 32)) < 1e-9);
  assert.ok(Math.abs(estimate1rm(100, 5, { formula: 'lombardi' }) - 100 * Math.pow(5, 0.1)) < 1e-9);

  // Brzycki high-rep cap stays finite and monotonic.
  assert.equal(estimate1rm(100, 36, { formula: 'brzycki' }), 3600);
  assert.equal(estimate1rm(100, 37, { formula: 'brzycki' }), 3600);
  assert.equal(estimate1rm(100, 50, { formula: 'brzycki' }), 3600);
  assert.equal(estimate1rm(100, 35, { formula: 'brzycki', rpe: 8.5 }), 3600);

  // RPE adds reps in reserve and clamps to [5, 10].
  assert.equal(estimate1rm(100, 5, { rpe: 8 }), estimate1rm(100, 7));
  assert.equal(estimate1rm(100, 1, { rpe: 8 }), estimate1rm(100, 3));
  assert.equal(estimate1rm(100, 5, { rpe: 3 }), estimate1rm(100, 10));
  assert.equal(estimate1rm(100, 5, { rpe: 11 }), estimate1rm(100, 5));
});

test('percentTable produces standard percentages with 0.5 rounding or plate snapping', () => {
  assert.deepEqual(percentTable(0), []);
  assert.deepEqual(percentTable(-100), []);
  assert.deepEqual(percentTable(Number.NaN), []);

  const raw = percentTable(100);
  assert.deepEqual(
    raw.map((r) => [r.pct, r.reps, r.weight, r.plates]),
    [
      [100, 1, 100, null],
      [95, 2, 95, null],
      [90, 4, 90, null],
      [85, 6, 85, null],
      [80, 8, 80, null],
      [75, 10, 75, null],
      [70, 12, 70, null],
      [65, 15, 65, null],
      [60, 18, 60, null],
      [50, 25, 50, null],
    ],
  );

  // Rounds to nearest 0.5 without kit.
  assert.equal(percentTable(101)[1].weight, 96); // 95.95 -> 96
  assert.equal(percentTable(103)[1].weight, 98); // 97.85 -> 98
  assert.equal(percentTable(105)[7].weight, 68.5); // 68.25 -> 68.5

  // Snaps via loadPlates with kit.
  const withKg = percentTable(140, kg);
  assert.deepEqual(withKg[0], { pct: 100, reps: 1, weight: 140, plates: [25, 25, 10] });
  assert.deepEqual(withKg[1], { pct: 95, reps: 2, weight: 132.5, plates: [25, 25, 5, 1.25] });
  assert.deepEqual(withKg[9], { pct: 50, reps: 25, weight: 70, plates: [25] });

  const withLb = percentTable(315, lb);
  assert.deepEqual(withLb[0], { pct: 100, reps: 1, weight: 315, plates: [45, 45, 45] });
  assert.deepEqual(withLb[9], { pct: 50, reps: 25, weight: 155, plates: [45, 10] });
});

test('rpeLoad and rpeGrid invert 1RM formulas and snap plates when kit is given', () => {
  assert.deepEqual(rpeLoad(0, 5, 8), { weight: 0, pct: 0, plates: null });
  assert.deepEqual(rpeLoad(100, 0, 8), { weight: 0, pct: 0, plates: null });
  assert.deepEqual(rpeLoad(100, 1, 10), { weight: 100, pct: 100, plates: null });
  assert.deepEqual(rpeLoad(100, 8, 8), { weight: 75, pct: 75, plates: null });

  // Inverse check across all three formulas.
  for (const formula of ['epley', 'brzycki', 'lombardi'] as Formula[]) {
    const load = rpeLoad(200, 5, 8, { formula });
    const roundTrip = estimate1rm(load.weight, 5, { formula, rpe: 8 });
    assert.ok(Math.abs(roundTrip - 200) < 1, `${formula}: ${roundTrip} vs 200`);
  }

  // Plate snapping with kit.
  const snapped = rpeLoad(140, 5, 8, { kit: kg });
  assert.equal(snapped.pct, 81.1);
  assert.deepEqual(snapped.plates, loadPlates(140 / (1 + 7 / 30), kg)?.side);
  assert.equal(snapped.weight, loadPlates(140 / (1 + 7 / 30), kg)?.weight);

  // rpeGrid shape and monotonicity.
  assert.deepEqual(rpeGrid(0), []);
  const grid = rpeGrid(150);
  assert.deepEqual(grid.map((r) => r.reps), [1, 3, 5, 8, 10, 12]);
  assert.deepEqual(grid[0].loads.map((c) => c.rpe), [10, 9, 8, 7]);
  assert.equal(grid[0].loads[0].weight, 150);
  assert.equal(grid[0].loads[0].pct, 100);
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < grid[r].loads.length; c++) {
      if (c > 0) assert.ok(grid[r].loads[c].weight <= grid[r].loads[c - 1].weight);
      if (r > 0) assert.ok(grid[r].loads[c].weight <= grid[r - 1].loads[c].weight);
    }
  }

  const lbGrid = rpeGrid(315, [1, 5], [10, 8], lb);
  assert.equal(lbGrid.length, 2);
  assert.deepEqual(lbGrid[0].loads[0], { rpe: 10, weight: 315, pct: 100, plates: [45, 45, 45] });
});

test('backoffWeights computes drop percentages with and without plate kits', () => {
  assert.deepEqual(backoffWeights(0), []);
  assert.deepEqual(backoffWeights(-100), []);
  assert.deepEqual(backoffWeights(100), [
    { dropPct: 5, weight: 95, plates: null },
    { dropPct: 10, weight: 90, plates: null },
    { dropPct: 15, weight: 85, plates: null },
    { dropPct: 20, weight: 80, plates: null },
  ]);

  assert.deepEqual(backoffWeights(100, [5, 10, 15, 20], kg), [
    { dropPct: 5, weight: 95, plates: [25, 10, 2.5] },
    { dropPct: 10, weight: 90, plates: [25, 10] },
    { dropPct: 15, weight: 85, plates: [25, 5, 2.5] },
    { dropPct: 20, weight: 80, plates: [25, 5] },
  ]);

  assert.deepEqual(backoffWeights(225, [10, 20], lb), [
    { dropPct: 10, weight: 200, plates: [45, 25, 5, 2.5] },
    { dropPct: 20, weight: 180, plates: [45, 10, 10, 2.5] },
  ]);

  assert.deepEqual(backoffWeights(100, [100], kg), [{ dropPct: 100, weight: 0, plates: null }]);
});

test('quickStep returns smart increments per field, unit, and kit', () => {
  assert.equal(quickStep('weight', 'kg'), 2.5);
  assert.equal(quickStep('weight', 'lb'), 5);
  assert.equal(quickStep('bar', 'kg'), 2.5);
  assert.equal(quickStep('bar', 'lb'), 5);
  assert.equal(quickStep('weight', 'kg', kg), 2.5);
  assert.equal(quickStep('weight', 'lb', lb), 5);
  assert.equal(quickStep('weight', 'kg', { bar: 20, plates: [20, 10, 5, 0.5] }), 1);
  assert.equal(quickStep('bar', 'lb', { bar: 45, plates: [45, 25, 1.25] }), 2.5);
  assert.equal(quickStep('weight', 'kg', { bar: 20, plates: [] }), 2.5);
  assert.equal(quickStep('weight', 'lb', { bar: 45, plates: [] }), 5);

  assert.equal(quickStep('reps', 'kg'), 1);
  assert.equal(quickStep('rounds', 'kg'), 1);
  assert.equal(quickStep('rpe', 'kg'), 0.5);
  assert.equal(quickStep('targetRpe', 'lb'), 0.5);
  assert.equal(quickStep('rest', 'kg'), 15);
  assert.equal(quickStep('duration', 'kg'), 15);
  assert.equal(quickStep('recovery', 'lb'), 15);
  assert.equal(quickStep('distance', 'kg'), 0.5);
  assert.equal(quickStep('other', 'kg'), 1);
});
