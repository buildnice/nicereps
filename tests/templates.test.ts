import assert from 'node:assert/strict';
import test from 'node:test';

import { openDb } from '../cli/db.ts';
import { seed } from '../cli/fixtures.ts';
import { exerciseId, templateId, workouts } from '../src/data/queries.ts';
import * as ops from '../src/domain/workouts.ts';

const setup = () => {
  const db = openDb(':memory:');
  const ids = seed(db);
  return { db, ids, pushA: templateId(db, 'Push A') };
};

test('editing a template changes future uses only', () => {
  const { db, ids, pushA } = setup();
  const started = ops.startWorkout(db, { templateId: pushA });
  ops.correctSet(db, ops.getWorkout(db, started).exercises[0].sets[1].id, { reps: 8, completed: true });
  const before = [...ids, started].map((id) => ops.getWorkout(db, id));

  const plan = ops.getTemplate(db, pushA);
  const [bench, , fly] = plan.exercises;
  ops.updateTemplate(db, pushA, 'Push A heavy', [{ ...bench, sets: bench.sets.map((s) => ({ ...s, weight: 100, reps: 3 })) }, fly]);

  assert.deepEqual([...ids, started].map((id) => ops.getWorkout(db, id)), before);
  ops.finishWorkout(db, started);
  const next = ops.getWorkout(db, ops.startWorkout(db, { templateId: pushA }));
  assert.equal(next.name, 'Push A heavy');
  assert.deepEqual(next.exercises.map((e) => e.name), ['Bench Press', 'Cable Fly']);
  assert.deepEqual(next.exercises[0].sets.map((s) => [s.type, s.weight, s.targetReps]), [['warm-up', 100, 3], ['normal', 100, 3], ['normal', 100, 3], ['normal', 100, 3]]);

  ops.discardWorkout(db, next.id);
  ops.deleteTemplate(db, pushA);
  assert.deepEqual([...ids, started].map((id) => ops.getWorkout(db, id).exercises), before.map((w) => w.exercises));
  assert.equal(db.all('SELECT COUNT(*) AS n FROM template_set')[0].n, 13);
  assert.equal(db.all('SELECT COUNT(*) AS n FROM workout WHERE template_id IS NOT NULL')[0].n, 2);
  assert.throws(() => ops.startWorkout(db, { templateId: pushA }), /Not found/);
});

test('a finished workout becomes an independent template with its targets', () => {
  const { db, ids } = setup();
  const w = ops.startWorkout(db, { fromWorkoutId: ids[3] });
  const [bench, press, fly] = ops.getWorkout(db, w).exercises;
  ops.linkSuperset(db, press.id, fly.id);
  ops.correctSet(db, bench.sets[1].id, { reps: 8, targetRpe: 8, rpe: 9, rest: 200, comment: 'grind', options: true, completed: true });
  const run = ops.addExercise(db, w, exerciseId(db, 'Run'));
  ops.addSet(db, run, { distance: 5, duration: 1500 });
  assert.throws(() => ops.templateFromWorkout(db, w), /Finish/);
  ops.finishWorkout(db, w);
  assert.throws(() => ops.templateFromWorkout(db, w), /already exists/);

  const id = ops.templateFromWorkout(db, w, ' Push A + run ');
  ops.correctSet(db, bench.sets[1].id, { weight: 1 });
  const plan = ops.getTemplate(db, id);
  assert.equal(plan.name, 'Push A + run');
  assert.deepEqual(plan.exercises[0].sets[1], { type: 'normal', weight: 82.5, unit: 'kg', reps: 8, duration: null, distance: null, distanceUnit: 'km', rounds: null, recovery: null, rest: 200, targetRpe: 8, options: true });
  assert.deepEqual([plan.exercises[3].mode, plan.exercises[3].sets[0].distance, plan.exercises[3].sets[0].duration], ['distance', 5, 1500]);

  const copy = ops.getWorkout(db, ops.startWorkout(db, { templateId: id }));
  assert.ok(copy.exercises[1].superset && copy.exercises[1].superset === copy.exercises[2].superset);
  assert.deepEqual([copy.exercises[0].sets[1].rpe, copy.exercises[0].sets[1].comment, copy.exercises[0].sets[1].completed], [null, null, false]);

  ops.updateTemplate(db, id, plan.name, plan.exercises.filter((_, i) => i !== 2));
  assert.equal(ops.getTemplate(db, id).exercises[1].superset, null);
});

test('template names are required and unique', () => {
  const { db, pushA } = setup();
  assert.throws(() => ops.createTemplate(db, '  ', []), /name is required/);
  assert.throws(() => ops.updateTemplate(db, pushA, 'Legs', []), /already exists/);
  assert.throws(() => ops.updateTemplate(db, pushA, 'x', [{ exerciseId: exerciseId(db, 'Run'), sets: [{ type: 'normal', weight: -1, reps: 0 }] }]), /non-negative/);
  assert.equal(ops.getTemplate(db, pushA).exercises.length, 3);
  ops.updateTemplate(db, pushA, ' Push A ', []);
  assert.deepEqual(ops.listTemplates(db).map((t) => [t.name, t.count]), [['Legs', 2], ['Pull B', 2], ['Push A', 0]]);
});

test('template reps become targets: a blank set needs reps to be ticked, a typed 0 is kept, and saving can drop weight or reps', () => {
  const { db, pushA } = setup();
  const w = ops.startWorkout(db, { templateId: pushA });
  const [a, b, c] = ops.getWorkout(db, w).exercises[0].sets;
  assert.deepEqual([a.reps, a.targetReps, b.targetReps], [0, 10, 8]);
  const pick = (s: { reps: number; repsEntered?: boolean; completed: boolean }) => [s.reps, s.repsEntered, s.completed];
  assert.equal(a.repsEntered, false);
  assert.throws(() => ops.correctSet(db, b.id, { completed: true }), /Enter reps/);
  ops.correctSet(db, b.id, { reps: 8, completed: true });
  ops.correctSet(db, c.id, { reps: 6 });
  ops.correctSet(db, c.id, { completed: true });
  const added = ops.addSet(db, ops.getWorkout(db, w).exercises[0].id);
  const sets = ops.getWorkout(db, w).exercises[0].sets;
  assert.deepEqual(sets.map((s) => [s.reps, s.targetReps]).slice(1, 3), [[8, 8], [6, 8]]);
  assert.deepEqual([sets.at(-1)!.reps, sets.at(-1)!.targetReps], [0, 8]);
  assert.throws(() => ops.correctSet(db, added, { targetReps: 1.5 }), /Weight and reps/);
  assert.throws(() => ops.correctSet(db, added, { completed: true }), /Enter reps/);
  ops.correctSet(db, added, { reps: 0, completed: true });
  assert.deepEqual(pick(ops.getWorkout(db, w).exercises[0].sets.at(-1)!), [0, true, true]);
  ops.correctSet(db, added, { completed: false });
  assert.deepEqual(pick(ops.getWorkout(db, w).exercises[0].sets.at(-1)!), [0, true, false]);
  ops.correctSet(db, a.id, { fields: 'rpe' });
  ops.correctSet(db, b.id, { fields: '' });
  ops.finishWorkout(db, w);
  const kept = ops.getTemplate(db, ops.templateFromWorkout(db, w, 'Kept')).exercises[0].sets;
  assert.deepEqual(kept.map((s) => s.reps).slice(0, 3), [10, 8, 6]);
  assert.deepEqual(kept.map((s) => s.options).slice(0, 2), [true, false]);
  const light = ops.getTemplate(db, ops.templateFromWorkout(db, w, 'Light', { weight: false, reps: true })).exercises[0].sets;
  assert.deepEqual([light[2].weight, light[2].reps], [0, 6]);
  const heavy = ops.getTemplate(db, ops.templateFromWorkout(db, w, 'Heavy', { weight: true, reps: false })).exercises[0].sets;
  assert.deepEqual([heavy[2].weight > 0, heavy[2].reps], [true, 0]);
});

test('repeating the last session copies its last run as it was, keeps template target reps, and stays a run of the template', () => {
  const { db, pushA } = setup();
  const fresh = ops.startWorkout(db, { templateId: pushA, numbers: 'last' });
  assert.deepEqual(ops.getWorkout(db, fresh).exercises.map((e) => e.name), ops.getTemplate(db, pushA).exercises.map((e) => e.name));
  ops.discardWorkout(db, fresh);

  const run = ops.startWorkout(db, { templateId: pushA });
  const [bench, press, fly] = ops.getWorkout(db, run).exercises;
  ops.swapExercise(db, bench.id, ops.createExercise(db, 'Incline DB', []));
  ops.correctSet(db, bench.sets[1].id, { weight: 30, reps: 10, completed: true });
  ops.deleteSet(db, bench.sets[3].id);
  ops.noteExercise(db, bench.id, 'Bench taken');
  // Overhead Press: log different reps (above and below template target 6) to verify targets come from the template.
  ops.correctSet(db, press.sets[0].id, { weight: 52.5, reps: 10, completed: true });
  ops.correctSet(db, press.sets[1].id, { weight: 52.5, reps: 4, completed: true });
  ops.correctSet(db, press.sets[2].id, { weight: 52.5, reps: 3, completed: true });
  ops.removeExercise(db, fly.id);
  ops.finishWorkout(db, run, new Date(Date.now() - 60_000));
  const other = ops.startWorkout(db, {});
  ops.addSet(db, ops.addExercise(db, other, exerciseId(db, 'Bench Press')), { weight: 120, reps: 1, completed: true });
  ops.finishWorkout(db, other);

  const last = ops.getWorkout(db, ops.startWorkout(db, { templateId: pushA, numbers: 'last' }));
  assert.equal(last.exercises[0].name, 'Incline DB');
  assert.equal(last.exercises[0].note, 'Bench taken');
  // Swapped exercise keeps its carried-over template targets (10, 8, 8) rather than logged reps (10).
  assert.deepEqual(last.exercises[0].sets.map((s) => [s.type, s.weight, s.targetReps]), [['warm-up', 40, 10], ['normal', 30, 8], ['normal', 82.5, 8]]);
  // Unswapped template exercise keeps weights from last run and target reps from the template (6, 6, 6), not (10, 4, 3).
  assert.deepEqual(last.exercises[1].sets.map((s) => [s.type, s.weight, s.targetReps]), [['normal', 52.5, 6], ['normal', 52.5, 6], ['normal', 52.5, 6]]);
  assert.ok(last.exercises.every((e) => e.sets.every((s) => !s.completed && s.reps === 0)));
  assert.equal(workouts(db, 'id = ? AND template_id = ?', [last.id, pushA]).length, 1);
  ops.discardWorkout(db, last.id);

  // Editing the template's target reps applies to the next Repeat last session and Repeat workout.
  const plan = ops.getTemplate(db, pushA);
  ops.updateTemplate(
    db,
    pushA,
    plan.name,
    plan.exercises.map((e) => (e.name === 'Overhead Press' ? { ...e, sets: e.sets.map((s) => ({ ...s, reps: 12 })) } : e)),
  );
  const updated = ops.getWorkout(db, ops.startWorkout(db, { templateId: pushA, numbers: 'last' }));
  assert.deepEqual(updated.exercises[1].sets.map((s) => [s.weight, s.targetReps]), [[52.5, 12], [52.5, 12], [52.5, 12]]);
  ops.discardWorkout(db, updated.id);
});

test('repeating a workout keeps template target reps when it came from a template, and uses previous reps otherwise', () => {
  const { db, pushA } = setup();
  // Workout from template: delete warm-up, log different reps, add an ad-hoc exercise.
  const fromTpl = ops.startWorkout(db, { templateId: pushA });
  const [bench] = ops.getWorkout(db, fromTpl).exercises;
  ops.deleteSet(db, bench.sets[0].id);
  ops.correctSet(db, bench.sets[1].id, { weight: 85, reps: 10, completed: true });
  ops.correctSet(db, bench.sets[2].id, { weight: 85, reps: 7, completed: true });
  ops.correctSet(db, bench.sets[3].id, { weight: 85, reps: 5, completed: true });
  const dipId = ops.createExercise(db, 'Dip', []);
  const dip = ops.addExercise(db, fromTpl, dipId);
  ops.addSet(db, dip, { weight: 10, reps: 11, completed: true });
  ops.finishWorkout(db, fromTpl);

  // Repeating via fromWorkoutId keeps template targets (8, 8, 8) without shifting onto the deleted warm-up (10),
  // falls back to logged reps (11) for an ad-hoc exercise not in the template, and stays linked to the template.
  const repeat1 = ops.getWorkout(db, ops.startWorkout(db, { fromWorkoutId: fromTpl }));
  assert.equal(repeat1.templateId, pushA);
  assert.deepEqual(repeat1.exercises[0].sets.map((s) => [s.type, s.weight, s.targetReps]), [['normal', 85, 8], ['normal', 85, 8], ['normal', 85, 8]]);
  assert.deepEqual(repeat1.exercises.at(-1)!.sets.map((s) => [s.weight, s.targetReps]), [[10, 11]]);
  // Repeating a second time still uses the template's targets (8), even if reps missed again.
  ops.correctSet(db, repeat1.exercises[0].sets[0].id, { reps: 6, completed: true });
  ops.finishWorkout(db, repeat1.id);
  const repeat2 = ops.getWorkout(db, ops.startWorkout(db, { fromWorkoutId: repeat1.id }));
  assert.deepEqual(repeat2.exercises[0].sets.map((s) => s.targetReps), [8, 8, 8]);
  ops.discardWorkout(db, repeat2.id);

  // Template with 0 reps (no target) keeps targetReps null when repeated.
  const noTarget = ops.createTemplate(db, 'Open', [{ exerciseId: exerciseId(db, 'Bench Press'), sets: [{ type: 'normal', weight: 60, reps: 0 }] }]);
  const openRun = ops.startWorkout(db, { templateId: noTarget });
  ops.correctSet(db, ops.getWorkout(db, openRun).exercises[0].sets[0].id, { reps: 9, completed: true });
  ops.finishWorkout(db, openRun);
  const openRepeat = ops.getWorkout(db, ops.startWorkout(db, { templateId: noTarget, numbers: 'last' }));
  assert.equal(openRepeat.exercises[0].sets[0].targetReps, null);
  ops.discardWorkout(db, openRepeat.id);

  // Workout NOT from a template uses previous session's logged reps as target reps.
  const fresh = ops.startWorkout(db);
  const ex = ops.addExercise(db, fresh, exerciseId(db, 'Bench Press'));
  ops.addSet(db, ex, { weight: 70, reps: 9, completed: true });
  ops.addSet(db, ex, { weight: 70, reps: 6, completed: true });
  ops.finishWorkout(db, fresh);
  const repeatFresh = ops.getWorkout(db, ops.startWorkout(db, { fromWorkoutId: fresh }));
  assert.equal(repeatFresh.templateId, null);
  assert.deepEqual(repeatFresh.exercises[0].sets.map((s) => s.targetReps), [9, 6]);
  ops.discardWorkout(db, repeatFresh.id);

  // Deleting the template detaches its workouts so repeating falls back to previous logged reps.
  ops.deleteTemplate(db, pushA);
  const detached = ops.getWorkout(db, ops.startWorkout(db, { fromWorkoutId: fromTpl }));
  assert.equal(detached.templateId, null);
  assert.deepEqual(detached.exercises[0].sets.map((s) => s.targetReps), [10, 7, 5]);
});
