import * as Haptics from 'expo-haptics';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { CaretRightIcon } from 'phosphor-react-native/src/icons/CaretRight';
import { MinusIcon } from 'phosphor-react-native/src/icons/Minus';
import { PlusIcon } from 'phosphor-react-native/src/icons/Plus';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import * as q from '@/data/queries';
import {
  backoffWeights,
  estimate1rm,
  parseIntensity,
  percentTable,
  quickStep,
  rpeGrid,
  rpeToRir,
  type Formula,
} from '@/domain/calculators';
import { kitOptions, loadPlates, type Kit } from '@/domain/plates';
import { convert } from '@/domain/rules';
import * as ops from '@/domain/workouts';
import { db } from '@/platform/db';
import { alerts } from '@/platform/notifications';

import { parse, type Draft } from './draft';
import { Section } from './home';
import { Keypad } from './keypad';
import { Page } from './measurements';
import { PlateVisual } from './plate-visual';
import { BottomSheet, Reveal } from './sheet';
import { Icon, radius, space, Tap, touch, Txt, type, useColors, usePrototype } from './theme';
import { Chip } from './workout';

type CalcTab = 'onerm' | 'plates';

const formulas: { key: Formula; label: string; equation: string }[] = [
  { key: 'epley', label: 'Epley', equation: 'weight × (1 + reps / 30)' },
  { key: 'brzycki', label: 'Brzycki', equation: 'weight × 36 / (37 − reps)' },
  { key: 'lombardi', label: 'Lombardi', equation: 'weight × reps^0.10' },
];

const RPE_COLUMNS = [10, 9, 8, 7] as const;
const REP_ROWS = [1, 3, 5, 8, 10, 12] as const;

const fmtWeight = (n: number) => {
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(Number(rounded.toFixed(2)));
};

const groupPlates = (side: number[]) => {
  const groups: { weight: number; count: number }[] = [];
  for (const w of side) {
    const prev = groups.at(-1);
    if (prev && prev.weight === w) prev.count += 1;
    else groups.push({ weight: w, count: 1 });
  }
  return groups;
};

const readLinkedExercise = (exerciseId?: string) => {
  if (!exerciseId) return null;
  try {
    return { id: exerciseId, ...q.exercise(db, exerciseId) };
  } catch {
    return null;
  }
};

function KeypadField({
  label,
  title,
  unit,
  text,
  placeholder = '0',
  decimal,
  optional,
  onCommit,
  style,
}: {
  label: string;
  title: string;
  unit?: string;
  text: string;
  placeholder?: string;
  decimal: boolean;
  optional?: boolean;
  onCommit: (next: string) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const c = useColors();
  const reveal = useContext(Reveal);
  const fieldRef = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [draft, setDraft] = useState<Draft>({ text, fresh: true });

  useEffect(() => {
    if (!open || !sheetHeight) return;
    const id = requestAnimationFrame(() =>
      fieldRef.current?.measureInWindow((_x, y, _w, h) => reveal({ bottom: y + h, sheet: sheetHeight })),
    );
    return () => cancelAnimationFrame(id);
  }, [open, sheetHeight, draft.text, reveal]);

  const start = () => {
    setDraft({ text, fresh: true });
    setOpen(true);
  };

  const close = () => {
    setOpen(false);
    reveal(null);
  };

  const shown = text || placeholder;
  const muted = !text;

  return (
    <>
      <Tap
        ref={fieldRef}
        onPress={start}
        accessibilityLabel={`${label}, ${text ? `${text}${unit ? ` ${unit}` : ''}` : optional ? 'optional, empty' : placeholder}`}
        style={[styles.fieldCard, { backgroundColor: c.raised }, style]}
      >
        <Txt variant="caps" tone="muted" numberOfLines={1}>{label}</Txt>
        <View style={styles.fieldValueRow}>
          <Txt
            style={[type.value, { color: muted ? c.faint : c.text }]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {shown}
          </Txt>
          {unit && !muted && <Txt variant="small" tone="muted" style={{ fontWeight: '600' }}>{unit}</Txt>}
        </View>
      </Tap>
      <BottomSheet modal open={open} onClose={close} onHeight={setSheetHeight}>
        <Keypad
          title={`${title}${draft.text ? ` · ${draft.text}${unit ? ` ${unit}` : ''}` : ''}`}
          decimal={decimal}
          draft={draft}
          onChange={(next) => {
            setDraft(next);
            onCommit(next.text);
          }}
          onDone={close}
        />
      </BottomSheet>
    </>
  );
}

export function Calculators() {
  const c = useColors();
  const { units, intensityScale } = usePrototype();
  const params = useLocalSearchParams<{ oneRm?: string; exerciseId?: string; tab?: string }>();
  const unit = units.weight;
  const scaleLabel = intensityScale === 'rir' ? 'RIR' : 'RPE';

  const parsedParamOneRm = useMemo(() => {
    if (!params.oneRm) return null;
    const v = Number(params.oneRm);
    return Number.isFinite(v) && v > 0 ? v : null;
  }, [params.oneRm]);

  const [linked, setLinked] = useState(() => readLinkedExercise(params.exerciseId));
  const [settingsKit, setSettingsKit] = useState<Kit>(() => ops.kit(db, unit));

  useFocusEffect(
    useCallback(() => {
      setSettingsKit(ops.kit(db, unit));
      setLinked(readLinkedExercise(params.exerciseId));
    }, [unit, params.exerciseId]),
  );

  const exerciseKit = useMemo(
    () => (linked ? ops.exerciseKit(db, unit, linked) : undefined),
    [linked, unit],
  );
  const defaultBar = exerciseKit?.bar ?? settingsKit.bar;

  const [tab, setTab] = useState<CalcTab>(params.tab === 'plates' ? 'plates' : 'onerm');
  const [formula, setFormula] = useState<Formula>('epley');

  const defaultWeightNum = parsedParamOneRm ?? (unit === 'kg' ? 100 : 225);
  const defaultWeight = fmtWeight(defaultWeightNum);
  const defaultWeightKg = convert(defaultWeightNum, unit, 'kg');
  const defaultReps = parsedParamOneRm ? '1' : '5';

  const [weightText, setWeightText] = useState(defaultWeight);
  const [weightKg, setWeightKg] = useState<number | null>(defaultWeightKg);
  const [repsText, setRepsText] = useState(defaultReps);
  const [intensityText, setIntensityText] = useState('');

  const [plateWeightText, setPlateWeightText] = useState(defaultWeight);
  const [plateWeightKg, setPlateWeightKg] = useState<number | null>(defaultWeightKg);
  const [selectedBar, setSelectedBar] = useState<number>(defaultBar);
  const [lastUnit, setLastUnit] = useState(unit);
  if (lastUnit !== unit) {
    const nextKit = ops.kit(db, unit);
    const nextExKit = linked ? ops.exerciseKit(db, unit, linked) : undefined;
    setLastUnit(unit);
    setSettingsKit(nextKit);
    setSelectedBar(nextExKit?.bar ?? nextKit.bar);
    if (weightKg != null) {
      setWeightText(fmtWeight(convert(weightKg, 'kg', unit)));
    } else {
      const parsedW = parse(weightText);
      if (parsedW != null) {
        const kgVal = convert(parsedW, lastUnit, 'kg');
        setWeightKg(kgVal);
        setWeightText(fmtWeight(convert(kgVal, 'kg', unit)));
      }
    }
    if (plateWeightKg != null) {
      setPlateWeightText(fmtWeight(convert(plateWeightKg, 'kg', unit)));
    } else {
      const parsedP = parse(plateWeightText);
      if (parsedP != null) {
        const kgVal = convert(parsedP, lastUnit, 'kg');
        setPlateWeightKg(kgVal);
        setPlateWeightText(fmtWeight(convert(kgVal, 'kg', unit)));
      }
    }
  }

  const commitWeight = (next: string) => {
    setWeightText(next);
    const parsedW = parse(next);
    setWeightKg(parsedW != null ? convert(parsedW, unit, 'kg') : null);
  };

  const commitPlateWeight = (next: string) => {
    setPlateWeightText(next);
    const parsedP = parse(next);
    setPlateWeightKg(parsedP != null ? convert(parsedP, unit, 'kg') : null);
  };

  const barChoices = useMemo(() => {
    const set = new Set<number>(kitOptions[unit].bars);
    set.add(settingsKit.bar);
    if (exerciseKit) set.add(exerciseKit.bar);
    set.add(selectedBar);
    return [...set].sort((a, b) => b - a);
  }, [unit, settingsKit.bar, exerciseKit, selectedBar]);

  const activeKit: Kit = useMemo(
    () => ({ bar: selectedBar, plates: settingsKit.plates }),
    [selectedBar, settingsKit.plates],
  );

  const calcKit: Kit | undefined = settingsKit.plates.length > 0 ? activeKit : undefined;

  const intensityState = useMemo(() => {
    if (!intensityText) return { rpe: null as number | null, error: null as string | null, clamped: false };
    const n = parse(intensityText);
    if (n == null || !Number.isFinite(n)) return { rpe: null, error: null, clamped: false };
    try {
      const rpe = parseIntensity(n, intensityScale);
      return { rpe, error: null, clamped: rpe < 5 };
    } catch (e) {
      return { rpe: null, error: (e as Error).message, clamped: false };
    }
  }, [intensityText, intensityScale]);

  const enteredWeight = parse(weightText) ?? 0;
  const enteredReps = Math.round(parse(repsText) ?? 0);
  const oneRm = useMemo(() => {
    if (!(enteredWeight > 0 && enteredReps >= 1)) return 0;
    return estimate1rm(enteredWeight, enteredReps, { formula, rpe: intensityState.rpe });
  }, [enteredWeight, enteredReps, formula, intensityState.rpe]);

  const backoffs = useMemo(
    () => (enteredWeight > 0 ? backoffWeights(enteredWeight, [5, 10, 15], calcKit) : []),
    [enteredWeight, calcKit],
  );

  const percentages = useMemo(() => percentTable(oneRm, calcKit), [oneRm, calcKit]);
  const grid = useMemo(
    () => rpeGrid(oneRm, [...REP_ROWS], [...RPE_COLUMNS], calcKit, formula),
    [oneRm, calcKit, formula],
  );

  const plateStep = useMemo(() => quickStep('weight', unit, activeKit), [unit, activeKit]);
  const plateTarget = parse(plateWeightText) ?? 0;
  const loaded = useMemo(() => loadPlates(plateTarget, activeKit), [plateTarget, activeKit]);
  const plateGroups = useMemo(() => (loaded ? groupPlates(loaded.side) : []), [loaded]);
  const mismatch = loaded ? plateTarget > 0 && Math.abs(loaded.weight - plateTarget) > 0.001 : false;

  const openInPlateLoader = (target: number) => {
    if (alerts().haptics) void Haptics.selectionAsync();
    commitPlateWeight(fmtWeight(target));
    setTab('plates');
  };

  const stepPlateTarget = (delta: number) => {
    if (alerts().haptics) void Haptics.selectionAsync();
    const next = Math.max(0, Math.round((plateTarget + delta) * 100) / 100);
    commitPlateWeight(fmtWeight(next));
  };

  const formulaInfo = formulas.find((f) => f.key === formula)!;

  return (
    <Page title="Calculators">
      <View accessibilityRole="radiogroup" accessibilityLabel="Calculator mode" style={[styles.chips, { marginTop: space.m }]}>
        <Chip label="1RM & Loads" selected={tab === 'onerm'} onPress={() => setTab('onerm')} />
        <Chip label="Plate Loader" selected={tab === 'plates'} onPress={() => setTab('plates')} />
      </View>

      {tab === 'onerm' ? (
        <>
          <Section title="Lift input" aside={linked ? linked.name : undefined}>
            <View style={styles.inputRow}>
              <KeypadField
                label="Weight"
                title="Weight"
                unit={unit}
                text={weightText}
                decimal
                onCommit={commitWeight}
              />
              <KeypadField
                label="Reps"
                title="Reps"
                text={repsText}
                decimal={false}
                onCommit={setRepsText}
              />
              <KeypadField
                label={scaleLabel}
                title={scaleLabel}
                text={intensityText}
                placeholder="–"
                decimal
                optional
                onCommit={setIntensityText}
              />
            </View>

            {intensityText !== '' && (
              <Tap
                accessibilityLabel={`Clear ${scaleLabel}`}
                onPress={() => setIntensityText('')}
                style={[styles.clearLink]}
              >
                <Txt variant="small" tone="muted">Clear {scaleLabel}</Txt>
              </Tap>
            )}

            {intensityState.error && (
              <Txt variant="small" tone="warning" accessibilityLiveRegion="polite" style={{ marginTop: space.s }}>
                {intensityState.error}
              </Txt>
            )}
            {!intensityState.error && intensityState.clamped && (
              <Txt variant="small" tone="muted" style={{ marginTop: space.s }}>
                Clamped to {intensityScale === 'rir' ? 'RIR 5' : 'RPE 5'} for 1RM estimate.
              </Txt>
            )}

            <View style={{ marginTop: space.m }}>
              <Txt variant="caps" tone="muted">Formula</Txt>
              <View accessibilityRole="radiogroup" accessibilityLabel="1RM formula" style={[styles.chips, { marginTop: space.s }]}>
                {formulas.map((f) => (
                  <Chip key={f.key} label={f.label} selected={formula === f.key} onPress={() => setFormula(f.key)} />
                ))}
              </View>
            </View>
          </Section>

          <Section title="Estimated 1RM" aside={formulaInfo.label}>
            <View
              accessible
              accessibilityLabel={oneRm > 0 ? `Estimated 1RM, ${oneRm.toFixed(1)} ${unit}` : 'Estimated 1RM, not calculated'}
            >
              <Txt variant="display" tone={oneRm > 0 ? 'text' : 'faint'}>
                {oneRm > 0 ? `${oneRm.toFixed(1)} ${unit}` : '–'}
              </Txt>
              <Txt variant="small" tone="muted" style={{ marginTop: space.xs }}>
                {oneRm > 0
                  ? `${formulaInfo.equation}${intensityState.rpe != null ? ` · adjusted for ${scaleLabel} ${intensityText}` : ''}`
                  : 'Enter weight and reps to estimate.'}
              </Txt>
            </View>

            {backoffs.length > 0 && oneRm > 0 && (
              <View style={[styles.backoffWrap, { borderColor: c.line }]}>
                <View style={styles.subHead}>
                  <Txt variant="caps" tone="muted">Back-off sets</Txt>
                  <Txt variant="small" tone="muted">
                    {Math.abs(oneRm - enteredWeight) < 0.05 ? 'from 1RM' : `from ${fmtWeight(enteredWeight)} ${unit}`}
                  </Txt>
                </View>
                <View style={styles.backoffRow}>
                  {backoffs.map((b) => (
                    <Tap
                      key={b.dropPct}
                      onPress={() => openInPlateLoader(b.weight)}
                      accessibilityLabel={`Minus ${b.dropPct} percent, ${fmtWeight(b.weight)} ${unit}${b.plates?.length ? `, plates per side ${b.plates.join(', ')}` : ''}`}
                      accessibilityHint="Loads this weight in Plate Loader"
                      style={[styles.backoffTile, { backgroundColor: c.raised }]}
                    >
                      <Txt variant="caps" tone="muted">−{b.dropPct}%</Txt>
                      <Txt variant="value" numberOfLines={1} adjustsFontSizeToFit style={{ marginTop: space.xs }}>
                        {fmtWeight(b.weight)}
                        <Txt variant="small" tone="muted"> {unit}</Txt>
                      </Txt>
                      {b.plates && (
                        <Txt variant="small" tone="muted" numberOfLines={1} style={{ marginTop: 2 }}>
                          {b.plates.length ? b.plates.join('·') : 'Bar'}
                        </Txt>
                      )}
                    </Tap>
                  ))}
                </View>
              </View>
            )}
          </Section>

          {percentages.length > 0 && (
            <Section title="% of 1RM" aside={`${fmtWeight(activeKit.bar)} ${unit} bar`}>
              {percentages.map((row) => {
                const platesText =
                  row.plates == null ? '' : row.plates.length ? row.plates.join(' · ') : 'Bar only';
                return (
                  <Tap
                    key={row.pct}
                    onPress={() => openInPlateLoader(row.weight)}
                    accessibilityLabel={`${row.pct} percent, about ${row.reps} ${row.reps === 1 ? 'rep' : 'reps'}, ${fmtWeight(row.weight)} ${unit}${platesText ? `, per side ${platesText}` : ''}`}
                    accessibilityHint="Loads this weight in Plate Loader"
                    style={[styles.pctRow, { borderColor: c.line }]}
                  >
                    <View style={styles.pctLeft}>
                      <Txt variant="label" style={{ width: 48 }}>{row.pct}%</Txt>
                      <Txt variant="meta" tone="muted">~{row.reps} {row.reps === 1 ? 'rep' : 'reps'}</Txt>
                    </View>
                    <View style={styles.pctRight}>
                      <Txt variant="label">{fmtWeight(row.weight)} {unit}</Txt>
                      {platesText !== '' && (
                        <Txt variant="small" tone="muted" numberOfLines={1}>
                          {platesText}
                        </Txt>
                      )}
                    </View>
                    <Icon of={CaretRightIcon} size="s" tone="faint" />
                  </Tap>
                );
              })}
              <Txt variant="small" tone="muted" style={{ marginTop: space.s }}>
                Tap any load to inspect its barbell stack.
              </Txt>
            </Section>
          )}

          {grid.length > 0 && (
            <Section title={intensityScale === 'rir' ? 'RIR load table' : 'RPE load table'} aside={unit}>
              <View style={styles.gridHeader} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                <Txt variant="caps" tone="muted" style={styles.gridRepCol}>Reps</Txt>
                {RPE_COLUMNS.map((rpe) => (
                  <Txt key={rpe} variant="caps" tone="muted" style={styles.gridCell}>
                    {intensityScale === 'rir' ? `RIR ${rpeToRir(rpe)}` : `RPE ${rpe}`}
                  </Txt>
                ))}
              </View>
              {grid.map((row) => {
                const spoken = `${row.reps} ${row.reps === 1 ? 'rep' : 'reps'}: ${row.loads
                  .map(
                    (cell) =>
                      `${intensityScale === 'rir' ? `RIR ${rpeToRir(cell.rpe)}` : `RPE ${cell.rpe}`} ${fmtWeight(cell.weight)} ${unit}`,
                  )
                  .join(', ')}`;
                return (
                  <View
                    key={row.reps}
                    accessible
                    accessibilityLabel={spoken}
                    style={[styles.gridRow, { borderColor: c.line }]}
                  >
                    <Txt variant="label" tone="muted" style={styles.gridRepCol}>{row.reps}</Txt>
                    {row.loads.map((cell) => (
                      <Txt key={cell.rpe} variant="meta" style={styles.gridCell} numberOfLines={1} adjustsFontSizeToFit>
                        {fmtWeight(cell.weight)}
                      </Txt>
                    ))}
                  </View>
                );
              })}
              <Txt variant="small" tone="muted" style={{ marginTop: space.s }}>
                {calcKit
                  ? `Snapped to nearest loadable weight on a ${fmtWeight(activeKit.bar)} ${unit} bar using Settings plates.`
                  : `Rounded to nearest 0.5 ${unit}.`}
              </Txt>
            </Section>
          )}
        </>
      ) : (
        <>
          <Section title="Target weight" aside={linked ? linked.name : undefined}>
            <View style={styles.stepperRow}>
              <Tap
                accessibilityLabel={`Decrease target weight by ${fmtWeight(plateStep)} ${unit}`}
                onPress={() => stepPlateTarget(-plateStep)}
                style={[styles.stepPill, { backgroundColor: c.raised, borderColor: c.line }]}
              >
                <Icon of={MinusIcon} size="s" />
                <Txt variant="label">{fmtWeight(plateStep)}</Txt>
              </Tap>

              <KeypadField
                label="Target"
                title="Target weight"
                unit={unit}
                text={plateWeightText}
                decimal
                onCommit={commitPlateWeight}
                style={styles.stepperField}
              />

              <Tap
                accessibilityLabel={`Increase target weight by ${fmtWeight(plateStep)} ${unit}`}
                onPress={() => stepPlateTarget(plateStep)}
                style={[styles.stepPill, { backgroundColor: c.raised, borderColor: c.line }]}
              >
                <Icon of={PlusIcon} size="s" />
                <Txt variant="label">{fmtWeight(plateStep)}</Txt>
              </Tap>
            </View>

            <View style={{ marginTop: space.l }}>
              <Txt variant="caps" tone="muted">Bar · {unit}</Txt>
              <View accessibilityRole="radiogroup" accessibilityLabel={`Bar weight in ${unit}`} style={[styles.chips, { marginTop: space.s }]}>
                {barChoices.map((b) => (
                  <Chip
                    key={b}
                    label={`${fmtWeight(b)} ${unit}`}
                    selected={selectedBar === b}
                    onPress={() => {
                      if (alerts().haptics) void Haptics.selectionAsync();
                      setSelectedBar(b);
                    }}
                  />
                ))}
              </View>
            </View>
          </Section>

          <Section
            title="Barbell stack"
            aside={loaded ? `${fmtWeight(loaded.weight)} ${unit}` : undefined}
          >
            <PlateVisual
              bar={activeKit.bar}
              plates={loaded?.side ?? []}
              unit={unit}
              loadedWeight={loaded?.weight}
              targetWeight={plateTarget}
            />

            {!loaded ? (
              <Txt variant="meta" tone="warning" style={{ marginTop: space.m }}>
                Target weight exceeds maximum loadable plate stack.
              </Txt>
            ) : (
              <>
                <View style={[styles.readoutRow, { borderColor: c.line }]}>
                  <View
                    style={styles.readoutCol}
                    accessible
                    accessibilityLabel={`Loaded total, ${fmtWeight(loaded.weight)} ${unit}`}
                  >
                    <Txt variant="caps" tone="muted">Total</Txt>
                    <Txt variant="value" style={{ marginTop: space.xs }}>
                      {fmtWeight(loaded.weight)}
                      <Txt variant="small" tone="muted"> {unit}</Txt>
                    </Txt>
                  </View>
                  <View
                    style={styles.readoutCol}
                    accessible
                    accessibilityLabel={`Bar weight, ${fmtWeight(activeKit.bar)} ${unit}`}
                  >
                    <Txt variant="caps" tone="muted">Bar</Txt>
                    <Txt variant="value" style={{ marginTop: space.xs }}>
                      {fmtWeight(activeKit.bar)}
                      <Txt variant="small" tone="muted"> {unit}</Txt>
                    </Txt>
                  </View>
                  <View
                    style={styles.readoutCol}
                    accessible
                    accessibilityLabel={`Per side, ${fmtWeight(Math.max(0, (loaded.weight - activeKit.bar) / 2))} ${unit}`}
                  >
                    <Txt variant="caps" tone="muted">Each side</Txt>
                    <Txt variant="value" style={{ marginTop: space.xs }}>
                      {fmtWeight(Math.max(0, (loaded.weight - activeKit.bar) / 2))}
                      <Txt variant="small" tone="muted"> {unit}</Txt>
                    </Txt>
                  </View>
                </View>

                {plateGroups.length > 0 && (
                  <View style={[styles.plateBreakdown, { backgroundColor: c.raised }]}>
                    <Txt variant="caps" tone="muted">Per side</Txt>
                    <Txt variant="label" style={{ marginTop: space.xs }}>
                      {plateGroups.map((g) => `${g.count} × ${fmtWeight(g.weight)} ${unit}`).join('  ·  ')}
                    </Txt>
                  </View>
                )}

                {mismatch && (
                  <View style={[styles.notice, { backgroundColor: c.raised, borderColor: c.line }]}>
                    <View style={{ flex: 1 }}>
                      <Txt variant="meta" tone="warning">
                        Nearest loadable: {fmtWeight(loaded.weight)} {unit}
                      </Txt>
                      <Txt variant="small" tone="muted" style={{ marginTop: 2 }}>
                        {loaded.weight > plateTarget ? '+' : '−'}
                        {fmtWeight(Math.abs(loaded.weight - plateTarget))} {unit} from {fmtWeight(plateTarget)} {unit} target
                      </Txt>
                    </View>
                    <Tap
                      onPress={() => setPlateWeightText(fmtWeight(loaded.weight))}
                      accessibilityLabel={`Snap target to ${fmtWeight(loaded.weight)} ${unit}`}
                      style={[styles.snapPill, { backgroundColor: c.surface, borderColor: c.line }]}
                    >
                      <Txt variant="small" style={{ fontWeight: '700' }}>Snap</Txt>
                    </Tap>
                  </View>
                )}
              </>
            )}

            <Tap
              onPress={() => router.push('/settings')}
              accessibilityLabel="Configure available plates in Settings"
              style={[styles.settingsHint, { borderColor: c.line }]}
            >
              <Txt variant="small" tone="muted" style={{ flex: 1 }}>
                {activeKit.plates.length
                  ? `Settings plates: ${activeKit.plates.map(fmtWeight).join(', ')} ${unit}`
                  : 'No plates enabled in Settings'}
              </Txt>
              <Txt variant="small" style={{ fontWeight: '700' }}>Edit</Txt>
            </Tap>
          </Section>
        </>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
  inputRow: { flexDirection: 'row', gap: space.s },
  fieldCard: {
    flex: 1,
    minWidth: 0,
    minHeight: 68,
    borderRadius: radius.m,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    justifyContent: 'center',
  },
  fieldValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: space.xs,
    marginTop: space.xs,
  },
  clearLink: { alignSelf: 'flex-end', minHeight: touch.min, paddingHorizontal: space.s },
  backoffWrap: {
    marginTop: space.l,
    paddingTop: space.m,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  subHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginBottom: space.s,
  },
  backoffRow: { flexDirection: 'row', gap: space.s },
  backoffTile: {
    flex: 1,
    minWidth: 0,
    borderRadius: radius.m,
    paddingHorizontal: space.m,
    paddingVertical: space.m,
  },
  pctRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    paddingVertical: space.m,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  pctLeft: { flexDirection: 'row', alignItems: 'baseline', flex: 1, minWidth: 0 },
  pctRight: { alignItems: 'flex-end', maxWidth: '48%' },
  gridHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: space.s,
  },
  gridRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: space.s + 2,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  gridRepCol: { width: 44 },
  gridCell: { flex: 1, textAlign: 'right' },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: space.s,
  },
  stepPill: {
    minWidth: 68,
    paddingHorizontal: space.m,
    borderRadius: radius.m,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
  },
  stepperField: { flex: 1 },
  readoutRow: {
    flexDirection: 'row',
    gap: space.m,
    marginTop: space.l,
    paddingTop: space.m,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  readoutCol: { flex: 1, minWidth: 0 },
  plateBreakdown: {
    borderRadius: radius.m,
    padding: space.m,
    marginTop: space.m,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    borderRadius: radius.m,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.m,
    marginTop: space.m,
  },
  snapPill: {
    minHeight: touch.min,
    paddingHorizontal: space.m,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
  },
  settingsHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    marginTop: space.m,
    paddingTop: space.m,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
