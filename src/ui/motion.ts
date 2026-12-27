import * as Haptics from 'expo-haptics';
import type { ViewStyle } from 'react-native';
import { type AnimatedStyle, cubicBezier, Easing, FadeIn, FadeInDown, FadeOut, FadeOutDown, LinearTransition, ReduceMotion } from 'react-native-reanimated';

import { alerts } from '@/platform/notifications';

// Strong custom easing curves — never use ease-in on UI interactions.
export const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
export const EASE_IN_OUT = Easing.bezier(0.77, 0, 0.175, 1);
export const EASE_SHEET = Easing.bezier(0.32, 0.72, 0, 1);

export const CSS_EASE_OUT = cubicBezier(0.23, 1, 0.32, 1);
export const CSS_EASE_IN_OUT = cubicBezier(0.77, 0, 0.175, 1);

// Reanimated 4 CSS transition styles (kept outside StyleSheet.create for TS ViewStyle compatibility).
export const TRANSITION_PRESS: AnimatedStyle<ViewStyle> = {
  transform: [{ scale: 1 }],
  transitionProperty: 'transform',
  transitionDuration: 120,
  transitionTimingFunction: CSS_EASE_OUT,
};

export const TRANSITION_ROTATE: AnimatedStyle<ViewStyle> = {
  transitionProperty: 'transform',
  transitionDuration: 200,
  transitionTimingFunction: CSS_EASE_OUT,
};

export const TRANSITION_DOT: AnimatedStyle<ViewStyle> = {
  transform: [{ scale: 1 }],
  transitionProperty: 'transform',
  transitionDuration: 140,
  transitionTimingFunction: CSS_EASE_OUT,
};

// Apple-style designer spring configs (duration + dampingRatio).
export const SPRING_SETTLE = { duration: 360, dampingRatio: 1, reduceMotion: ReduceMotion.System } as const;
export const SPRING_SNAP = { duration: 320, dampingRatio: 0.84, reduceMotion: ReduceMotion.System } as const;
export const SPRING_SHEET = { duration: 300, dampingRatio: 0.88, reduceMotion: ReduceMotion.System } as const;
export const SPRING_POP = { duration: 360, dampingRatio: 0.72, reduceMotion: ReduceMotion.System } as const;

// Exponential-decay momentum projection (Apple form) — decides where a flick was going.
export function project(velocity: number, decelerationRate = 0.998) {
  'worklet';
  return ((velocity / 1000) * decelerationRate) / (1 - decelerationRate);
}

// Boundary rubber-banding — progressive resistance past a hard edge.
export function rubberband(overshoot: number, dimension: number, constant = 0.55) {
  'worklet';
  if (dimension <= 0) return 0;
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

// Module-scope layout animation builders (never rebuilt inside render).
export const ENTER_EXPAND = FadeIn.duration(180).easing(EASE_OUT).reduceMotion(ReduceMotion.System);
export const EXIT_COLLAPSE = FadeOut.duration(140).easing(EASE_OUT).reduceMotion(ReduceMotion.System);
export const ENTER_DOCK = FadeInDown.duration(240).easing(EASE_OUT).withInitialValues({ transform: [{ translateY: 18 }] }).reduceMotion(ReduceMotion.System);
export const EXIT_DOCK = FadeOutDown.duration(160).easing(EASE_OUT).withTargetValues({ transform: [{ translateY: 14 }] }).reduceMotion(ReduceMotion.System);
export const LAYOUT_ROW = LinearTransition.duration(220).easing(EASE_OUT).reduceMotion(ReduceMotion.System);

// Haptic triggers gated by Settings → App → Haptics. Always call via scheduleOnRN from worklets.
export const hapticSelection = () => {
  if (alerts().haptics) void Haptics.selectionAsync();
};

export const hapticLight = () => {
  if (alerts().haptics) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
};

export const hapticMedium = () => {
  if (alerts().haptics) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
};

export const hapticSuccess = () => {
  if (alerts().haptics) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
};
