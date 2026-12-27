import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';
import { router, useFocusEffect } from 'expo-router';
import { type Ref, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, type TextProps, BackHandler, Platform, Image, Keyboard, KeyboardAvoidingView, ScrollView, StyleSheet, TextInput, useWindowDimensions, Vibration, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { Easing, Extrapolation, interpolate, interpolateColor, Keyframe, LayoutAnimationConfig, ReduceMotion, type SharedValue, useAnimatedReaction, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { ArrowDownIcon } from 'phosphor-react-native/src/icons/ArrowDown';
import { ArrowUpIcon } from 'phosphor-react-native/src/icons/ArrowUp';
import { CaretDownIcon } from 'phosphor-react-native/src/icons/CaretDown';
import { CaretLeftIcon } from 'phosphor-react-native/src/icons/CaretLeft';
import { CaretRightIcon } from 'phosphor-react-native/src/icons/CaretRight';
import { CheckIcon } from 'phosphor-react-native/src/icons/Check';
import { CopyIcon } from 'phosphor-react-native/src/icons/Copy';
import { DotsThreeVerticalIcon } from 'phosphor-react-native/src/icons/DotsThreeVertical';
import { PencilSimpleIcon } from 'phosphor-react-native/src/icons/PencilSimple';
import { PlusIcon } from 'phosphor-react-native/src/icons/Plus';
import { TrashIcon } from 'phosphor-react-native/src/icons/Trash';
import { XIcon } from 'phosphor-react-native/src/icons/X';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Mode, Role, SetFields, SetType } from '@/data/queries';
import { addDays, advance, convert, digitClock, localDate, digitSeconds, intervalPhases, modes, optionalFields, pace, phaseAt, phaseEnds, shownFields, supersetBlocks, timeDigits, unusual, type OptionalField } from '@/domain/rules';
import * as measures from '@/domain/measurements';
import { equipment, loadPlates, type Kit } from '@/domain/plates';
import * as ops from '@/domain/workouts';
import { backup } from '@/platform/data';
import { syncHealth } from '@/platform/health';
import { db, readSetting } from '@/platform/db';
import { alerts, scheduleTimer, VIBRATION, type Timer } from '@/platform/notifications';

import { bodyweight } from '../../assets/catalog/bodyweight';
import { catalog } from '../../assets/catalog/exercises';
import { images } from '../../assets/catalog/images';
import { MusclesWorked, Tiles } from './detail';
import { dayLabel, parseDate, Row, useNow } from './home';
import { parse, type Draft } from './draft';
import { Keypad, styles as sheet } from './keypad';
import { EASE_OUT, EASE_SHEET, ENTER_DOCK, ENTER_EXPAND, EXIT_COLLAPSE, EXIT_DOCK, hapticMedium, hapticSelection, hapticSuccess, LAYOUT_ROW, project, rubberband } from './motion';
import { BottomSheet, CLOSE_MS, OPEN_MS } from './sheet';
import { clock, describeSet, Digits, Icon, inUnit, noteInput, radius, space, Tap, touch, Txt, type, useColors, usePrototype } from './theme';

type LoggedSet = SetFields & { id: string };
export type Field = 'weight' | 'reps' | 'duration' | 'distance' | 'recovery' | 'rounds' | 'targetRpe' | 'rpe' | 'rest';
type Editable = Field | 'bodyWeight' | 'bar';
type Edit = Draft & { set: string; title: string; field: Editable; error?: string };

export const decimals: Editable[] = ['weight', 'distance', 'targetRpe', 'rpe', 'bodyWeight', 'bar'];
export const timeFields: Editable[] = ['duration', 'recovery', 'rest'];
export const entered = (field: Field, text: string) => (timeFields.includes(field) ? digitSeconds(text) : parse(text));
export const fieldText = (field: Field, value: number | null | undefined) => (value == null ? '' : timeFields.includes(field) ? clock(value) : String(value));
export const typed = (field: Field, text: string) => (timeFields.includes(field) ? fieldText(field, digitSeconds(text)) : text);
const attempt = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
};

export const modeFields: Record<Mode, [Field, string][]> = {
  reps: [['weight', 'kg'], ['reps', 'reps']],
  duration: [['weight', 'kg'], ['duration', '']],
  distance: [['distance', 'km'], ['duration', '']],
  interval: [['duration', 'on'], ['recovery', 'off'], ['rounds', '×']],
  check: [],
};

export const modeNames: Record<Mode, string> = { reps: 'Weight × reps', duration: 'Duration', distance: 'Distance', interval: 'Intervals', check: 'Mark complete' };

const muscles = [...new Set(Object.values(catalog).flatMap((e) => [...e.primary, ...e.secondary]))].sort();
const nextRole = { none: 'primary', primary: 'secondary', secondary: 'none' } as const;

export const nextType: Record<SetType, SetType> = { normal: 'warm-up', 'warm-up': 'drop', drop: 'normal' };

type WorkoutProps = { id: string; hidden: boolean; onMinimise: () => void; onExit: () => void };

function Ink({ fill, at, from, to, variant = 'body', style, ...props }: TextProps & { fill: SharedValue<number>; at: number; from: string; to: string; variant?: keyof typeof type }) {
  const color = useAnimatedStyle(() => ({ color: interpolateColor(fill.get(), [Math.max(0, at - 0.15), Math.min(1, at + 0.15)], [from, to]) }));
  return <Animated.Text {...props} style={[type[variant], style, color]} />;
}

function Clock({ since, sets }: { since: number; sets: string }) {
  const text = clock((useNow() - since) / 1000);
  return (
    <View accessible accessibilityLabel={text + sets} style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: space.xs }}>
      <Digits text={text} variant="meta" color={useColors().muted} accessible={false} />
      <Txt variant="meta" tone="muted">{sets}</Txt>
    </View>
  );
}

// Counts returns to the app, for rerunning visuals Android dropped while backgrounded.
function useResumes() {
  const [resumes, setResumes] = useState(0);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => state === 'active' && setResumes((n) => n + 1));
    return () => sub.remove();
  }, []);
  return resumes;
}

function TimerCard({ timer, onChange, onEdit }: { timer: Timer; onChange: (timer: Timer | null) => void; onEdit?: (seconds: number) => void }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const { fontScale } = useWindowDimensions();
  const elapsed = Math.max(0, useNow() - timer.startedAt) / 1000;
  const phase = phaseAt(timer.phases, elapsed);
  const player = useAudioPlayer(require('../../assets/timer.wav'));
  const { ended, since } = phaseEnds(timer.phases, elapsed);
  const seen = useRef(ended);
  const progress = useSharedValue(1);
  const donePulse = useSharedValue(1);
  const phaseKey = phase ? `${timer.startedAt}:${phase.index}:${phase.seconds}` : '';
  const phaseRemaining = phase ? Math.max(0, phase.remaining) : 0;
  const phaseTotal = phase ? Math.max(1, phase.seconds) : 1;
  const isDone = !!phase && phase.remaining <= 0;

  useEffect(() => void setAudioModeAsync({ playsInSilentMode: false, interruptionMode: 'mixWithOthers' }), []);
  useEffect(() => {
    if (ended > seen.current && since < 2 && AppState.currentState === 'active') {
      const { sound, haptics } = alerts();
      if (sound) {
        player.pause();
        player.seekTo(0);
        player.play();
      }
      if (haptics) Vibration.vibrate(Platform.OS === 'ios' ? [0, 450] : VIBRATION);
    }
    seen.current = ended;
  }, [ended, since, player]);

  // Smooth continuous UI-thread countdown bar — zero JS frames between second ticks.
  useEffect(() => {
    if (!phaseKey) return;
    const frac = Math.max(0, Math.min(1, phaseRemaining / phaseTotal));
    progress.set(frac);
    if (phaseRemaining > 0) {
      progress.set(withTiming(0, { duration: phaseRemaining * 1000, easing: Easing.linear }));
    }
    // Intentionally sync only when the phase starts or its total length changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phaseKey, progress]);

  useEffect(() => {
    if (isDone && !reduced) {
      donePulse.set(withRepeat(withSequence(withTiming(0.82, { duration: 420, easing: EASE_OUT }), withTiming(1, { duration: 420, easing: EASE_OUT })), -1, true));
    } else {
      donePulse.set(withTiming(1, { duration: 160, easing: EASE_OUT }));
    }
  }, [isDone, reduced, donePulse]);

  const barStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: progress.get() }],
  }));
  const cardPulseStyle = useAnimatedStyle(() => ({ opacity: donePulse.get() }));

  if (!phase || phase.remaining <= -3) return null;
  return (
    <Animated.View
      entering={ENTER_DOCK}
      exiting={EXIT_DOCK}
      style={[styles.rest, { backgroundColor: c.text }, cardPulseStyle]}
    >
      <View>
        <Txt variant="caps" accessibilityLiveRegion="polite" style={{ color: c.bg, opacity: 0.6 }}>{phase.remaining > 0 ? phase.label : `${phase.label} done`}</Txt>
        {onEdit ? (
          <Tap accessibilityLabel={`${clock(phase.remaining)} left. Edit ${phase.label.toLowerCase()} length`} onPress={() => onEdit(phase.seconds)}>
            <Digits text={clock(phase.remaining)} variant="display" color={c.bg} down accessible={false} />
          </Tap>
        ) : (
          <Digits text={clock(phase.remaining)} variant="display" color={c.bg} down />
        )}
      </View>
      <Txt variant="small" style={{ flexGrow: 1, flexBasis: 80, color: c.bg, opacity: 0.6 }}>
        of {clock(phase.seconds)}{timer.phases.length > 1 ? ` · ${phase.index + 1}/${timer.phases.length}` : ''}{'\n'}{timer.exercise}
      </Txt>
      <View style={[styles.pills, fontScale > 1.3 && { flexBasis: '100%' }]}>
        <Tap accessibilityLabel={`Extend ${phase.label.toLowerCase()} by 30 seconds`} onPress={() => onChange({ ...timer, phases: timer.phases.map((p, i) => (i === phase.index ? { ...p, seconds: p.seconds + 30 + Math.max(0, -phase.remaining) } : p)) })} style={[styles.pill, { borderColor: c.bg }]}>
          <Txt variant="label" style={{ color: c.bg }}>+30s</Txt>
        </Tap>
        <Tap accessibilityLabel="Stop timer" onPress={() => onChange(null)} style={[styles.pill, { borderColor: c.bg }]}>
          <Txt variant="label" style={{ color: c.bg }}>Skip</Txt>
        </Tap>
      </View>
      <View pointerEvents="none" style={[styles.restTrack, { backgroundColor: `${c.bg}24` }]}>
        <Animated.View style={[styles.restFill, { backgroundColor: c.bg }, barStyle]} />
      </View>
    </Animated.View>
  );
}

export function Workout({ id, hidden, onMinimise, onExit }: WorkoutProps) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const scroll = useRef<ScrollView>(null);
  const { height: windowHeight, width: windowWidth, fontScale } = useWindowDimensions();
  const [dockHeight, setDockHeight] = useState(0);
  const [sheetHeight, setSheetHeight] = useState(0);
  const offset = useRef(0);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [shown, setShown] = useState(edit);
  if (edit && edit !== shown) setShown(edit);
  const [workout, setWorkout] = useState(() => ops.getWorkout(db, id));
  const run = (op: () => unknown) => {
    clearTimeout(advancing.current);
    op();
    setWorkout(ops.getWorkout(db, id));
  };
  const [visit, setVisit] = useState(0);
  const reload = useCallback(() => {
    setWorkout(ops.getWorkout(db, id));
    setVisit((v) => v + 1);
  }, [id]);
  useFocusEffect(reload);
  const { units } = usePrototype();
  const exercises = supersetBlocks(workout.exercises).flat().map((e) => ({ ...e, sets: e.sets.map((s) => ({ ...inUnit(s, units), pace: s.distance && s.duration ? pace(s.duration, s.distance, s.distanceUnit, units.distance) : null })) }));
  const [open, setOpen] = useState<string | null>(exercises[0]?.id ?? null);
  const advancing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [arrived, setArrived] = useState<string | null>(null);
  const show = (exercise: string | null) => {
    clearTimeout(advancing.current);
    setOpen(exercise);
    setEdit(null);
    setMenu(null);
    setNotingAll(null);
    setNotingThis(null);
  };
  const reduce = useReducedMotion();
  const startedAt = Date.parse(workout.startedAt);
  const [timer, setTimer] = useState<Timer | null>(() => {
    const saved: Timer | null = JSON.parse(readSetting('timer') || 'null');
    return saved?.workout === id ? saved : null;
  });
  const [adding, setAdding] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<ops.DeletedSet | null>(null);
  const [howTo, setHowTo] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const [swapping, setSwapping] = useState<string | null>(null);
  const [notingAll, setNotingAll] = useState<string | null>(null);
  const [notingThis, setNotingThis] = useState<string | null>(null);
  const notes = useRef<Record<string, TextInput | null>>({});
  const [options, setOptions] = useState<{ id: string; exerciseId: string; name: string; guide: boolean; open: boolean } | null>(null);
  const [flagged, setFlagged] = useState<string[]>([]);
  const placed = useRef<{ y: number; height: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const nameInput = useRef<TextInput>(null);
  const named = useRef('');
  const finished = !!workout.finishedAt;
  const exit = () => {
    ops.closeWorkout(db, id);
    onExit();
  };
  const close = finished ? exit : onMinimise;
  const openName = exercises.find((x) => x.id === open)?.name;
  const recent = openName ? ops.history(db, openName, 5, workout) : [];
  const previous = recent[0];
  const usual = recent.map((w) => w.exercises.flatMap((x) => x.sets));
  const up = openName ? ops.suggest(db, openName, workout) : [];

  useEffect(() => {
    if (finished) return;
    scheduleTimer(timer);
    const sub = AppState.addEventListener('change', (state) => state === 'active' && scheduleTimer(timer, false));
    return () => sub.remove();
  }, [timer, finished]);
  // Animate transform.translateY instead of layout `bottom` so keypad slides never trigger Yoga layout passes.
  const dockBase = insets.bottom + space.m;
  const dockShift = edit ? -Math.max(0, sheetHeight + space.s - dockBase) : 0;
  const dockMs = edit ? OPEN_MS : CLOSE_MS;
  const dockY = useSharedValue(0);
  // Android drops a dock move made in the background (the keypad closes on leaving the app), so rerun it on return.
  const resumes = useResumes();
  useEffect(() => {
    dockY.set(reduce ? dockShift : withTiming(dockShift, { duration: dockMs, easing: edit ? EASE_SHEET : EASE_OUT }));
  }, [dockShift, dockMs, edit, reduce, resumes, dockY]);
  const dockStyle = useAnimatedStyle(() => ({ transform: [{ translateY: dockY.get() }] }));

  useEffect(() => {
    if (hidden) return;
    const sub = Keyboard.addListener('keyboardDidShow', ({ endCoordinates }) =>
      TextInput.State.currentlyFocusedInput()?.measureInWindow((_x, y, _w, h) => {
        const over = y + h + space.m - endCoordinates.screenY;
        if (over > 0) requestAnimationFrame(() => scroll.current?.scrollTo({ y: offset.current + over }));
      }),
    );
    return () => sub.remove();
  }, [hidden]);

  useFocusEffect(
    useCallback(() => {
      if (hidden) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (renaming) nameInput.current?.blur();
        else if (edit) setEdit(null);
        else close();
        return true;
      });
      return () => sub.remove();
    }, [hidden, edit, renaming, close]),
  );

  const startTimer = (exercise: string, phases: Timer['phases'], set?: string) => setTimer(() => ({ workout: id, exercise, startedAt: Date.now(), phases, set }));
  // Retime a rest that was running when its set's rest field opened, once typing there ends, so keystrokes in between don't end it.
  const retime = useRef<{ set: string; live: boolean; typed: boolean } | null>(null);
  useEffect(() => {
    const was = retime.current;
    if (was && edit?.field === 'rest' && edit.set === was.set) {
      was.typed ||= !edit.fresh;
      return;
    }
    retime.current = edit?.field === 'rest' && timer?.set === edit.set ? { set: edit.set, live: (phaseAt(timer.phases, (Date.now() - timer.startedAt) / 1000)?.remaining ?? 0) > 0, typed: false } : null;
    if (!was?.live || !was.typed || timer?.set !== was.set) return;
    const exercise = exercises.find((x) => x.sets.some((s) => s.id === was.set));
    const set = exercise?.sets.find((s) => s.id === was.set);
    if (!exercise || !set) return;
    const elapsed = (Date.now() - timer.startedAt) / 1000;
    const seconds = set.rest ?? exercise.rest;
    // Shortened below the time already rested while still running: end now, so the usual alert fires once. A rest that already ended stays ended.
    setTimer({ ...timer, phases: [{ ...timer.phases[0], seconds: phaseEnds(timer.phases, elapsed).ended ? seconds : Math.max(seconds, Math.ceil(elapsed)) }] });
  }, [edit, exercises, timer]);
  // Leaving the app mid-typing closes the keypad so the background countdown and end alert get the new length.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => state !== 'active' && retime.current?.typed && setEdit(null));
    return () => sub.remove();
  }, []);

  const all = exercises.flatMap((e) => e.sets);
  const allDone = all.length > 0 && all.every((s) => s.completed);
  const [cta, setCta] = useState<'wait' | 'show' | 'spent'>('wait');
  if (cta === 'wait' && allDone) setCta('show');
  if (cta === 'show' && !allDone) setCta('spent');
  const update = (set: string, patch: Partial<SetFields>) => run(() => ops.correctSet(db, set, patch));

  const [missing, setMissing] = useState<string | null>(null);
  const complete = (exercise: (typeof exercises)[number], set: LoggedSet) => {
    if (!set.completed && exercise.mode === 'reps' && !set.repsEntered) {
      setMissing(set.id);
      return AccessibilityInfo.announceForAccessibility(needReps);
    }
    update(set.id, { completed: !set.completed });
    const pr = !set.completed && ops.prSets(db, ops.getWorkout(db, id)).has(set.id);
    if (pr) AccessibilityInfo.announceForAccessibility('Personal record');
    if (!set.completed) {
      if (pr) hapticSuccess();
      else hapticMedium();
    }
    if (!set.completed && !finished) {
      startTimer(exercise.name, [{ label: 'Rest', seconds: set.rest ?? exercise.rest }], set.id);
      const to = advance(exercises.map((x) => ({ ...x, sets: x.sets.map((s) => (s.id === set.id ? { ...s, completed: true } : s)) })), exercise.id);
      if (to !== exercise.id) {
        advancing.current = setTimeout(() => {
          setArrived(to);
          show(to);
        }, 300);
      }
    }
  };
  useEffect(() => () => clearTimeout(advancing.current), [hidden]);
  const arrive = (y: number, height: number) => {
    setArrived(null);
    if (y < offset.current || y + Math.min(height, windowHeight / 3) > offset.current + windowHeight - dockHeight) scroll.current?.scrollTo({ y: y - space.m, animated: !reduce });
  };

  const [kgOn, setKgOn] = useState(() => measures.bodyWeight(db, workout.date));
  const [seen, setSeen] = useState({ hidden, date: workout.date });
  if (seen.hidden !== hidden || seen.date !== workout.date) {
    if (seen.hidden !== hidden) reload();
    setSeen({ hidden, date: workout.date });
    setKgOn(measures.bodyWeight(db, workout.date));
  }
  const bodyWeight = kgOn == null ? null : convert(kgOn, 'kg', units.weight);
  const prs = useMemo(() => ops.prSets(db, workout), [workout]);
  const startEdit = (title: string, set: LoggedSet, field: Exclude<Editable, 'bar'>) => {
    Keyboard.dismiss();
    clearTimeout(advancing.current);
    if (field === 'bodyWeight') return setEdit({ set: set.id, title: 'Body weight', field, text: String(bodyWeight ?? ''), fresh: true });
    setEdit({ set: set.id, title, field, text: timeFields.includes(field) ? timeDigits(set[field]) : String(set[field] ?? ''), fresh: true });
  };
  // Opens the running rest's set field prefilled with the timer's total, which +30s may have moved off the saved rest; the retime above applies it.
  const editRest = (seconds: number) => {
    const exercise = exercises.find((x) => x.sets.some((s) => s.id === timer?.set));
    const set = exercise?.sets.find((s) => s.id === timer?.set);
    if (exercise && set) startEdit(exercise.name, { ...set, rest: seconds }, 'rest');
  };
  const reveal = (bottom: number) => {
    const top = windowHeight - sheetHeight - space.s - dockHeight;
    if (bottom + space.m > top) scroll.current?.scrollTo({ y: offset.current + bottom + space.m - top });
  };
  const gone = useRef<string | null>(null);
  const removeSet = (set: string) => {
    if (gone.current === set) return;
    gone.current = set;
    run(() => setDeleted(ops.deleteSet(db, set)));
    AccessibilityInfo.announceForAccessibility('Set deleted');
    if (edit?.set === set) setEdit(null);
  };
  const undo = (set: ops.DeletedSet) => {
    if (gone.current !== set.id) return;
    gone.current = null;
    run(() => ops.restoreSet(db, set));
    setDeleted(null);
  };
  useEffect(() => {
    if (!deleted) return;
    let live = true;
    let id: ReturnType<typeof setTimeout> | undefined;
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
      if (live && !on) id = setTimeout(() => setDeleted(null), 4000);
    });
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [deleted]);

  const addExercise = (exerciseId: string, after?: string) => {
    let added = '';
    run(() => {
      added = ops.addExercise(db, id, exerciseId, after);
      ops.addSet(db, added);
    });
    show(added);
    setAdding(false);
  };

  const finish = () => {
    const unfinished = exercises.find((x) => x.sets.some((s) => !s.completed && !flagged.includes(s.id)));
    if (unfinished) {
      setFlagged(all.filter((s) => !s.completed).map((s) => s.id));
      AccessibilityInfo.announceForAccessibility(`${unfinished.name} has sets not completed. Tap Finish again to finish anyway.`);
      if (open === unfinished.id && placed.current) return arrive(placed.current.y, placed.current.height);
      setArrived(unfinished.id);
      return show(unfinished.id);
    }
    ops.finishWorkout(db, id);
    scheduleTimer(null);
    onExit();
    router.push({ pathname: '/check-in/[id]', params: { id } });
    backup();
    void syncHealth();
  };

  const discard = () => {
    if (finished) {
      ops.deleteWorkout(db, id);
      return onExit();
    }
    ops.discardWorkout(db, id);
    scheduleTimer(null);
    onExit();
  };
  const lastDay = workout.date >= localDate(new Date(), workout.timeZone);
  const move = (step: number) => run(() => ops.moveWorkout(db, id, addDays(workout.date, step)));

  const editing = edit && exercises.flatMap((e) => e.sets).find((s) => s.id === edit.set);

  // The title gets its own row when large text or a narrow screen would break the name mid-word.
  const large = fontScale > 1.3 || windowWidth / fontScale < 360;
  const heading = (
    <View style={large ? { flexBasis: '100%' } : { flex: 1 }}>
      {renaming ? (
        <TextInput
          ref={nameInput}
          autoFocus
          selectTextOnFocus
          defaultValue={workout.name}
          onFocus={() => { setEdit(null); named.current = workout.name; }}
          // Save each keystroke: Close can unmount the field before onEndEditing fires. Cleared reverts to the name it had.
          onChangeText={(name) => run(() => ops.renameWorkout(db, id, name.trim() ? name : named.current))}
          onEndEditing={() => setRenaming(false)}
          accessibilityLabel="Workout name"
          style={[type.title, styles.rename, { color: c.text, borderColor: c.line }]}
        />
      ) : (
        <View style={styles.titleRow}>
          <Txt variant="title" accessibilityRole="header" onPress={() => setRenaming(true)} style={{ flexShrink: 1 }}>{workout.name}</Txt>
          <Tap accessibilityLabel="Rename workout" onPress={() => setRenaming(true)} style={styles.pencil}>
            <Icon of={PencilSimpleIcon} tone="muted" />
          </Tap>
        </View>
      )}
      {finished ? (
        <View style={styles.date}>
          <Txt variant="meta" tone="muted">
            {dayLabel(parseDate(workout.date))} · {all.filter((s) => s.completed).length} of {all.length} set{all.length === 1 ? '' : 's'}
          </Txt>
          <Tap accessibilityLabel="Previous day" onPress={() => move(-1)} style={styles.step}>
            <Icon of={CaretLeftIcon} size="s" tone="muted" />
          </Tap>
          <Tap accessibilityLabel="Next day" disabled={lastDay} onPress={() => move(1)} style={[styles.step, lastDay && { opacity: 0.3 }]}>
            <Icon of={CaretRightIcon} size="s" tone="muted" />
          </Tap>
        </View>
      ) : (
        <Clock since={startedAt} sets={` · ${all.filter((s) => s.completed).length} of ${all.length} set${all.length === 1 ? '' : 's'}`} />
      )}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView
        ref={scroll}
        onScroll={(event) => (offset.current = event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={64}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: space.xl, paddingBottom: insets.bottom + space.xxl + dockHeight + (edit ? sheetHeight : 0) }}
      >
      <View style={[styles.header, large && { flexWrap: 'wrap', justifyContent: 'space-between' }]}>
        <Tap accessibilityLabel={finished ? 'Close workout' : 'Minimise workout'} onPress={close} style={[styles.minimise, { backgroundColor: c.surface }]}>
          <Icon of={CaretDownIcon} tone="muted" />
        </Tap>
        {!large && heading}
        <Tap onPress={finished ? exit : finish} style={[styles.finish, { backgroundColor: c.accent }]}>
          <Txt tone="onAccent" variant="label">{finished ? 'Done' : 'Finish'}</Txt>
        </Tap>
        {large && heading}
      </View>
      <TextInput
        defaultValue={workout.note ?? ''}
        onChangeText={(t) => ops.noteWorkout(db, id, t)}
        onFocus={() => setEdit(null)}
        placeholder="Workout note"
        placeholderTextColor={c.faint}
        accessibilityLabel="Workout note"
        multiline
        style={[noteInput, { marginTop: space.s, color: c.text, borderColor: c.line }]}
      />

      {exercises.map((exercise, e) => {
        const done = exercise.sets.filter((s) => s.completed).length;
        const partners = exercises.filter((x) => x.superset && x.superset === exercise.superset && x.id !== exercise.id).map((x) => x.name);
        const progress = `${modeNames[exercise.mode]} · ${done} / ${exercise.sets.length}${partners.length ? ` · superset with ${partners.join(', ')}` : ''}`;
        const next = exercises.slice(e + 1).find((x) => !x.superset || x.superset !== exercise.superset);
        const edge = (step: -1 | 1) => {
          const blocks = supersetBlocks(workout.exercises);
          const at = blocks.findIndex((b) => b.some((x) => x.id === exercise.id));
          return !blocks[at + step];
        };
        const last = previous?.exercises[0];
        const guide = exercise.source ? catalog[exercise.source] : undefined;
        const target = exercise.sets.find((s) => !s.completed);
        const kit = ops.exerciseKit(db, units.weight, exercise);
        const barEdit = edit?.field === 'bar' && edit.set === exercise.exerciseId ? edit : null;
        const phases = !target ? [] : exercise.mode === 'interval' ? intervalPhases(target) : exercise.mode === 'duration' && target.duration ? [{ label: 'Countdown', seconds: target.duration }] : [];
        if (open !== exercise.id) {
          return (
            <Tap key={exercise.id} onPress={() => { setArrived(exercise.id); show(exercise.id); }} style={[styles.card, styles.collapsed, { backgroundColor: c.surface }, exercise.superset && { borderLeftWidth: 3, borderLeftColor: c.faint }]}>
              <View style={{ flex: 1 }}>
                <Txt variant="heading">{exercise.name}</Txt>
                {!!exercise.exerciseNote && <Txt variant="meta" tone="muted" style={{ fontWeight: '500' }}>{exercise.exerciseNote}</Txt>}
                <Txt variant="meta" tone="muted">{progress}{done > 0 && done === exercise.sets.length ? ' ✓' : ''}</Txt>
              </View>
              <Icon of={CaretRightIcon} tone="faint" />
            </Tap>
          );
        }
        return (
          <View
            key={exercise.id}
            onLayout={(event) => {
              placed.current = event.nativeEvent.layout;
              if (arrived === exercise.id) arrive(event.nativeEvent.layout.y, event.nativeEvent.layout.height);
            }}
            style={[styles.card, { backgroundColor: c.surface }, exercise.superset && { borderLeftWidth: 3, borderLeftColor: c.faint }]}
          >
            <View style={styles.exerciseHead}>
              <Tap accessibilityLabel={`${exercise.name}, collapse`} onPress={() => show(null)} style={{ flex: 1, justifyContent: 'center' }}>
                <Txt variant="heading">{exercise.name}</Txt>
              </Tap>
              <Tap accessibilityLabel={`${exercise.name} options`} accessibilityState={{ expanded: options?.id === exercise.id && options.open }} onPress={() => { setMenu(exercise.id); setOptions({ id: exercise.id, exerciseId: exercise.exerciseId, name: exercise.name, guide: !!guide, open: true }); if (barEdit) setEdit(null); }} style={styles.menu}>
                <Icon of={DotsThreeVerticalIcon} />
              </Tap>
            </View>
            {menu !== exercise.id && (!!exercise.exerciseNote || !!exercise.note) && (
              <Tap accessibilityLabel={`${exercise.name} notes, ${[exercise.exerciseNote && `every workout: ${exercise.exerciseNote}`, exercise.note && `this workout: ${exercise.note}`].filter(Boolean).join(', ')}, options`} onPress={() => setMenu(exercise.id)} style={{ marginBottom: space.s }}>
                {[exercise.exerciseNote, exercise.note].map((note, i) => !!note && <Txt key={i} variant="meta" tone="muted" style={{ fontWeight: '500' }}>{note}</Txt>)}
              </Tap>
            )}
            {menu === exercise.id && (
              <Animated.View entering={ENTER_EXPAND} style={{ gap: space.s, marginBottom: space.s }}>
                <Txt variant="meta" tone="muted">{progress}</Txt>
                {exercise.mode === 'reps' && (
                  <Tap
                    accessibilityLabel={`${exercise.name} bar ${kit ? `${kit.bar} ${units.weight}` : 'none'}, change`}
                    accessibilityState={{ selected: !!barEdit }}
                    onPress={() => {
                      Keyboard.dismiss();
                      setEdit({ set: exercise.exerciseId, title: `${exercise.name} bar`, field: 'bar', text: exercise.bar == null ? '' : String(convert(exercise.bar, exercise.barUnit ?? 'kg', units.weight)), fresh: true });
                    }}
                    style={[styles.bar, { backgroundColor: c.raised }, barEdit && { borderWidth: 2, borderColor: c.text }]}
                  >
                    <Txt variant="label">Bar</Txt>
                    <Txt variant="meta" tone="muted">
                      {barEdit?.text ? `${barEdit.text} ${units.weight}` : kit ? `${kit.bar} ${units.weight}${exercise.bar == null ? ' · Settings' : ''}` : 'None'}
                    </Txt>
                  </Tap>
                )}
                {(!!exercise.exerciseNote || notingAll === exercise.id) && (
                  <ExerciseNote key={`${exercise.exerciseId}:${visit}`} exerciseId={exercise.exerciseId} name={exercise.name} note={exercise.exerciseNote} ref={(node) => { notes.current[`Note for every workout:${exercise.id}`] = node; }} onFocus={() => { setEdit(null); setNotingAll(exercise.id); }} save={run} />
                )}
                {(!!exercise.note || notingThis === exercise.id) && (
                  <NoteInput
                    note={exercise.note}
                    placeholder="Note for this workout"
                    label={`${exercise.name} note for this workout`}
                    ref={(node) => { notes.current[`Note for this workout:${exercise.id}`] = node; }}
                    onFocus={() => { setEdit(null); setNotingThis(exercise.id); }}
                    onChange={(t) => run(() => ops.noteExercise(db, exercise.id, t))}
                  />
                )}
                {swapping === exercise.id && (
                  <ExercisePicker
                    exclude={exercises.map((x) => x.exerciseId)}
                    mode={exercise.mode}
                    create={false}
                    onFocus={() => setEdit(null)}
                    onPick={(picked) => {
                      setSwapping(null);
                      run(() => ops.swapExercise(db, exercise.id, picked));
                    }}
                  />
                )}
                {copying === exercise.id && (
                  <Animated.View entering={ENTER_EXPAND}>
                    <NewExercise
                      from={exercise.exerciseId}
                      onFocus={() => setEdit(null)}
                      onCreate={(created) => {
                        setCopying(null);
                        addExercise(created, exercise.id);
                      }}
                    />
                  </Animated.View>
                )}
                {guide && howTo === exercise.id && (
                  <Animated.View entering={ENTER_EXPAND} style={{ gap: space.s }}>
                    <View style={{ flexDirection: 'row', gap: space.s }}>
                      {(images[exercise.source!] ?? []).map((image, i, all) => (
                        <Image key={i} source={image} accessibilityLabel={`${exercise.name}, picture ${i + 1} of ${all.length}`} style={[styles.picture, { backgroundColor: c.raised }]} />
                      ))}
                    </View>
                    {guide.equipment && <Txt variant="meta" tone="muted">Equipment · {guide.equipment}</Txt>}
                    {guide.instructions.map((step, i) => (
                      <Txt key={i} variant="meta">{i + 1}. {step}</Txt>
                    ))}
                  </Animated.View>
                )}
              </Animated.View>
            )}
            {exercise.sets.flatMap((set, s) => [
              deleted?.workoutExerciseId === exercise.id && deleted.position === s && <Undo key="undo" onUndo={() => undo(deleted)} />,
              <SetRow
                key={set.id}
                label={setLabel(exercise.sets, s)}
                n={s + 1}
                set={set}
                pr={prs.has(set.id)}
                prev={exercise.mode === 'check' || !last?.sets[s]?.completed ? undefined : last.sets[s]}
                next={up[s]}
                mode={exercise.mode}
                onDelete={() => removeSet(set.id)}
                onComplete={() => complete(exercise, set)}
                onChange={(patch) => update(set.id, patch)}
                editing={edit?.set === set.id ? edit : null}
                onEdit={(field) => (field ? startEdit(exercise.name, set, field) : setEdit(null))}
                onReveal={reveal}
                defaultRest={exercise.rest}
                bodyWeight={exercise.source && bodyweight.has(exercise.source) ? bodyWeight : undefined}
                kit={kit}
                usual={exercise.mode === 'reps' ? usual : undefined}
                flagged={flagged.includes(set.id) && !set.completed}
                missing={missing === set.id && !set.repsEntered}
              />,
            ])}
            {deleted?.workoutExerciseId === exercise.id && deleted.position >= exercise.sets.length && <Undo onUndo={() => undo(deleted)} />}
            <View style={styles.actions}>
              <Tap accessibilityLabel="Add set" onPress={() => run(() => ops.addSet(db, exercise.id))} style={[styles.action, styles.iconAction, { borderColor: c.line }]}>
                <Icon of={PlusIcon} size="s" tone="muted" />
                <Txt variant="label" tone="muted">Set</Txt>
              </Tap>
              {phases.length > 0 && !finished && (
                <Tap accessibilityLabel={`Start ${exercise.name} timer`} onPress={() => startTimer(exercise.name, phases)} style={[styles.action, { borderColor: c.line }]}>
                  <Txt variant="label" tone="muted">Timer</Txt>
                </Tap>
              )}
            </View>
            <View style={styles.actions}>
              {!edge(-1) && (
                <Tap accessibilityLabel={`Move ${exercise.name} up`} onPress={() => run(() => ops.moveExerciseBlock(db, exercise.id, -1))} style={[styles.action, { borderColor: c.line }]}>
                  <Icon of={ArrowUpIcon} size="s" tone="muted" />
                </Tap>
              )}
              {!edge(1) && (
                <Tap accessibilityLabel={`Move ${exercise.name} down`} onPress={() => run(() => ops.moveExerciseBlock(db, exercise.id, 1))} style={[styles.action, { borderColor: c.line }]}>
                  <Icon of={ArrowDownIcon} size="s" tone="muted" />
                </Tap>
              )}
              {next && (
                <Tap accessibilityLabel={`Superset with ${next.name}`} onPress={() => run(() => ops.linkSuperset(db, exercise.id, next.id))} style={[styles.action, { borderColor: c.line }]}>
                  <Txt variant="label" tone="muted">Superset</Txt>
                </Tap>
              )}
              {exercise.superset && (
                <Tap accessibilityLabel={`Unlink ${exercise.name}`} onPress={() => run(() => ops.unlinkSuperset(db, exercise.id))} style={[styles.action, { borderColor: c.line }]}>
                  <Txt variant="label" tone="muted">Unlink</Txt>
                </Tap>
              )}
              <Tap
                accessibilityLabel={removing === exercise.id ? `Tap again to remove ${exercise.name}` : `Remove ${exercise.name}`}
                onPress={() => (removing === exercise.id ? run(() => ops.removeExercise(db, exercise.id)) : setRemoving(exercise.id))}
                style={[styles.action, { borderColor: c.line }]}
              >
                <Txt variant="label" tone="muted">{removing === exercise.id ? 'Confirm' : 'Remove'}</Txt>
              </Tap>
            </View>
          </View>
        );
      })}

      {exercises.length === 0 && (
        <Txt variant="meta" tone="muted" style={{ marginTop: space.l }}>Empty workout. Add the first exercise.</Txt>
      )}
      <Tap onPress={() => setAdding(!adding)} accessibilityState={{ expanded: adding }} style={[styles.card, styles.collapsed, { backgroundColor: c.surface, gap: space.s }]}>
        <Icon of={PlusIcon} size="s" />
        <Txt variant="label">Add exercise</Txt>
      </Tap>
      {adding && <ExercisePicker exclude={exercises.map((e) => e.exerciseId)} onPick={addExercise} onFocus={() => setEdit(null)} />}
      {exercises.length > 0 && (
        <Totals key={kgOn} workout={workout} />
      )}
      <Tap
        onPress={() => (discarding ? discard() : setDiscarding(true))}
        style={{ alignSelf: 'center', marginTop: space.xl, paddingHorizontal: space.l }}
      >
        <Txt variant="label" tone="muted">{discarding ? `Tap again to ${finished ? 'delete' : 'discard'} workout` : `${finished ? 'Delete' : 'Discard'} workout`}</Txt>
      </Tap>
      </ScrollView>
      </KeyboardAvoidingView>

      <Animated.View
        onLayout={(event) => setDockHeight(event.nativeEvent.layout.height)}
        style={[styles.dock, { bottom: dockBase }, dockStyle]}
      >
        {timer && <TimerCard timer={timer} onChange={setTimer} onEdit={timer.set ? editRest : undefined} />}
        {cta === 'show' && !finished && (
          <Animated.View entering={ENTER_DOCK} exiting={EXIT_DOCK}>
            <Tap onPress={finish} style={[styles.done, { backgroundColor: c.accent }]}>
              <Txt tone="onAccent" variant="label">Finish</Txt>
            </Tap>
          </Animated.View>
        )}
      </Animated.View>
      <BottomSheet modal open={!!options?.open} onClose={() => setOptions((o) => o && { ...o, open: false })}>
        {options && (
          <View style={[sheet.sheet, { backgroundColor: c.raised, borderColor: c.line, paddingBottom: insets.bottom + space.s }]}>
            <View style={[sheet.grabber, { backgroundColor: c.faint }]} />
            <View style={sheet.head}>
              <Txt variant="label" tone="muted" numberOfLines={1} style={{ flex: 1 }}>{options.name}</Txt>
              <Tap accessibilityLabel="Done" onPress={() => setOptions({ ...options, open: false })} style={{ paddingHorizontal: space.m }}>
                <Txt variant="label">Done</Txt>
              </Tap>
            </View>
            <View style={[styles.group, { backgroundColor: c.line, marginTop: 0 }]}>
              {([
                ['Note for every workout', notingAll, setNotingAll, true],
                ['Note for this workout', notingThis, setNotingThis, true],
                ['History', null, setHowTo, true],
                ['How to', howTo, setHowTo, options.guide],
                ['Copy as custom', copying, setCopying, true],
                ['Swap with', swapping, setSwapping, true],
              ] as const).filter(([, , , shown]) => shown).map(([label, value, set]) => (
                <Tap
                  key={label}
                  accessibilityLabel={label === 'Copy as custom' ? `Copy ${options.name} as a custom exercise` : label === 'Swap with' ? `Swap ${options.name} with another exercise` : label}
                  accessibilityState={label === 'History' ? undefined : { expanded: value === options.id }}
                  onPress={() => {
                    setOptions({ ...options, open: false });
                    if (label === 'History') return router.push({ pathname: '/lift/[id]', params: { id: options.exerciseId, workout: workout.id } });
                    if (!label.startsWith('Note')) return set(value === options.id ? null : options.id);
                    set(options.id);
                    // Waits out the modal sheet (Android raises no keyboard while it has window focus); blur first so an already-focused note re-opens the keyboard.
                    setTimeout(() => {
                      const note = notes.current[`${label}:${options.id}`];
                      note?.blur();
                      note?.focus();
                    }, CLOSE_MS * 2);
                  }}
                  style={[styles.option, { backgroundColor: c.surface }]}
                >
                  <Txt variant="label">{label}</Txt>
                  {label === 'History' ? <Icon of={CaretRightIcon} size="s" tone="faint" /> : value === options.id && <Icon of={CheckIcon} size="s" tone="muted" />}
                </Tap>
              ))}
            </View>
          </View>
        )}
      </BottomSheet>
      <BottomSheet open={!!edit} onClose={() => setEdit(null)} onHeight={setSheetHeight}>
        {shown && (
          <Keypad
            title={edit?.error ?? shown.title}
            decimal={decimals.includes(shown.field)}
            display={timeFields.includes(shown.field) ? digitClock(shown.text) : undefined}
            draft={shown}
            onChange={(draft) => {
              if (!edit || (!editing && edit.field !== 'bar')) return false;
              const field = edit.field;
              const v = field === 'bodyWeight' || field === 'bar' ? parse(draft.text) : entered(field, draft.text);
              const error = field === 'bar' ? attempt(() => run(() => ops.setBar(db, edit.set, v ?? null, units.weight))) : field === 'bodyWeight' ? attempt(() => v != null && (run(() => measures.logBodyWeight(db, v, workout.date)), setKgOn(measures.bodyWeight(db, workout.date)))) : attempt(() => update(edit.set, { [field]: field === 'weight' || field === 'reps' ? (v ?? 0) : (v ?? null), ...(field === 'reps' && { repsEntered: v != null }), ...(field === 'weight' && { unit: units.weight }), ...(field === 'distance' && { distanceUnit: units.distance }) }));
              setEdit((e) => e && (error ? { ...e, error } : { ...e, ...draft, error: undefined }));
              if (error) AccessibilityInfo.announceForAccessibility(error);
              return !error;
            }}
            onDone={() => setEdit(null)}
          />
        )}
      </BottomSheet>
    </View>
  );
}

function Totals({ workout }: { workout: ReturnType<typeof ops.getWorkout> }) {
  'use no memo';
  const w = ops.workoutSummary(db, workout.id);
  return (
    <>
      <Tiles w={w} />
      <MusclesWorked muscles={w.muscles} />
    </>
  );
}

export function ExercisePicker({ exclude, onPick, onFocus, create = true, mode }: { exclude: string[]; onPick: (exerciseId: string) => void; onFocus?: () => void; create?: boolean; mode?: Mode }) {
  const c = useColors();
  const [query, setQuery] = useState('');
  const [copying, setCopying] = useState(false);
  const [from, setFrom] = useState<{ id: string; name: string }>();
  const found = ops.listExercises(db, query, 51 + exclude.length, copying ? null : mode).filter((x) => copying || !exclude.includes(x.id));

  return (
    <Animated.View entering={ENTER_EXPAND} style={[styles.card, { backgroundColor: c.surface, paddingVertical: space.xs }]}>
      <TextInput
        value={query}
        onChangeText={setQuery}
        onFocus={onFocus}
        placeholder="Search exercises"
        placeholderTextColor={c.faint}
        accessibilityLabel="Search exercises"
        autoCorrect={false}
        style={[styles.note, { backgroundColor: c.raised, color: c.text, marginBottom: space.xs }]}
      />
      {copying && <Txt variant="meta" tone="muted" style={{ marginBottom: space.xs }}>Tap the exercise to start from.</Txt>}
      {found
        .slice(0, 50)
        .map((x) => (
          <Row
            key={x.id}
            title={x.name}
            meta={[modeNames[x.mode], equipment(x.source, x.equipment) ?? (x.source && 'catalog'), !x.source && 'custom'].filter(Boolean).join(' · ')}
            icon={copying ? CopyIcon : PlusIcon}
            onPress={() => (copying ? (setFrom(x), setCopying(false)) : onPick(x.id))}
          />
        ))}
      {(found.length > 50 || !found.length) && (
        <Txt variant="meta" tone="muted" style={{ marginTop: space.s }}>
          {found.length ? 'Showing the first 50. Keep typing to narrow.' : create ? 'No match. Create it below.' : 'No match.'}
        </Txt>
      )}
      {create && (
        <>
          <Txt variant="caps" tone="muted" style={{ marginTop: space.l }}>New exercise</Txt>
          <Tap
            accessibilityLabel={`Start from ${from?.name ?? 'Blank'}, change`}
            accessibilityState={{ expanded: copying }}
            onPress={() => setCopying(!copying)}
            style={[styles.bar, { backgroundColor: c.raised, marginBottom: space.xs }, copying && { borderWidth: 2, borderColor: c.text }]}
          >
            <Txt variant="label">Start from</Txt>
            <Txt variant="meta" tone="muted">{from?.name ?? 'Blank'}</Txt>
          </Tap>
          {from && (
            <Tap onPress={() => setFrom(undefined)} style={{ alignSelf: 'flex-start', marginBottom: space.xs }}>
              <Txt variant="meta" tone="muted">Start blank</Txt>
            </Tap>
          )}
          <NewExercise key={from?.id} from={from?.id} onFocus={onFocus} onCreate={onPick} />
        </>
      )}
    </Animated.View>
  );
}

const draft = (exerciseId?: string) => {
  if (!exerciseId) return { name: '', mode: 'reps' as Mode, equipment: '', muscles: {} as Record<string, Role> };
  const { name, mapping, equipment, ...copied } = ops.exerciseDraft(db, exerciseId);
  return { ...copied, name: `${name} (copy)`, equipment: equipment ?? '', muscles: Object.fromEntries(mapping.map((m) => [m.muscle, m.role])) as Record<string, Role> };
};

export function NewExercise({ from, onCreate, onFocus }: { from?: string; onCreate: (exerciseId: string) => void; onFocus?: () => void }) {
  const c = useColors();
  const [custom, setCustom] = useState<ReturnType<typeof draft> & { error?: string }>(() => draft(from));

  const addCustom = () => {
    try {
      const mapping = Object.entries(custom.muscles).map(([muscle, role]) => ({ muscle, role }));
      onCreate(ops.createExercise(db, custom.name, mapping, custom));
      setCustom(draft());
    } catch (error) {
      setCustom({ ...custom, error: /UNIQUE/.test(String(error)) ? 'That exercise already exists.' : (error as Error).message });
    }
  };

  return (
    <>
      <TextInput
        value={custom.name}
        onChangeText={(name) => setCustom({ ...custom, name, error: undefined })}
        onFocus={onFocus}
        placeholder="Name"
        placeholderTextColor={c.faint}
        accessibilityLabel="New exercise name"
        style={[styles.note, { backgroundColor: c.raised, color: c.text }]}
      />
      <View accessibilityRole="radiogroup" style={styles.chips}>
        {modes.map((mode) => (
          <Chip key={mode} label={modeNames[mode]} selected={custom.mode === mode} onPress={() => setCustom({ ...custom, mode })} />
        ))}
      </View>
      <TextInput
        value={custom.equipment}
        onChangeText={(equipment) => setCustom({ ...custom, equipment })}
        onFocus={onFocus}
        placeholder="Equipment"
        placeholderTextColor={c.faint}
        accessibilityLabel="New exercise equipment"
        style={[styles.note, { backgroundColor: c.raised, color: c.text, marginTop: space.s }]}
      />
      <Txt variant="caps" tone="muted" style={{ marginTop: space.m }}>Muscles · tap for primary, again for secondary</Txt>
      <View style={styles.chips}>
        {[...new Set([...muscles, ...Object.keys(custom.muscles)])].map((muscle) => {
          const role = custom.muscles[muscle];
          const select = () => {
            const { [muscle]: _, ...rest } = custom.muscles;
            const next = nextRole[role ?? 'none'];
            setCustom({ ...custom, muscles: next === 'none' ? rest : { ...rest, [muscle]: next } });
          };
          return <Chip key={muscle} label={role ? `${muscle} · ${role}` : muscle} selected={!!role} role="button" onPress={select} />;
        })}
      </View>
      {custom.error && <Txt variant="meta" style={{ marginTop: space.s }}>{custom.error}</Txt>}
      <Tap onPress={addCustom} style={[styles.action, { borderColor: c.line, marginVertical: space.s }]}>
        <Txt variant="label">Add new exercise</Txt>
      </Tap>
    </>
  );
}

export function ExerciseNote({ exerciseId, name, note, ref, onFocus, save = (op) => op() }: { exerciseId: string; name: string; note: string | null; ref?: Ref<TextInput>; onFocus?: () => void; save?: (op: () => unknown) => void }) {
  return <NoteInput note={note} placeholder="Note for every workout" label={`${name} note for every workout`} ref={ref} onFocus={onFocus} onChange={(t) => save(() => ops.setExerciseNote(db, exerciseId, t))} />;
}

function NoteInput({ note, placeholder, label, ref, onFocus, onChange }: { note: string | null; placeholder: string; label: string; ref?: Ref<TextInput>; onFocus?: () => void; onChange: (text: string) => void }) {
  const c = useColors();
  const [text, setText] = useState(note ?? '');
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  const change = (t: string) => {
    setText(t);
    setArmed(false);
    onChange(t);
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
      <TextInput
        value={text}
        onChangeText={change}
        ref={ref}
        onFocus={onFocus}
        placeholder={placeholder}
        placeholderTextColor={c.faint}
        accessibilityLabel={label}
        multiline
        style={[noteInput, { color: c.text, borderColor: c.line, flex: 1 }]}
      />
      {!!text.trim() && (
        <Tap accessibilityLabel={armed ? `Tap again to clear ${label}` : `Clear ${label}`} onPress={() => (armed ? change('') : setArmed(true))} style={{ minWidth: touch.min, alignItems: 'center' }}>
          <Icon of={XIcon} size="s" tone={armed ? 'warning' : 'muted'} />
        </Tap>
      )}
    </View>
  );
}

type SetRowProps = {
  label: string;
  n: number;
  set: LoggedSet & { pace: number | null };
  pr: boolean;
  prev?: SetFields;
  next?: boolean;
  mode: Mode;
  defaultRest: number;
  onDelete: () => void;
  onComplete: () => void;
  onChange: (patch: Partial<LoggedSet>) => void;
  editing: Edit | null;
  onEdit: (field: Exclude<Editable, 'bar'> | null) => void;
  onReveal: (bottom: number) => void;
  bodyWeight?: number | null;
  kit?: Kit;
  usual?: SetFields[][];
  flagged: boolean;
  missing: boolean;
};

const ACTIONS = 112;
const popIn = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.8 }] },
  55: { opacity: 1, transform: [{ scale: 1.12 }], easing: Easing.bezier(0.23, 1, 0.32, 1) },
  100: { transform: [{ scale: 1 }], easing: Easing.bezier(0.77, 0, 0.175, 1) },
}).duration(320).delay(160).reduceMotion(ReduceMotion.System);
const prBurst = new Keyframe({
  0: { opacity: 0.65, transform: [{ scale: 0.92 }] },
  100: { opacity: 0, transform: [{ scale: 1.55 }], easing: Easing.bezier(0.23, 1, 0.32, 1) },
}).duration(460).delay(180).reduceMotion(ReduceMotion.System);
const needReps = 'Enter reps to complete this set, 0 if none';
export const fieldNames: Record<OptionalField, string> = { targetRpe: 'Target RPE', rpe: 'RPE', rest: 'Rest', comment: 'Comment', plates: 'Plates' };

export const setLabel = (sets: { type: string }[], j: number) =>
  sets[j].type === 'warm-up' ? 'W' : sets[j].type === 'drop' ? 'D' : String(sets.slice(0, j + 1).filter((x) => x.type === 'normal').length);

function Undo({ onUndo }: { onUndo: () => void }) {
  return (
    <Animated.View entering={ENTER_EXPAND} exiting={EXIT_COLLAPSE} layout={LAYOUT_ROW}>
      <Tap accessibilityLabel="Set deleted, undo" onPress={onUndo} style={[styles.set, { justifyContent: 'space-between' }]}>
        <Txt variant="meta" tone="muted">Set deleted</Txt>
        <Txt variant="label">Undo</Txt>
      </Tap>
    </Animated.View>
  );
}

function SetRow({ label, n, set, pr, prev, mode, defaultRest, next, onDelete, onComplete, onChange, editing, onEdit, onReveal, bodyWeight, kit, usual, flagged, missing }: SetRowProps) {
  const fields = useRef<Partial<Record<Editable, View | null>>>({});
  const editingField = editing?.field;
  useEffect(() => {
    if (!editingField) return;
    const id = requestAnimationFrame(() => fields.current[editingField]?.measureInWindow((_x, y, _w, h) => onReveal(y + h)));
    return () => cancelAnimationFrame(id);
  }, [editingField, onReveal]);
  const c = useColors();
  const { units } = usePrototype();
  const speed = mode === 'distance' ? set.pace : null;
  const visible = shownFields(set);
  const [picking, setPicking] = useState(false);
  const insets = useSafeAreaInsets();
  const pick = () => {
    onEdit(null);
    setPicking(true);
  };
  const toggle = (field: OptionalField) => onChange({ fields: optionalFields.filter((f) => (f === field) !== visible.includes(f)).join(',') });
  const weight = editing?.field === 'weight' ? Number(editing.text) || 0 : set.weight;
  const found = usual && unusual(set, usual);
  // Not while typing that field: its first digit alone would flag.
  const odd = found && editing?.field !== found.field ? found : null;
  const oddText = odd && (odd.field === 'weight' ? `Unusual · your usual is ${convert(odd.usual, 'kg', units.weight)} ${units.weight}` : `Unusual · ${odd.last} reps last time at ${set.weight} ${units.weight}`);
  const load = visible.includes('plates') && kit && weight > 0 ? loadPlates(weight, kit) : null;
  const plates = load && `${load.side.length ? `Per side ${load.side.join(' · ')}` : 'Bar only'}${load.weight === weight ? '' : ` (${load.weight} ${units.weight})`}`;
  const x = useSharedValue(0);
  const startX = useSharedValue(0);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }] }));
  const reduce = useReducedMotion();
  const actionsStyle = useAnimatedStyle(() => ({
    opacity: interpolate(x.get(), [-ACTIONS, -16, 0], [1, 0.55, 0], Extrapolation.CLAMP),
    transform: [{ scale: reduce ? 1 : interpolate(x.get(), [-ACTIONS, -16, 0], [1, 0.88, 0.82], Extrapolation.CLAMP) }],
  }));
  const warnings = [oddText, missing && needReps, flagged && 'Not completed · tap Finish again to finish anyway'].filter((w): w is string => !!w);
  const glow = useSharedValue(1);
  const pulse = useAnimatedStyle(() => ({ opacity: glow.get() }));
  const warned = warnings.join();
  useEffect(() => {
    if (warned && !reduce) glow.set(withRepeat(withSequence(withTiming(0.35, { duration: 300, easing: EASE_OUT }), withTiming(1, { duration: 300, easing: EASE_OUT })), 2));
  }, [warned, reduce, glow]);
  const fill = useSharedValue(set.completed ? 1 : 0);
  const checkScale = useSharedValue(1);
  const wasCompleted = useRef(set.completed);
  useEffect(() => {
    fill.set(reduce ? +set.completed : withTiming(+set.completed, { duration: 240, easing: EASE_OUT }));
    if (set.completed && !wasCompleted.current && !reduce) {
      checkScale.set(
        withSequence(
          withTiming(0.8, { duration: 55, easing: EASE_OUT }),
          withSpring(1, { duration: 320, dampingRatio: 0.62, reduceMotion: ReduceMotion.System }),
        ),
      );
    }
    wasCompleted.current = set.completed;
  }, [set.completed, reduce, fill, checkScale]);
  const resumes = useResumes();
  const sweep = useAnimatedStyle(() => ({ transform: [{ scaleX: fill.get() }] }));
  const checkStyle = useAnimatedStyle(() => ({ transform: [{ scale: checkScale.get() }] }));
  const ink = set.completed ? c.bg : undefined;
  const soft = `${c.bg}99`;

  useAnimatedReaction(
    () => x.get() < -ACTIONS / 2,
    (isPast, wasPast) => {
      if (wasPast !== null && isPast !== wasPast) scheduleOnRN(hapticSelection);
    },
  );

  const swipe = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-10, 10])
        .failOffsetY([-10, 10])
        .onStart(() => {
          startX.set(x.get());
        })
        .onUpdate((e) => {
          const raw = startX.get() + e.translationX;
          const next = raw > 0 ? rubberband(raw, ACTIONS, 0.12) : raw < -ACTIONS ? -ACTIONS + rubberband(raw + ACTIONS, ACTIONS, 0.35) : raw;
          x.set(next);
        })
        .onEnd((e) => {
          const projected = x.get() + project(e.velocityX);
          const to = projected < -ACTIONS / 2 ? -ACTIONS : 0;
          x.set(withSpring(to, { duration: 300, dampingRatio: 0.86, velocity: e.velocityX, reduceMotion: ReduceMotion.System }));
        }),
    [startX, x],
  );
  const act = (run: () => void) => {
    x.set(reduce ? 0 : withTiming(0, { duration: 180, easing: EASE_OUT }));
    run();
  };
  const shown = (field: Field) => (editing?.field === field ? typed(field, editing.text) : fieldText(field, set[field]));
  const active = (field: Editable) => editing?.field === field && { borderWidth: 2, borderColor: ink || c.text };
  const highlight = (field: Field) => editing?.field === field && editing.fresh && (ink ? { backgroundColor: ink } : { backgroundColor: c.line });
  const target = (field: Field) =>
    editing?.field === field ? null : field === 'reps' && !set.repsEntered && !set.completed ? String(set.targetReps ?? 0) : field === 'weight' && !set.weight && bodyWeight !== undefined ? 'BW' : null;
  const cycle = () => onChange({ type: nextType[set.type] });
  const copy = (p: SetFields) => {
    onEdit(null);
    onChange(Object.fromEntries(modeFields[mode].flatMap(([f]) => (f === 'weight' ? ['weight', 'unit'] : f === 'distance' ? ['distance', 'distanceUnit'] : [f]).map((k) => [k, p[k as keyof SetFields]]))));
  };

  return (
    <Animated.View layout={LAYOUT_ROW} style={{ overflow: 'hidden' }}>
      <Animated.View style={[styles.swipeActions, actionsStyle]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Tap accessibilityLabel={`Set ${n} options`} onPress={() => act(pick)} style={[styles.swipeAction, { backgroundColor: c.raised }]}>
          <Icon of={DotsThreeVerticalIcon} />
        </Tap>
        <Tap accessibilityLabel={`Delete set ${n}`} onPress={() => act(onDelete)} style={styles.swipeAction}>
          <Icon of={TrashIcon} tone="danger" />
        </Tap>
      </Animated.View>
      <GestureDetector gesture={swipe}>
      <Animated.View style={[{ backgroundColor: c.surface }, slide]}>
        <View key={resumes}>
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.fill, { backgroundColor: c.text }, sweep]} />
          <LayoutAnimationConfig skipEntering>
            <View style={styles.set}>
              <Tap
                accessibilityLabel={`Set ${n}, ${set.type}${mode === 'reps' ? ', change type' : ''}`}
                accessibilityState={{ expanded: picking }}
                accessibilityActions={[...(mode === 'reps' ? [{ name: 'activate' }] : []), { name: 'options', label: 'Choose optional fields' }, { name: 'delete', label: 'Delete set' }]}
                onAccessibilityAction={(event) => act(event.nativeEvent.actionName === 'delete' ? onDelete : event.nativeEvent.actionName === 'options' ? pick : cycle)}
                onPress={mode === 'reps' ? cycle : undefined}
                hitSlop={8}
                style={{ width: 28 }}
              >
                <Ink fill={fill} at={0.05} from={c.muted} to={c.bg} variant={set.type === 'normal' ? 'label' : 'small'} numberOfLines={1} adjustsFontSizeToFit style={set.type !== 'normal' && { fontWeight: '700' }}>{label}</Ink>
              </Tap>
              {modeFields[mode].map(([field, fieldUnit], i, all) => (
                <Tap
                  key={field}
                  accessibilityLabel={`Set ${n} ${field}, ${shown(field) || 0}${target(field) ? `, ${field === 'weight' ? 'body weight only' : set.targetReps ? `target ${target(field)}` : 'not entered'}` : ''}`}
                  ref={(node) => { fields.current[field] = node; }}
                  accessibilityState={{ selected: editing?.field === field }}
                  onPress={() => onEdit(field)}
                  style={[styles.field, { backgroundColor: set.completed ? 'transparent' : c.raised }, active(field)]}
                >
                  {(odd?.field === field || (missing && field === 'reps')) && <Animated.View pointerEvents="none" style={[styles.ring, { borderColor: c.warning }, pulse]} />}
                  <Ink fill={fill} at={(i + 1) / (all.length + 1)} from={target(field) ? c.faint : c.text} to={ink && highlight(field) ? c.text : target(field) ? soft : c.bg} variant="value" numberOfLines={1} adjustsFontSizeToFit style={[styles.fieldText, highlight(field)]}>{target(field) ?? (shown(field) || '0')}</Ink>
                  {target(field) !== 'BW' && <Ink fill={fill} at={(i + 1) / (all.length + 1)} from={c.muted} to={soft} variant="small" style={{ fontWeight: '600' }}>{field === 'weight' ? units.weight : field === 'distance' ? units.distance : fieldUnit}</Ink>}
                </Tap>
              ))}
              {mode === 'check' && <Ink fill={fill} at={0.15} from={c.muted} to={c.bg} variant="meta" style={{ flex: 1 }}>{set.completed ? 'Done' : 'Mark complete'}</Ink>}
              {pr && (
                <View style={{ justifyContent: 'center', alignItems: 'center' }}>
                  {!reduce && <Animated.View pointerEvents="none" entering={prBurst} style={[styles.prHalo, { borderColor: c.bg }]} />}
                  <Animated.View entering={popIn} accessible accessibilityLabel="Personal record" style={[styles.badge, { backgroundColor: c.bg }]}>
                    <Txt variant="caps">◆ PR</Txt>
                  </Animated.View>
                </View>
              )}
              <Animated.View style={checkStyle}>
                <Tap
                  accessibilityRole="checkbox"
                  accessibilityLabel={`Complete set ${n}`}
                  accessibilityState={{ checked: set.completed }}
                  onPress={onComplete}
                  hitSlop={11}
                  style={[styles.check, set.completed ? { backgroundColor: c.bg, borderColor: c.bg } : { borderColor: c.faint }]}
                >
                  {flagged && <Animated.View pointerEvents="none" style={[styles.ring, { top: -2, left: -2, right: -2, bottom: -2, borderRadius: radius.pill, borderWidth: 3, borderColor: c.warning }, pulse]} />}
                  {set.completed && <Icon of={CheckIcon} size="s" />}
                </Tap>
              </Animated.View>
            </View>
          </LayoutAnimationConfig>
          {(prev || bodyWeight !== undefined || plates || warnings.length > 0) && (
            <View style={styles.notes}>
              {warnings.map((warning) => (
                <Animated.View key={warning} style={[styles.prev, { justifyContent: 'center', flexBasis: '100%' }, pulse]}>
                  <Ink fill={fill} at={0.2} from={c.warning} to={soft} variant="small" accessibilityLiveRegion="polite" style={{ fontWeight: '600' }}>{warning}</Ink>
                </Animated.View>
              ))}
              {plates && (
                <View style={[styles.prev, { justifyContent: 'center' }]}>
                  <Ink fill={fill} at={0.2} from={c.muted} to={soft} variant="small" accessibilityLabel={plates.replaceAll(' · ', ', ')}>{plates}</Ink>
                </View>
              )}
              {bodyWeight !== undefined && (
                <Tap
                  accessibilityLabel={`Set ${n} ${bodyWeight == null ? 'no body weight logged, log it' : `plus ${bodyWeight} ${units.weight} body weight, change it`}`}
                  ref={(node) => { fields.current.bodyWeight = node; }}
                  accessibilityState={{ selected: editing?.field === 'bodyWeight' }}
                  onPress={() => onEdit('bodyWeight')}
                  hitSlop={8}
                  style={[styles.prev, styles.bodyWeight, active('bodyWeight')]}
                >
                  <Ink fill={fill} at={0.2} from={c.muted} to={soft} variant="small">
                    {editing?.field === 'bodyWeight' ? `Body weight ${editing.text || '0'} ${units.weight}` : bodyWeight == null ? 'Log body weight' : `+ ${bodyWeight} ${units.weight} body weight`}
                  </Ink>
                </Tap>
              )}
              {prev && (
                <Tap accessibilityLabel={`Set ${n} previous ${describeSet(prev, mode, units)}${next ? ', target reps hit - time to increment' : ''}, copy`} onPress={() => copy(prev)} hitSlop={8} style={styles.prev}>
                  <Ink fill={fill} at={0.2} from={c.muted} to={soft} variant="small">Prev {describeSet(prev, mode, units)}{next ? ' · target reps hit - time to increment' : ''}</Ink>
                </Tap>
              )}
            </View>
          )}
          {speed !== null && (
            <Ink fill={fill} at={0.2} from={c.muted} to={soft} variant="meta" style={{ paddingLeft: space.s, paddingBottom: space.s }}>Pace {clock(speed)} /{units.distance}</Ink>
          )}
        </View>
        {visible.some((f) => f !== 'plates' && f !== 'comment') && (
          <View style={[styles.group, { backgroundColor: c.line }]}>
            {visible.filter((f) => f !== 'plates' && f !== 'comment').map((field) => (
              <Tap
                key={field}
                accessibilityLabel={`Set ${n} ${fieldNames[field]}, ${shown(field) || (field === 'rest' ? clock(defaultRest) : 'empty')}`}
                ref={(node) => { fields.current[field] = node; }}
                accessibilityState={{ selected: editing?.field === field }}
                onPress={() => onEdit(field)}
                style={[styles.option, styles.inline, { backgroundColor: c.raised }, editing?.field === field && { borderColor: c.text }]}
              >
                <Txt variant="label" tone="muted">{fieldNames[field]}</Txt>
                <Txt variant="value" style={[{ color: shown(field) ? c.text : c.faint }, highlight(field)]}>
                  {shown(field) || (field === 'rest' ? clock(defaultRest) : '–')}
                </Txt>
              </Tap>
            ))}
          </View>
        )}
        {visible.includes('comment') && (
          <TextInput
            defaultValue={set.comment ?? ''}
            onChangeText={(t) => onChange({ comment: t })}
            onFocus={() => onEdit(null)}
            placeholder="Add a comment"
            placeholderTextColor={c.faint}
            accessibilityLabel={`Set ${n} comment`}
            multiline
            style={[noteInput, { marginTop: space.s, color: c.text, borderColor: c.line }]}
          />
        )}
      </Animated.View>
      </GestureDetector>
      <BottomSheet modal open={picking} onClose={() => setPicking(false)}>
        <View style={[sheet.sheet, { backgroundColor: c.raised, borderColor: c.line, paddingBottom: insets.bottom + space.s }]}>
          <View style={[sheet.grabber, { backgroundColor: c.faint }]} />
          <View style={sheet.head}>
            <Txt variant="label" tone="muted" style={{ flex: 1 }}>Set {n} fields</Txt>
            <Tap accessibilityLabel="Done" onPress={() => setPicking(false)} style={{ paddingHorizontal: space.m }}>
              <Txt variant="label">Done</Txt>
            </Tap>
          </View>
          <View style={[styles.group, { backgroundColor: c.line, marginTop: 0 }]}>
            {optionalFields.filter((f) => f !== 'plates' || kit).map((field) => {
              const on = visible.includes(field);
              return (
                <Tap
                  key={field}
                  accessibilityRole="switch"
                  accessibilityLabel={`Set ${n} ${fieldNames[field]}`}
                  accessibilityState={{ checked: on }}
                  onPress={() => toggle(field)}
                  style={[styles.option, { backgroundColor: c.surface }]}
                >
                  <Txt variant="label" tone={on ? undefined : 'muted'}>{fieldNames[field]}</Txt>
                  <View style={[styles.toggle, { backgroundColor: on ? c.accent : c.raised }]}>
                    <Txt variant="small" tone={on ? 'onAccent' : 'muted'} style={{ fontWeight: '700' }}>{on ? 'Show' : 'Hide'}</Txt>
                  </View>
                </Tap>
              );
            })}
          </View>
        </View>
      </BottomSheet>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: space.m, marginTop: space.l, marginBottom: space.l },
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  pencil: { width: touch.min, alignItems: 'center' },
  rename: { padding: 0, borderBottomWidth: 1 },
  minimise: { width: touch.min, height: touch.min, borderRadius: radius.pill, alignItems: 'center' },
  finish: { paddingHorizontal: 18, borderRadius: radius.pill },
  date: { flexDirection: 'row', alignItems: 'center' },
  step: { minWidth: touch.min, alignItems: 'center', justifyContent: 'center' },
  card: { borderRadius: radius.l, paddingHorizontal: 18, paddingVertical: space.l, marginTop: space.s + 2 },
  collapsed: { flexDirection: 'row', alignItems: 'center' },
  exerciseHead: { flexDirection: 'row', alignItems: 'center', columnGap: space.s, minHeight: 32 },
  menu: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center', marginVertical: -space.s, marginRight: -space.m },
  bar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderRadius: radius.s, paddingHorizontal: space.m, minHeight: touch.min },
  swipeActions: { position: 'absolute', right: 0, top: 0, bottom: 0, width: ACTIONS, flexDirection: 'row', gap: space.xs, paddingVertical: space.s },
  swipeAction: { flex: 1, alignItems: 'center', borderRadius: radius.s },
  notes: { flexDirection: 'row', flexWrap: 'wrap', marginTop: -space.s, paddingBottom: space.xs },
  bodyWeight: { paddingLeft: space.s, borderRadius: radius.s },
  badge: { borderRadius: radius.pill, paddingHorizontal: space.s, paddingVertical: 2 },
  prHalo: { position: 'absolute', top: -2, left: -2, right: -2, bottom: -2, borderRadius: radius.pill, borderWidth: 1.5 },
  prev: { alignSelf: 'flex-start', minHeight: 28, paddingLeft: space.s, paddingRight: space.m },
  set: { flexDirection: 'row', alignItems: 'center', gap: space.s, minHeight: 68, paddingHorizontal: space.s },
  field: { flex: 1, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', borderRadius: radius.s, minHeight: 46, paddingTop: 11 },
  fieldText: { includeFontPadding: false, textAlign: 'right', minWidth: 32, maxWidth: 64, padding: 0, marginRight: 3 },
  fill: { top: 1, bottom: 1, borderRadius: radius.s, transformOrigin: 'left' },
  ring: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: radius.s, borderWidth: 2 },
  check: { width: 22, height: 22, minHeight: 22, borderRadius: radius.pill, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  group: { gap: 1, borderRadius: radius.s, marginTop: space.s, overflow: 'hidden' },
  option: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: touch.min, paddingHorizontal: space.m },
  toggle: { minWidth: 44, alignItems: 'center', borderRadius: radius.pill, paddingHorizontal: space.s, paddingVertical: 2 },
  inline: { borderWidth: 2, borderColor: 'transparent' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.s },
  action: { flexGrow: 1, minWidth: touch.min, alignItems: 'center', borderRadius: radius.s, borderWidth: 1, borderStyle: 'dashed' },
  done: { marginHorizontal: space.m, minHeight: touch.primary, borderRadius: radius.l, alignItems: 'center', justifyContent: 'center' },
  iconAction: { flexDirection: 'row', justifyContent: 'center', gap: space.xs },
  dock: { position: 'absolute', left: 0, right: 0, gap: space.s },
  rest: { marginHorizontal: space.m, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.m, borderRadius: radius.l, padding: space.l, overflow: 'hidden' },
  restTrack: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3 },
  restFill: { height: '100%', width: '100%', opacity: 0.7, transformOrigin: 'left' },
  note: { borderRadius: radius.s, paddingHorizontal: space.m, minHeight: touch.min, ...type.input, marginTop: space.s },
  chip: { paddingHorizontal: space.m, borderRadius: radius.pill },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.s },
  picture: { flex: 1, aspectRatio: 3 / 2, borderRadius: radius.s },
  pills: { flexDirection: 'row', gap: space.m },
  pill: { paddingHorizontal: space.l, borderRadius: radius.pill, borderWidth: 1.5 },
});

export function Chip({ label, selected, onPress, role = 'radio' }: { label: string; selected: boolean; onPress: () => void; role?: 'radio' | 'checkbox' | 'button' }) {
  const c = useColors();
  return (
    <Tap
      accessibilityRole={role}
      accessibilityState={role === 'button' ? { selected } : { checked: selected }}
      onPress={onPress}
      style={[styles.chip, { backgroundColor: selected ? c.accent : c.raised }]}
    >
      <Txt variant="label" tone={selected ? 'onAccent' : 'muted'}>{label}</Txt>
    </Tap>
  );
}
