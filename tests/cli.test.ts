import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const file = join(mkdtempSync(join(tmpdir(), 'nicereps-')), 'cli.sqlite');
const run = (db: string, ...args: string[]) =>
  execFileSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--disable-warning=ExperimentalWarning', 'cli/nicereps.ts', db, ...args], { encoding: 'utf8' }).trim();
const cli = (...args: string[]) => run(file, ...args);

test('CLI operations persist across processes', () => {
  cli('seed');
  const workout = cli('start', '--at', '2026-10-01T07:00:00+10:00', '--tz', 'Australia/Brisbane');
  const exercise = cli('add', workout, 'Back Squat');
  const set = cli('set', exercise, '110', '3');
  cli('edit', set, '--done', 'true');
  cli('finish', workout);
  cli('setting', 'weightUnit', 'kg');

  assert.match(cli('history', 'Back Squat'), new RegExp(`${workout}  Workout  2026-10-01 \\(Australia/Brisbane\\)  finished[\\s\\S]*${set}  normal  110 kg × 3  done`));
  assert.match(cli('totals', '2026-10-04'), /quads +4\n/);
  assert.equal(cli('setting', 'weightUnit'), 'kg');

  const deleted = cli('remove-set', set);
  assert.doesNotMatch(cli('history', 'Back Squat'), new RegExp(set));
  cli('restore-set', deleted);
  assert.match(cli('history', 'Back Squat'), new RegExp(`${set}  normal  110 kg × 3  done`));

  cli('star-pr', 'Back Squat', 'e1rm', 'true');
  assert.match(cli('prs'), /^★ Back Squat +e1RM 121\.0 kg +no change since 2026-10-01\n  Romanian Deadlift +weight 90 kg × 8 +1 workout\n[\s\S]*\n  Back Squat +weight 110 kg × 3 +no change since 2026-10-01\n/);
  assert.throws(() => cli('star-pr', 'Back Squat', 'reps', 'true'), /Record must be weight, e1rm or hold/);
});

test('CLI logs and corrects a mixed-mode workout', () => {
  const workout = cli('start', '--at', '2026-10-08T07:00:00+10:00', '--tz', 'Australia/Brisbane');
  cli('exercise', 'Swim', 'distance', 'lats', '', '--rest', '90');
  const [bench, plank, run, bike, mobility, swim] = ['Bench Press', 'Plank', 'Run', 'Bike Sprints', 'Mobility Flow', 'Swim'].map((name) => cli('add', workout, name));
  const set = cli('set', bench, '85', '8', '--target-rpe', '8', '--rpe', '9', '--rest', '180', '--fields', 'rpe,rest');
  cli('set', plank, '--duration', '60', '--done', 'true');
  cli('set', run, '--distance', '5', '--duration', '1500', '--done', 'true');
  cli('set', bike, '--rounds', '8', '--duration', '20', '--recovery', '10', '--done', 'true');
  cli('set', mobility, '--comment', 'hips', '--done', 'true');
  cli('set', swim, '--distance', '6', '--duration', '1799');
  cli('edit', set, '--done', 'true', '--rpe', '', '--type', 'drop', '--comment', 'paused');
  cli('finish', workout);

  const shown = cli('show', workout);
  assert.match(shown, new RegExp(`${set}  drop    85 kg × 8  done  PR  target RPE 8  rest 180s  "paused"  fields rpe,rest`));
  assert.match(shown, /Plank  duration  \[abdominals\]\n.*normal  1:00  done/);
  assert.match(shown, /5 km in 25:00 · 5:00\/km  done/);
  assert.match(shown, /8 × 0:20 on \/ 0:10 off  done/);
  assert.match(shown, /complete  done  "hips"/);
  assert.match(shown, /Swim  distance  \[lats\]\n.*6 km in 29:59 · 5:00\/km/);
  assert.throws(() => cli('edit', set, '--rpe', '11'), /RPE/);
});

test('CLI template edits leave started and finished workouts unchanged', () => {
  const finished = cli('start', 'Legs', '--at', '2026-10-09T07:00:00+10:00', '--tz', 'Australia/Brisbane');
  cli('finish', finished);
  const started = cli('start', 'Legs', '--at', '2026-10-10T07:00:00+10:00', '--tz', 'Australia/Brisbane');
  const before = [cli('show', finished), cli('show', started)];

  cli('template-set', 'Legs', '1', '2', '--weight', '140', '--reps', '3');
  cli('template-remove', 'Legs', '2');
  const edited = cli('rename-template', 'Legs', 'Legs heavy');
  assert.match(edited, /Legs heavy\n  1  Back Squat  reps\n     1  warm-up 60 kg × 8\n     2  normal  140 kg × 3\n     3  normal  102.5 kg × 5\n     4  normal  102.5 kg × 5$/);
  assert.deepEqual([cli('show', finished), cli('show', started)], before);

  cli('save-template', finished, 'Legs as logged');
  assert.match(cli('template', 'Legs as logged'), /Back Squat[\s\S]*Romanian Deadlift/);
  cli('delete-template', 'Legs heavy');
  assert.deepEqual([cli('show', finished), cli('show', started)], before);
  assert.doesNotMatch(cli('templates'), /Legs heavy/);
});

test('CLI one-off plan change affects only its date', () => {
  cli('weekly', 'monday', 'Push A');
  const before = cli('plan', '2026-10-12', '14').split('\n');
  cli('plan-day', '2026-10-19', 'Pull B');
  const after = cli('plan', '2026-10-12', '14').split('\n');
  assert.deepEqual(after.filter((d, i) => d !== before[i]), ['2026-10-19  mon  Pull B  (this day only; weekly: Push A)']);
  cli('reset-day', '2026-10-19');
  assert.deepEqual(cli('plan', '2026-10-12', '14').split('\n'), before);
});

test('CLI records measurements in separate left and right series', () => {
  cli('measure', 'left calf', '38.5', '--date', '2026-10-01');
  cli('measure', 'right-calf', '38.25', '--date', '2026-10-01');
  cli('new-measurement', 'Wrist', 'length', 'Just above the wrist bone');
  cli('measure', 'wrist', '17');

  const shown = cli('measurements');
  assert.match(shown, /Left calf  preset length\n    method: Stand with weight on both feet\. Tape around the left calf at its widest\. .*\n    \w+  2026-10-01  38\.5 cm\n/);
  assert.match(shown, /Right calf  preset length\n.*\n    \w+  2026-10-01  38\.25 cm\n/);
  assert.match(shown, /Wrist  custom length\n    method: Just above the wrist bone\n    \w+  \d{4}-\d{2}-\d{2}  17 cm/);
  assert.throws(() => cli('measure', 'ankle', '20'), /Not found: ankle/);
});

test('CLI corrects and deletes measurements and series', () => {
  const first = cli('measure', 'neck', '38', '--date', '2026-10-01');
  const second = cli('measure', 'neck', '37.5', '--date', '2026-10-08');
  cli('edit-measurement', first, '38.5');
  cli('edit-measurement', second, '37', '--date', '2026-10-09');
  assert.match(cli('measurements'), new RegExp(`Neck  preset length\n.*\n    ${first}  2026-10-01  38\\.5 cm\n    ${second}  2026-10-09  37 cm`));
  cli('delete-measurement', first);
  assert.doesNotMatch(cli('measurements'), new RegExp(first));
  assert.throws(() => cli('edit-measurement', first, '38'), /Not found/);
  cli('delete-series', 'Neck');
  assert.doesNotMatch(cli('measurements'), /Neck/);
  assert.throws(() => cli('delete-series', 'Neck'), /Not found: Neck/);
});

test('CLI prs shows a PR gain since the first workout in its trend, and an equal e1RM as no change', () => {
  cli('exercise', 'Tie Lift', 'reps', 'quads');
  for (const [at, weight, reps] of [['2026-08-01', '40', '4'], ['2026-08-08', '42.5', '2']]) {
    const workout = cli('log', at);
    cli('edit', cli('set', cli('add', workout, 'Tie Lift'), weight, reps), '--done', 'true');
  }
  const prs = cli('prs');
  assert.match(prs, /Tie Lift +weight 42\.5 kg × 2 +\+2\.5 kg since 2026-08-01\n/);
  assert.match(prs, /Tie Lift +e1RM 45\.3 kg +no change since 2026-08-01(\n|$)/);
});

test('CLI health lists pending writes and removals until marked', () => {
  const own = join(mkdtempSync(join(tmpdir(), 'nicereps-')), 'health.sqlite');
  const cli = (...args: string[]) => run(own, ...args);
  const workout = cli('start', '--at', '2026-10-10T07:00:00+10:00', '--tz', 'Australia/Brisbane');
  cli('finish', workout);
  assert.match(cli('health'), new RegExp(`^write  workout  ${workout}  Workout  2026-10-09T21:00:00\\.000Z  `, 'm'));
  cli('health', '--mark');
  assert.equal(cli('health'), '');
  cli('delete', workout);
  assert.equal(cli('health', '--mark'), `remove  workout  ${workout}`);
  assert.equal(cli('health'), '');
});

test('CLI health-read adds store weights to dates with none, once, without writing them back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nicereps-'));
  const cli = (...args: string[]) => run(join(dir, 'read.sqlite'), ...args);
  const samples = join(dir, 'samples.json');
  writeFileSync(samples, JSON.stringify([{ id: 'a', at: '2026-10-08T21:30:00Z', kg: 79.9 }, { id: 'b', at: '2026-10-07T21:30:00Z', kg: 81 }]));
  cli('measure', 'body-weight', '80.5', '--date', '2026-10-08');
  assert.equal(cli('health-read', samples, '--tz', 'Australia/Brisbane'), 'added  1');
  assert.equal(cli('health-read', samples, '--tz', 'Australia/Brisbane'), 'added  0');
  assert.match(cli('measurements'), /2026-10-08  80\.5 kg\n.*2026-10-09  79\.9 kg/s);
  assert.match(cli('health'), /^write  weight  \S+  2026-10-08  80\.5 kg$/);
  writeFileSync(samples, JSON.stringify([{ id: 'c', at: '2026-10-09T21:30:00Z', kg: -1 }]));
  assert.throws(() => cli('health-read', samples), /Expected a JSON array/);
});

test('CLI start --last copies weights from last run while keeping template target reps', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nicereps-'));
  const cli = (...args: string[]) => run(join(dir, 'last.sqlite'), ...args);
  cli('seed');
  const first = cli('start', 'Push A', '--at', '2026-10-12T07:00:00+10:00', '--tz', 'Australia/Brisbane');
  const benchSets = [...cli('show', first).matchAll(/(\S+)\s+normal\s+82\.5 kg × 0/g)].map((m) => m[1]);
  cli('edit', benchSets[0], '--weight', '85', '--reps', '10', '--done', 'true');
  cli('edit', benchSets[1], '--weight', '85', '--reps', '6', '--done', 'true');
  cli('finish', first);
  const next = cli('start', 'Push A', '--last', '--at', '2026-10-15T07:00:00+10:00', '--tz', 'Australia/Brisbane');
  const shown = cli('show', next);
  assert.match(shown, /normal\s+85 kg × 0\s+-\s+target 8 reps[\s\S]*normal\s+85 kg × 0\s+-\s+target 8 reps/);
  cli('discard', next);
  assert.throws(() => cli('start', '--last'), /requires a template/);
  assert.throws(() => cli('start', '--last', '--from', first), /requires a template/);
  assert.throws(() => cli('start', 'Push A', '--last', '--from', first), /not both/);
});

test('CLI supports failure sets and --target-reps-max ranges in templates and workouts', () => {
  const own = join(mkdtempSync(join(tmpdir(), 'nicereps-')), 'ranges.sqlite');
  const runOwn = (...args: string[]) => run(own, ...args);
  runOwn('seed');

  runOwn('new-template', 'Hypertrophy');
  runOwn('template-add', 'Hypertrophy', 'Bench Press', '--weight', '80', '--reps', '8', '--target-reps-max', '12');
  const tpl = runOwn('template-set', 'Hypertrophy', '1', '--weight', '80', '--reps', '8', '--target-reps-max', '12', '--type', 'failure');
  assert.match(tpl, /1  normal  80 kg × 8  target 8-12 reps/);
  assert.match(tpl, /2  failure 80 kg × 8  target 8-12 reps/);

  const w = runOwn('start', 'Hypertrophy', '--at', '2026-10-10T07:00:00+10:00', '--tz', 'Australia/Brisbane');
  const shown = runOwn('show', w);
  assert.match(shown, /normal  80 kg × 0  -  target 8-12 reps/);
  assert.match(shown, /failure 80 kg × 0  -  target 8-12 reps/);

  const benchWe = shown.split('\n').find((l) => /Bench Press/.test(l))!.trim().split('  ')[0];
  const sFail = runOwn('set', benchWe, '90', '10', 'failure', '--target-reps', '8', '--target-reps-max', '12', '--done', 'true');
  assert.match(runOwn('show', w), new RegExp(`${sFail}  failure 90 kg × 10  done  PR  target 8-12 reps`));

  runOwn('edit', sFail, '--target-reps-max', '15');
  assert.match(runOwn('show', w), new RegExp(`${sFail}  failure 90 kg × 10  done  PR  target 8-15 reps`));
  runOwn('edit', sFail, '--target-reps-max', '');
  assert.match(runOwn('show', w), new RegExp(`${sFail}  failure 90 kg × 10  done  PR  target 8 reps(?!-)`));

  runOwn('finish', w);
  assert.match(runOwn('calendar', '2026-10-10', '1'), /2026-10-10    1 sets/);
  assert.match(runOwn('totals', '2026-10-16'), /chest +1\n    Bench Press  1/);
});

test('CLI supports duplicate-template, template-folder, update-template and new settings', () => {
  const own = join(mkdtempSync(join(tmpdir(), 'nicereps-')), 'tpl-workflow.sqlite');
  const runOwn = (...args: string[]) => run(own, ...args);
  runOwn('seed');

  // template-folder sets and clears folders
  const foldered = runOwn('template-folder', 'Push A', 'PPL Split');
  assert.match(foldered, /Push A  \[PPL Split\]/);
  assert.match(runOwn('templates'), /Push A  \[PPL Split\]  3 exercises/);

  // duplicate-template preserves folder and supports auto-naming and custom names
  const dup1 = runOwn('duplicate-template', 'Push A');
  const dup2 = runOwn('duplicate-template', 'Push A');
  const dupNamed = runOwn('duplicate-template', 'Push A', 'Push Custom');
  assert.ok(dup1 && dup2 && dupNamed);
  assert.match(runOwn('template', 'Push A (copy)'), /Push A \(copy\)  \[PPL Split\]/);
  assert.match(runOwn('template', 'Push A (copy 2)'), /Push A \(copy 2\)  \[PPL Split\]/);
  assert.match(runOwn('template', 'Push Custom'), /Push Custom  \[PPL Split\]/);

  // Clear folder on copy
  const cleared = runOwn('template-folder', 'Push Custom');
  assert.doesNotMatch(cleared, /\[PPL Split\]/);

  // update-template values vs both
  const w = runOwn('start', 'Push A', '--at', '2026-10-10T07:00:00+10:00', '--tz', 'Australia/Brisbane');
  const shown = runOwn('show', w);
  const benchSet = shown.split('\n').find((l) => /normal  82\.5 kg/.test(l))!.trim().split('  ')[0];
  runOwn('edit', benchSet, '--weight', '87.5', '--reps', '9', '--done', 'true');
  const runWe = runOwn('add', w, 'Run');
  runOwn('set', runWe, '--distance', '3', '--duration', '900', '--done', 'true');
  assert.throws(() => runOwn('update-template', w), /Finish/);
  runOwn('finish', w);

  const afterValues = runOwn('update-template', w, 'values');
  assert.match(afterValues, /Push A  \[PPL Split\]/);
  assert.match(afterValues, /2  normal  87\.5 kg × 9/);
  assert.doesNotMatch(afterValues, /Run/);

  const afterBoth = runOwn('update-template', w, 'both');
  assert.match(afterBoth, /Push A  \[PPL Split\]/);
  assert.match(afterBoth, /4  Run  distance/);
  assert.throws(() => runOwn('update-template', w, 'wrong'), /Mode must be/);

  // New settings: intensityScale, weeklyGoal, autoSkipDropRest, warmupScheme
  assert.equal(runOwn('setting', 'intensityScale', 'rir'), 'rir');
  assert.equal(runOwn('setting', 'weeklyGoal', '5'), '5');
  assert.equal(runOwn('setting', 'autoSkipDropRest', '1'), '1');
  assert.equal(runOwn('setting', 'warmupScheme', 'heavy'), 'heavy');
  assert.throws(() => runOwn('setting', 'intensityScale', 'invalid'), /Intensity scale/);
  assert.throws(() => runOwn('setting', 'weeklyGoal', '9'), /Weekly workout goal/);
  assert.throws(() => runOwn('setting', 'autoSkipDropRest', 'yes'), /Skip rest before drop sets/);
  assert.throws(() => runOwn('setting', 'warmupScheme', 'mega'), /Warm-up style/);
});

test('CLI supports warmups, 1rm, consistency, muscle-analysis, readiness, search-workouts, workout-text, starter packs and library management', () => {
  const own = join(mkdtempSync(join(tmpdir(), 'nicereps-')), 'extended-cli.sqlite');
  const runOwn = (...args: string[]) => run(own, ...args);
  runOwn('seed');

  // Starter packs + install (auto-suffixing duplicate Legs)
  assert.match(runOwn('starter-packs'), /ppl\s+Push \/ Pull \/ Legs/);
  const installed = runOwn('install-pack', 'ppl');
  assert.match(installed, /Push\n.*Pull\n.*Legs \(2\)/);

  // Warm-ups preview, apply-to, empty plan guard, and exercise/scheme disambiguation
  const w = runOwn('start', '--at', '2026-10-10T07:00:00+10:00', '--tz', 'Australia/Brisbane');
  const benchWe = runOwn('add', w, 'Barbell Bench Press - Medium Grip');
  runOwn('set', benchWe, '100', '5');
  const warmOut = runOwn('warmups', '100', 'Barbell Bench Press - Medium Grip', 'standard', '--apply-to', benchWe);
  assert.match(warmOut, /applied  4 warm-ups/);
  assert.match(warmOut, /20 kg × 10.*bar only/);
  assert.match(runOwn('show', w), /warm-up 20 kg × 0/);
  // Empty warm-up plan does not wipe existing uncompleted warm-ups
  assert.throws(() => runOwn('warmups', '0', '--apply-to', benchWe), /No warm-up sets generated/);
  assert.match(runOwn('show', w), /warm-up 20 kg × 0/);
  // Custom exercise named like a scheme ("heavy") disambiguates when both positionals are given
  runOwn('exercise', 'heavy', 'reps', 'chest', '', '--equipment', 'barbell');
  const disambig = runOwn('warmups', '100', 'heavy', 'quick');
  assert.equal(disambig.split('\n').length, 2);
  runOwn('delete-exercise', 'heavy');
  runOwn('discard', w);

  // 1RM calculator with RPE and formula validation
  const rmOut = runOwn('1rm', '100', '5', 'epley', '--rpe', '8');
  assert.match(rmOut, /1RM \(epley\)  123\.3 kg/);
  assert.match(rmOut, /85%  105 kg/);
  assert.throws(() => runOwn('1rm', '100', '5', 'brzyck'), /Formula must be one of/);

  // Consistency, muscle-analysis, readiness (with high/low volume comparison), search-workouts, workout-text
  assert.match(runOwn('consistency', '2026-10-06'), /streak 1w \(best 1w\)/);
  assert.match(runOwn('muscle-analysis', 'week', '2026-10-06'), /balance  Push \/ Pull  Push 11\.5 : Pull 10\.5/);
  const recentIds = runOwn('recent', '2').split('\n').map((l) => l.split('  ')[0]);
  runOwn('check-in', recentIds[0], 'sleep', '5');
  runOwn('check-in', recentIds[0], 'energy', '5');
  runOwn('check-in', recentIds[1], 'sleep', '2');
  runOwn('check-in', recentIds[1], 'energy', '2');
  const readyOut = runOwn('readiness', '2026-10-06');
  assert.match(readyOut, /check-ins 2  sleep 3\.5  feeling -  energy 3\.5/);
  assert.match(readyOut, /high-readiness avg 3060 kg  low-readiness avg \d+ kg/);
  assert.match(runOwn('search-workouts', 'Push'), /Push A  7 sets/);
  const txt = runOwn('workout-text', recentIds[0]);
  assert.match(txt, /^Push A\n2026-10-06 · 60 min · 7 sets · 3,060 kg/);

  // Library search, scope validation, default rest, edit & delete custom exercise
  assert.match(runOwn('library', '--muscle', 'chest', '--equipment', 'dumbbell'), /dumbbell/);
  assert.throws(() => runOwn('library', '--scope', 'custmo'), /Scope must be one of/);
  runOwn('exercise-rest', 'Bench Press', '150');
  assert.match(runOwn('library', 'Bench Press'), /Bench Press  reps  other  rest 150s/);
  runOwn('exercise', 'Temp Curl', 'reps', 'biceps', '', '--equipment', 'dumbbell', '--rest', '90');
  runOwn('edit-exercise', 'Temp Curl', '--name', 'Strict Curl', '--rest', '120');
  assert.match(runOwn('library', 'Strict Curl', '--scope', 'custom'), /Strict Curl  reps  dumbbell  rest 120s  custom/);
  runOwn('delete-exercise', 'Strict Curl');
  assert.equal(runOwn('library', 'Strict Curl', '--scope', 'custom'), '');
});
