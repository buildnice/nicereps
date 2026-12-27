import { createContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Extrapolation, interpolate, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { EASE_OUT, EASE_SHEET, hapticLight, project, rubberband } from './motion';
import { space } from './theme';

export const OPEN_MS = 280;
export const CLOSE_MS = 160;

export const SheetHost = createContext<(sheet: ReactNode) => void>(() => {});

export function SheetSlot({ children }: { children: ReactNode }) {
  const [sheet, setSheet] = useState<ReactNode>(null);
  return (
    <SheetHost value={setSheet}>
      {children}
      {sheet}
    </SheetHost>
  );
}

type Lift = { bottom: number; sheet: number } | null;
export const Reveal = createContext<(lift: Lift) => void>(() => {});

export function RevealScroll({ children, scrollEnabled }: { children: ReactNode; scrollEnabled?: boolean }) {
  const scroll = useRef<ScrollView>(null);
  const offset = useRef(0);
  const { height } = useWindowDimensions();
  const [lift, setLift] = useState<Lift>(null);
  useEffect(() => {
    if (!lift) return;
    const top = height - lift.sheet - space.s;
    if (lift.bottom + space.m > top) scroll.current?.scrollTo({ y: offset.current + lift.bottom + space.m - top, animated: true });
  }, [lift, height]);
  return (
    <Reveal value={setLift}>
      <ScrollView
        ref={scroll}
        scrollEnabled={scrollEnabled}
        onScroll={(event) => (offset.current = event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={64}
        contentContainerStyle={{ paddingHorizontal: space.xl, paddingBottom: space.xxl * 2 + (lift?.sheet ?? 0) }}
      >
        {children}
      </ScrollView>
    </Reveal>
  );
}

type BottomSheetProps = {
  open: boolean;
  onClose: () => void;
  modal?: boolean;
  onHeight?: (height: number) => void;
  children: ReactNode;
};

export function BottomSheet({ open, onClose, modal, onHeight, children }: BottomSheetProps) {
  const reduced = useReducedMotion();
  const sheetHeight = useSharedValue(520);
  const translateY = useSharedValue(open ? 0 : 520);
  const backdrop = useSharedValue(open ? 1 : 0);
  const dragStart = useSharedValue(0);
  const flickDismissing = useSharedValue(false);
  const [mounted, setMounted] = useState(open);

  if (open && !mounted) setMounted(true);

  useEffect(() => {
    if (open) {
      flickDismissing.set(false);
      if (reduced) {
        translateY.set(0);
        backdrop.set(withTiming(1, { duration: 140, easing: EASE_OUT }));
      } else {
        translateY.set(withTiming(0, { duration: OPEN_MS, easing: EASE_SHEET }));
        backdrop.set(withTiming(1, { duration: OPEN_MS, easing: EASE_OUT }));
      }
      return;
    }
    const h = Math.max(1, sheetHeight.get());
    if (!flickDismissing.get()) {
      if (reduced) {
        backdrop.set(withTiming(0, { duration: 120, easing: EASE_OUT }));
      } else {
        translateY.set(withTiming(h, { duration: CLOSE_MS, easing: EASE_OUT }));
        backdrop.set(withTiming(0, { duration: CLOSE_MS, easing: EASE_OUT }));
      }
    }
    const timer = setTimeout(() => {
      flickDismissing.set(false);
      setMounted(false);
    }, CLOSE_MS + 40);
    return () => clearTimeout(timer);
  }, [open, reduced, sheetHeight, translateY, backdrop, flickDismissing]);

  const drag = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([-10, 10])
        .failOffsetX([-12, 12])
        .onStart(() => {
          dragStart.set(translateY.get());
        })
        .onUpdate((e) => {
          const h = Math.max(1, sheetHeight.get());
          const next = dragStart.get() + e.translationY;
          const clamped = next >= 0 ? next : rubberband(next, h, 0.28);
          translateY.set(clamped);
          backdrop.set(interpolate(clamped, [0, h], [1, 0], Extrapolation.CLAMP));
        })
        .onEnd((e) => {
          const h = Math.max(1, sheetHeight.get());
          const y = translateY.get();
          const projected = y + project(e.velocityY);
          if (projected > h * 0.35 || e.velocityY > 650) {
            flickDismissing.set(true);
            translateY.set(
              withSpring(h, {
                duration: 260,
                dampingRatio: 1,
                velocity: e.velocityY,
                overshootClamping: true,
                reduceMotion: ReduceMotion.System,
              }),
            );
            backdrop.set(withTiming(0, { duration: CLOSE_MS, easing: EASE_OUT }));
            scheduleOnRN(onClose);
          } else {
            translateY.set(
              withSpring(0, {
                duration: 300,
                dampingRatio: 0.86,
                velocity: e.velocityY,
                reduceMotion: ReduceMotion.System,
              }),
            );
            backdrop.set(withTiming(1, { duration: 180, easing: EASE_OUT }));
            if (y > 24) scheduleOnRN(hapticLight);
          }
        }),
    [backdrop, dragStart, flickDismissing, onClose, sheetHeight, translateY],
  );

  const sheetStyle = useAnimatedStyle(() => ({
    opacity: reduced ? backdrop.get() : 1,
    transform: [{ translateY: reduced ? 0 : translateY.get() }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.get() }));

  const body = (
    <>
      {modal && (
        <Animated.View pointerEvents={open ? 'auto' : 'none'} style={[styles.backdrop, backdropStyle]}>
          <Pressable accessibilityLabel="Close" onPress={onClose} style={{ flex: 1 }} />
        </Animated.View>
      )}
      <GestureDetector gesture={drag}>
        <Animated.View
          pointerEvents={open ? 'auto' : 'none'}
          onLayout={(event) => {
            const h = event.nativeEvent.layout.height;
            sheetHeight.set(h);
            onHeight?.(h);
          }}
          style={[styles.sheet, sheetStyle]}
        >
          {children}
        </Animated.View>
      </GestureDetector>
    </>
  );

  return modal ? (
    <Modal transparent visible={mounted} onRequestClose={onClose}>
      <GestureHandlerRootView style={{ flex: 1 }}>{body}</GestureHandlerRootView>
    </Modal>
  ) : (
    mounted && body
  );
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.38)' },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0 },
});
