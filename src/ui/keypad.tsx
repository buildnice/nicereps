import { useMemo, useRef } from 'react';
import { type GestureResponderEvent, Platform, StyleSheet, View } from 'react-native';
import { BackspaceIcon } from 'phosphor-react-native/src/icons/Backspace';
import { MinusIcon } from 'phosphor-react-native/src/icons/Minus';
import { PlusIcon } from 'phosphor-react-native/src/icons/Plus';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { interpolate, interpolateColor, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { nextPress, type Draft, type Press } from './draft';
import { EASE_OUT, hapticSelection } from './motion';
import { Digits, Icon, radius, space, Tap, touch, Txt, useColors } from './theme';

type KeypadProps = {
  title: string;
  decimal: boolean;
  draft: Draft;
  display?: string;
  stepLabel?: string;
  onStep?: (direction: -1 | 1) => void;
  onChange: (draft: Draft) => boolean | void;
  onDone: () => void;
};

export function Keypad({ title, decimal, draft, display, stepLabel, onStep, onChange, onDone }: KeypadProps) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const rows = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], [decimal ? '.' : '', '0', 'del']];
  const last = useRef<Press>(undefined);

  const press = (key: string) => {
    hapticSelection();
    const next = nextPress(last.current, draft, key, decimal);
    if (onChange(next.to) !== false) last.current = next;
  };

  const step = (direction: -1 | 1) => {
    if (!onStep) return;
    hapticSelection();
    last.current = undefined;
    onStep(direction);
  };

  return (
    <View style={[styles.sheet, { backgroundColor: c.raised, borderColor: c.line, paddingBottom: insets.bottom + space.s }]}>
      <View style={[styles.grabber, { backgroundColor: c.faint }]} />
      <View style={styles.head}>
        <Txt variant="label" tone="muted" numberOfLines={1} style={{ flex: 1 }}>{title}</Txt>
        <Tap accessibilityLabel="Done" onPress={onDone} style={{ paddingHorizontal: space.m }}>
          <Txt variant="label">Done</Txt>
        </Tap>
      </View>
      {onStep && (
        <View style={styles.stepRow}>
          <Tap
            testID="key-step-down"
            accessibilityLabel={stepLabel ? `Decrease by ${stepLabel}` : 'Decrease'}
            onPress={() => step(-1)}
            style={[styles.stepBtn, { backgroundColor: c.surface, borderColor: c.line }]}
          >
            <Icon of={MinusIcon} size="s" />
            {!!stepLabel && <Txt variant="label">{stepLabel}</Txt>}
          </Tap>
          <Tap
            testID="key-step-up"
            accessibilityLabel={stepLabel ? `Increase by ${stepLabel}` : 'Increase'}
            onPress={() => step(1)}
            style={[styles.stepBtn, { backgroundColor: c.surface, borderColor: c.line }]}
          >
            <Icon of={PlusIcon} size="s" />
            {!!stepLabel && <Txt variant="label">{stepLabel}</Txt>}
          </Tap>
        </View>
      )}
      {display !== undefined && (
        <Digits text={display} variant="title" color={c.text} accessibilityLiveRegion="polite" style={styles.display} />
      )}
      {rows.map((row, i) => (
        <View key={i} style={styles.row}>
          {row.map((k) => (k === '' ? <View key="blank" style={styles.key} /> : <Key key={k} k={k} onPress={() => press(k)} />))}
        </View>
      ))}
    </View>
  );
}

function Key({ k, onPress }: { k: string; onPress: () => void }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const pressed = useSharedValue(0);

  const tap = useMemo(
    () =>
      Gesture.Tap()
        .maxDuration(60_000)
        .maxDistance(10)
        .onBegin(() => {
          pressed.set(withTiming(1, { duration: 60, easing: EASE_OUT }));
        })
        .onEnd((_e, success) => {
          if (success) scheduleOnRN(onPress);
        })
        .onFinalize(() => {
          pressed.set(withTiming(0, { duration: 150, easing: EASE_OUT }));
        }),
    [onPress, pressed],
  );

  const keyStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(pressed.get(), [0, 1], [c.surface, c.line]),
    transform: [{ scale: reduced ? 1 : interpolate(pressed.get(), [0, 1], [1, 0.94]) }],
  }));
  return (
    <GestureDetector gesture={tap}>
      <Animated.View
        accessible
        focusable
        accessibilityRole="button"
        testID={`key-${k}`}
        accessibilityLabel={k === 'del' ? 'Delete' : k === '.' ? 'Decimal point' : k}
        // onClick is missing from View's types; Pressable passes it the same way for screen-reader and keyboard clicks, skipping pointer-event clicks that the tap gesture already handles.
        {...{ onClick: (e: GestureResponderEvent) => !('pointerType' in e.nativeEvent) && onPress() }}
        style={[styles.key, keyStyle]}
      >
        {k === 'del' ? <Icon of={BackspaceIcon} size="l" /> : <Txt variant="value">{k}</Txt>}
      </Animated.View>
    </GestureDetector>
  );
}

const KEY = 56;

export const styles = StyleSheet.create({
  sheet: {
    gap: space.s,
    paddingHorizontal: space.m,
    borderTopLeftRadius: radius.l,
    borderTopRightRadius: radius.l,
    borderTopWidth: StyleSheet.hairlineWidth,
    ...Platform.select({ android: { elevation: 16 }, default: { shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 16, shadowOffset: { width: 0, height: -4 } } }),
  },
  grabber: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, marginTop: space.s },
  head: { flexDirection: 'row', alignItems: 'center' },
  stepRow: { flexDirection: 'row', gap: space.s },
  stepBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    minHeight: touch.min,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  row: { flexDirection: 'row', gap: space.s, height: KEY },
  display: { alignSelf: 'center' },
  key: { flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: radius.s },
});
