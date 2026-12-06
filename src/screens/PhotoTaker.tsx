import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Dimensions, Image, PanResponder, View } from 'react-native';
import { useApp } from '../app-context';
import { clampView, CropView, cropRect, baseScale, Rect, zoomBy } from '../crop';
import { Captured, capturePhoto, saveCropped, SavedPhoto } from '../photos';
import { Btn, Page, Row, T } from '../ui';

type Touch = { pageX: number; pageY: number };
const point = (touches: Touch[]) => {
  const a = touches[0], b = touches[1];
  if (!a) return null;
  if (!b) return { n: 1, x: a.pageX, y: a.pageY, d: 0 };
  return { n: 2, x: (a.pageX + b.pageX) / 2, y: (a.pageY + b.pageY) / 2, d: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) };
};

/** Our own crop screen: move the picture under a square with one finger, pinch or use the buttons to zoom. */
export function CropPage({ cap, onDone, onRetake, onClose }: {
  cap: Captured; onDone(rect: Rect): void; onRetake(): void; onClose(): void;
}) {
  const { colors } = useApp();
  const frame = Math.min(Dimensions.get('window').width - 32, 380);
  const [view, setView] = useState<CropView>({ zoom: 1, ox: 0, oy: 0 });
  const live = useRef(view);
  const last = useRef<ReturnType<typeof point>>(null);
  const done = useRef(false);
  const apply = useCallback((v: CropView) => { live.current = v; setView(v); }, []);

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => { last.current = point(e.nativeEvent.touches as unknown as Touch[]); },
    onPanResponderMove: (e) => {
      const t = point(e.nativeEvent.touches as unknown as Touch[]);
      const l = last.current;
      last.current = t;
      if (!t || !l || t.n !== l.n) return; // a finger was added or lifted: start again from here
      let v = { ...live.current, ox: live.current.ox + (t.x - l.x), oy: live.current.oy + (t.y - l.y) };
      if (t.n === 2 && l.d > 0) v = zoomBy(v, t.d / l.d, cap.width, cap.height, frame);
      apply(clampView(v, cap.width, cap.height, frame));
    },
    onPanResponderRelease: () => { last.current = null; },
    onPanResponderTerminate: () => { last.current = null; },
  }), [apply, cap.width, cap.height, frame]);

  const s = baseScale(cap.width, cap.height, frame) * view.zoom;
  const finish = () => {
    if (done.current) return;
    done.current = true;
    onDone(cropRect(view, cap.width, cap.height, frame));
  };
  return (
    <Page title="Adjust photo" onClose={onClose}
      footer={<>
        <Btn kind="go" height={72} label="Finish Photo" onPress={finish} />
        <Btn height={56} label="Retake" onPress={onRetake} />
      </>}>
      <T color={colors.muted}>Drag the picture with your finger. Pinch, or use the buttons, to zoom.</T>
      <View style={{ alignItems: 'center' }}>
        <View {...pan.panHandlers} accessibilityLabel="Photo frame"
          style={{ width: frame, height: frame, overflow: 'hidden', borderWidth: 3, borderColor: colors.accent, borderRadius: 8, backgroundColor: '#000' }}>
          <Image source={{ uri: cap.uri }} resizeMode="stretch" pointerEvents="none"
            style={{ position: 'absolute', width: cap.width * s, height: cap.height * s, left: frame / 2 - (cap.width * s) / 2 + view.ox, top: frame / 2 - (cap.height * s) / 2 + view.oy }} />
        </View>
      </View>
      <Row>
        <Btn flex height={64} label="Zoom out" disabled={view.zoom <= 1} onPress={() => apply(zoomBy(view, 1 / 1.25, cap.width, cap.height, frame))} />
        <Btn flex height={64} label="Zoom in" onPress={() => apply(zoomBy(view, 1.25, cap.width, cap.height, frame))} />
      </Row>
    </Page>
  );
}

interface Crop { cap: Captured; onDone(rect: Rect): void; onRetake(): void; onClose(): void }
/** `take` opens the camera or gallery, then our crop screen, and gives back the saved photo (or null if cancelled). Render `element` somewhere in the screen. */
export function usePhotoTaker() {
  const [crop, setCrop] = useState<Crop | null>(null);
  const take = useCallback((source: 'camera' | 'gallery', opts: { size?: number; thumb?: boolean } = {}) =>
    new Promise<SavedPhoto | null>((resolve, reject) => {
      const go = async () => {
        try {
          const cap = await capturePhoto(source);
          if (!cap) return resolve(null);
          setCrop({
            cap,
            onDone: async (rect) => { setCrop(null); try { resolve(await saveCropped(cap, rect, opts)); } catch (e) { reject(e); } },
            onRetake: () => { setCrop(null); go(); },
            onClose: () => { setCrop(null); resolve(null); },
          });
        } catch (e) { reject(e); }
      };
      go();
    }), []);
  return { take, element: crop ? <CropPage key={crop.cap.uri} {...crop} /> : null };
}
