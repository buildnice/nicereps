import assert from 'node:assert/strict';
import test from 'node:test';

import { catalog } from '../assets/catalog/exercises.ts';
import { openDb } from '../cli/db.ts';
import {
  canDeleteExercise,
  deleteCustomExercise,
  equipmentGroups,
  libraryFacets,
  normalizeEquipment,
  searchLibrary,
  setExerciseRest,
  updateCustomExercise,
} from '../src/domain/library.ts';
import { installStarterPack, starterPacks } from '../src/domain/starters.ts';
import {
  addExercise,
  addSet,
  createExercise,
  createTemplate,
  finishWorkout,
  getTemplate,
  getWorkout,
  listTemplates,
  setBar,
  startWorkout,
} from '../src/domain/workouts.ts';

test('all 5 starter packs resolve every exercise against the bundled catalog and install cleanly', () => {
  const db = openDb(':memory:');
  assert.deepEqual(
    starterPacks.map((p) => p.id),
    ['full-body', 'upper-lower', 'ppl', 'strength-5x5', 'bodyweight'],
  );

  for (const pack of starterPacks) {
    assert.ok(pack.name && pack.folder && pack.summary && pack.daysPerWeek > 0);
    assert.ok(pack.templates.length > 0);
    for (const tmpl of pack.templates) {
      assert.ok(tmpl.exercises.length > 0);
      for (const ex of tmpl.exercises) {
        assert.ok(ex.source in catalog, `Unknown catalog key ${ex.source} in pack ${pack.id}`);
        assert.equal(db.all('SELECT id FROM exercise WHERE source = ?', [ex.source]).length, 1, ex.source);
        assert.ok(ex.sets.length > 0);
      }
    }
  }

  for (const pack of starterPacks) {
    const installed = installStarterPack(db, pack.id);
    assert.equal(installed.templateIds.length, pack.templates.length);
    assert.deepEqual(
      installed.names,
      pack.templates.map((t) => t.name),
    );
    for (let i = 0; i < installed.templateIds.length; i++) {
      const plan = getTemplate(db, installed.templateIds[i]);
      assert.equal(plan.folder, pack.folder);
      assert.equal(plan.exercises.length, pack.templates[i].exercises.length);
      for (const ex of plan.exercises) {
        assert.ok(ex.sets.every((s) => s.weight === 0));
      }
    }
  }

  // Verify rep ranges and warm-up sets carried through to templates and started workouts
  const fbAId = listTemplates(db).find((t) => t.name === 'Full Body A')!.id;
  const fbA = getTemplate(db, fbAId);
  assert.equal(fbA.folder, 'Full Body');
  assert.equal(fbA.exercises[0].sets[0].type, 'warm-up');
  assert.equal(fbA.exercises[0].sets[1].type, 'normal');
  assert.equal(fbA.exercises[0].sets[1].reps, 6);
  assert.equal(fbA.exercises[0].sets[1].targetRepsMax, 8);

  const started = getWorkout(db, startWorkout(db, { templateId: fbAId }));
  assert.equal(started.exercises[0].sets[1].targetReps, 6);
  assert.equal(started.exercises[0].sets[1].targetRepsMax, 8);

  // Strength 5x5 has warm-ups + 5x5 working sets
  const strAId = listTemplates(db).find((t) => t.name === 'Strength A')!.id;
  const strA = getTemplate(db, strAId);
  assert.equal(strA.folder, 'Strength 5×5');
  assert.deepEqual(
    strA.exercises[0].sets.map((s) => [s.type, s.reps, s.targetRepsMax]),
    [
      ['warm-up', 5, null],
      ['warm-up', 5, null],
      ['normal', 5, null],
      ['normal', 5, null],
      ['normal', 5, null],
      ['normal', 5, null],
      ['normal', 5, null],
    ],
  );
});

test('installStarterPack handles repeated installs with unique suffixes and rejects unknown packs', () => {
  const db = openDb(':memory:');
  const first = installStarterPack(db, 'full-body');
  const second = installStarterPack(db, 'full-body');
  const third = installStarterPack(db, 'full-body');
  assert.deepEqual(first.names, ['Full Body A', 'Full Body B']);
  assert.deepEqual(second.names, ['Full Body A (2)', 'Full Body B (2)']);
  assert.deepEqual(third.names, ['Full Body A (3)', 'Full Body B (3)']);
  assert.equal(listTemplates(db).length, 6);
  assert.ok(listTemplates(db).every((t) => t.folder === 'Full Body'));

  assert.throws(() => installStarterPack(db, 'nonexistent'), /Unknown starter pack/);
});

test('normalizeEquipment maps catalog and custom equipment strings cleanly into equipmentGroups', () => {
  assert.equal(normalizeEquipment('barbell'), 'barbell');
  assert.equal(normalizeEquipment('e-z curl bar'), 'barbell');
  assert.equal(normalizeEquipment('trap bar'), 'barbell');
  assert.equal(normalizeEquipment('Hex Bar'), 'barbell');
  assert.equal(normalizeEquipment('dumbbell'), 'dumbbell');
  assert.equal(normalizeEquipment('Dumbbells'), 'dumbbell');
  assert.equal(normalizeEquipment('cable'), 'cable');
  assert.equal(normalizeEquipment('machine'), 'machine');
  assert.equal(normalizeEquipment('body only'), 'bodyweight');
  assert.equal(normalizeEquipment('Bodyweight'), 'bodyweight');
  assert.equal(normalizeEquipment('kettlebells'), 'kettlebell');
  assert.equal(normalizeEquipment('kettlebell'), 'kettlebell');
  assert.equal(normalizeEquipment('bands'), 'bands');
  assert.equal(normalizeEquipment('Resistance Band'), 'bands');
  assert.equal(normalizeEquipment('exercise ball'), 'other');
  assert.equal(normalizeEquipment('medicine ball'), 'other');
  assert.equal(normalizeEquipment('foam roll'), 'other');
  assert.equal(normalizeEquipment('other'), 'other');
  assert.equal(normalizeEquipment('tyre'), 'other');
  assert.equal(normalizeEquipment(null), 'other');
  assert.equal(normalizeEquipment('   '), 'other');
});

test('libraryFacets and searchLibrary filter by muscle, equipment group, mode, scope, exclude, and limit', () => {
  const db = openDb(':memory:');
  const facets = libraryFacets(db);
  assert.ok(facets.muscles.includes('chest'));
  assert.ok(facets.muscles.includes('quadriceps'));
  assert.deepEqual(facets.equipment, [...equipmentGroups]);

  // Catalog equipment resolved via plates.ts (barbell, trap bar, e-z curl bar -> barbell; body only -> bodyweight)
  const trap = searchLibrary(db, { query: 'Trap Bar Deadlift' })[0];
  assert.equal(trap.equipment, 'trap bar');
  assert.equal(trap.equipmentGroup, 'barbell');

  const ez = searchLibrary(db, { query: 'EZ-Bar Skullcrusher' })[0];
  assert.equal(ez.equipment, 'e-z curl bar');
  assert.equal(ez.equipmentGroup, 'barbell');

  const bw = searchLibrary(db, { equipment: 'bodyweight', muscle: 'chest' });
  assert.ok(bw.length > 0);
  assert.ok(bw.every((item) => item.equipmentGroup === 'bodyweight'));
  assert.ok(bw.every((item) => item.primary.includes('chest') || item.secondary.includes('chest')));

  // Muscle filter matches secondary muscles as well as primary, and exact match ranks first
  const bench = searchLibrary(db, { query: 'Barbell Bench Press - Medium Grip', muscle: 'triceps' });
  assert.ok(bench.length >= 1);
  assert.equal(bench[0].name, 'Barbell Bench Press - Medium Grip');
  assert.ok(bench[0].secondary.includes('triceps'));
  assert.ok(bench.every((x) => x.primary.includes('triceps') || x.secondary.includes('triceps')));

  // Mode filter
  const timed = searchLibrary(db, { mode: 'duration' });
  assert.ok(timed.length > 0);
  assert.ok(timed.every((item) => item.mode === 'duration'));

  // Exclude & limit
  const top3 = searchLibrary(db, { equipment: 'barbell', limit: 3 });
  assert.equal(top3.length, 3);
  const withoutFirst = searchLibrary(db, { equipment: 'barbell', exclude: [top3[0].id], limit: 3 });
  assert.ok(!withoutFirst.some((x) => x.id === top3[0].id));
  assert.equal(withoutFirst[0].id, top3[1].id);
});

test('searchLibrary ranks query matches and empty-query scopes cleanly', () => {
  const db = openDb(':memory:');
  const exactCustom = createExercise(db, 'Bench', [{ muscle: 'chest', role: 'primary' }], { equipment: 'barbell' });
  const startsCustom = createExercise(db, 'Bench Custom Alpha', [{ muscle: 'chest', role: 'primary' }], { equipment: 'barbell' });
  const wordCustom = createExercise(db, 'Incline Bench Custom', [{ muscle: 'chest', role: 'primary' }], { equipment: 'dumbbell' });
  const muscleCustom = createExercise(db, 'Pec Squeeze', [{ muscle: 'chest', role: 'primary' }], { equipment: 'cable' });

  const benchCatalog = db.all("SELECT id FROM exercise WHERE source = 'Barbell_Bench_Press_-_Medium_Grip'")[0].id as string;
  const squatCatalog = db.all("SELECT id FROM exercise WHERE source = 'Barbell_Squat'")[0].id as string;

  // Log finished workouts with different dates and usage counts
  const w1 = startWorkout(db, { now: new Date('2026-04-01T10:00:00Z'), timeZone: 'UTC' });
  addSet(db, addExercise(db, w1, squatCatalog), { weight: 100, reps: 5, completed: true });
  addSet(db, addExercise(db, w1, benchCatalog), { weight: 80, reps: 5, completed: true });
  finishWorkout(db, w1, new Date('2026-04-01T11:00:00Z'));

  const w2 = startWorkout(db, { now: new Date('2026-04-05T10:00:00Z'), timeZone: 'UTC' });
  addSet(db, addExercise(db, w2, benchCatalog), { weight: 82.5, reps: 5, completed: true });
  finishWorkout(db, w2, new Date('2026-04-05T11:00:00Z'));

  // Active unfinished workout also counts toward recent usage
  const w3 = startWorkout(db, { now: new Date('2026-04-10T10:00:00Z'), timeZone: 'UTC' });
  addExercise(db, w3, wordCustom);

  // Query ranking: exact ('Bench') > startsWith ('Bench Custom Alpha', 'Bench Dips'...) > name word match (benchCatalog with 2 uses > wordCustom with 1 use)
  const benchSearch = searchLibrary(db, { query: 'bench' });
  assert.equal(benchSearch[0].id, exactCustom);
  const startsIdx = benchSearch.findIndex((x) => x.id === startsCustom);
  const catalogWordIdx = benchSearch.findIndex((x) => x.id === benchCatalog);
  const customWordIdx = benchSearch.findIndex((x) => x.id === wordCustom);
  assert.ok(startsIdx > 0 && startsIdx < catalogWordIdx);
  assert.ok(catalogWordIdx < customWordIdx);

  // Muscle/equipment query match ranks below name match
  const chestSearch = searchLibrary(db, { query: 'chest' });
  const pecIdx = chestSearch.findIndex((x) => x.id === muscleCustom);
  assert.ok(pecIdx >= 0);
  assert.ok(chestSearch[0].name.toLowerCase().includes('chest'));
  assert.ok(chestSearch.findIndex((x) => x.id === benchCatalog) < pecIdx);

  // Empty query + scope 'recent': ordered by lastUsed DESC, uses DESC, name ASC
  const recent = searchLibrary(db, { scope: 'recent' });
  assert.deepEqual(
    recent.map((x) => [x.id, x.lastUsed, x.uses]),
    [
      [wordCustom, '2026-04-10', 1],
      [benchCatalog, '2026-04-05', 2],
      [squatCatalog, '2026-04-01', 1],
    ],
  );

  // Empty query + scope 'custom': only custom exercises
  const customOnly = searchLibrary(db, { scope: 'custom' });
  assert.equal(customOnly.length, 4);
  assert.equal(customOnly[0].id, wordCustom);

  // Empty query + scope 'all': custom first, then recently used catalog (lastUsed DESC), then unused catalog (name ASC)
  const all = searchLibrary(db, { limit: 7 });
  assert.deepEqual(
    all.slice(0, 6).map((x) => x.id),
    [wordCustom, exactCustom, startsCustom, muscleCustom, benchCatalog, squatCatalog],
  );
  assert.equal(all[6].uses, 0);
  assert.ok(all[6].source !== null);
});

test('setExerciseRest updates both catalog and custom exercises and validates bounds', () => {
  const db = openDb(':memory:');
  const catalogId = db.all("SELECT id FROM exercise WHERE source = 'Barbell_Squat'")[0].id as string;
  const customId = createExercise(db, 'Belt Squat', [{ muscle: 'quadriceps', role: 'primary' }]);

  setExerciseRest(db, catalogId, 180);
  setExerciseRest(db, customId, 0);
  setExerciseRest(db, customId, 3600);
  assert.equal(searchLibrary(db, { query: 'Barbell Squat' }).find((x) => x.id === catalogId)!.rest, 180);
  assert.equal(searchLibrary(db, { scope: 'custom' })[0].rest, 3600);

  assert.throws(() => setExerciseRest(db, catalogId, -1), /0 and 3600/);
  assert.throws(() => setExerciseRest(db, catalogId, 3601), /0 and 3600/);
  assert.throws(() => setExerciseRest(db, catalogId, 90.5), /0 and 3600/);
  assert.throws(() => setExerciseRest(db, 'missing-id', 90), /Not found/);
});

test('updateCustomExercise edits custom exercises, enforces validation, and rejects catalog exercises', () => {
  const db = openDb(':memory:');
  const catalogId = db.all("SELECT id FROM exercise WHERE source = 'Barbell_Squat'")[0].id as string;
  assert.throws(() => updateCustomExercise(db, catalogId, { name: 'My Squat' }), /Only custom exercises can be edited/);
  assert.throws(() => updateCustomExercise(db, 'missing-id', { name: 'X' }), /Not found/);

  const customId = createExercise(db, 'Landmine Press', [{ muscle: 'shoulders', role: 'primary' }], { equipment: 'barbell', rest: 90, note: 'standing' });
  setBar(db, customId, 20, 'kg');

  // Case-only rename of itself is allowed; renaming to an existing exercise fails
  updateCustomExercise(db, customId, { name: '  landmine press  ', equipment: 'barbell + landmine', rest: 150, note: 'kneeling' });
  let item = searchLibrary(db, { scope: 'custom' })[0];
  assert.equal(item.name, 'landmine press');
  assert.equal(item.equipment, 'barbell + landmine');
  assert.equal(item.rest, 150);
  assert.equal(item.note, 'kneeling');

  assert.throws(() => updateCustomExercise(db, customId, { name: '   ' }), /name is required/);
  assert.throws(() => updateCustomExercise(db, customId, { name: 'barbell squat' }), /already exists/);
  assert.throws(() => updateCustomExercise(db, customId, { rest: -5 }), /0 and 3600/);
  assert.throws(() => updateCustomExercise(db, customId, { rest: 4000 }), /0 and 3600/);
  assert.throws(() => updateCustomExercise(db, customId, { mode: 'bogus' as 'reps' }), /Mode must be one of/);

  // Mode change is allowed while unused and clears bar weight when leaving reps mode
  updateCustomExercise(db, customId, { mode: 'duration', note: '' });
  item = searchLibrary(db, { scope: 'custom' })[0];
  assert.equal(item.mode, 'duration');
  assert.equal(item.bar, null);
  assert.equal(item.barUnit, null);
  assert.equal(item.note, null);

  // Mode change is blocked once referenced in a workout
  const w = startWorkout(db);
  addExercise(db, w, customId);
  assert.throws(() => updateCustomExercise(db, customId, { mode: 'reps' }), /Cannot change mode/);
  // Other fields remain editable even when in use
  updateCustomExercise(db, customId, { name: 'Landmine Hold', rest: 60 });
  assert.equal(searchLibrary(db, { scope: 'custom' })[0].name, 'Landmine Hold');

  // Existing rest > 3600 created via createExercise is preserved on unrelated edits
  const longRestId = createExercise(db, 'Long Rest Lift', [{ muscle: 'quads', role: 'primary' }], { rest: 4000 });
  updateCustomExercise(db, longRestId, { name: 'Long Rest Squat', equipment: 'barbell' });
  assert.equal(searchLibrary(db, { query: 'Long Rest Squat', scope: 'custom' })[0].rest, 4000);
  assert.throws(() => updateCustomExercise(db, longRestId, { rest: 4000 }), /0 and 3600/);
});

test('canDeleteExercise and deleteCustomExercise protect catalog and in-use exercises', () => {
  const db = openDb(':memory:');
  const catalogId = db.all("SELECT id FROM exercise WHERE source = 'Barbell_Squat'")[0].id as string;
  assert.equal(canDeleteExercise(db, catalogId).allowed, false);
  assert.throws(() => deleteCustomExercise(db, catalogId), /Catalog exercises cannot be deleted/);

  assert.equal(canDeleteExercise(db, 'missing-id').allowed, false);
  assert.throws(() => deleteCustomExercise(db, 'missing-id'), /Not found/);

  const inTemplate = createExercise(db, 'Template Only Lift', [{ muscle: 'chest', role: 'primary' }]);
  createTemplate(db, 'My Plan', [{ exerciseId: inTemplate, sets: [{ type: 'normal', weight: 0, reps: 10 }] }]);
  assert.equal(canDeleteExercise(db, inTemplate).allowed, false);
  assert.throws(() => deleteCustomExercise(db, inTemplate), /templates/);

  const inWorkout = createExercise(db, 'Workout Only Lift', [{ muscle: 'lats', role: 'primary' }]);
  const w = startWorkout(db);
  addExercise(db, w, inWorkout);
  assert.equal(canDeleteExercise(db, inWorkout).allowed, false);
  assert.throws(() => deleteCustomExercise(db, inWorkout), /workouts/);

  const unused = createExercise(db, 'Temporary Lift', [{ muscle: 'biceps', role: 'primary' }]);
  assert.deepEqual(canDeleteExercise(db, unused), { allowed: true });
  deleteCustomExercise(db, unused);
  assert.equal(db.all('SELECT id FROM exercise WHERE id = ?', [unused]).length, 0);
  assert.equal(db.all('SELECT * FROM exercise_muscle WHERE exercise_id = ?', [unused]).length, 0);
});
