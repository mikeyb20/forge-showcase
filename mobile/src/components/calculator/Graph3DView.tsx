import { useMemo, useRef, useState, type RefObject } from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Svg, { Line, Path, Text as SvgText } from 'react-native-svg';
import { frame3D, type Mesh3D, type Range3D, type Size3D, type View3D } from '@forge/sdk';
import { useTheme } from '../../theme/useTheme.ts';
import { dragTurn, pinchZoom, quadFill, quadPath, startTurn, type TurnGesture } from '../../state/graph3dView.ts';

interface Graph3DViewProps {
  meshes: readonly (Mesh3D | null)[];
  range: Range3D;
  view: View3D;
  /** Called once when a drag or pinch ends, with the view it ended on. */
  onViewChange: (view: View3D) => void;
  /** True while a finger is down, so the caller can draw a coarser mesh. */
  onMovingChange: (moving: boolean) => void;
  /** Each entry's edge colour. */
  colors: readonly string[];
  height: number;
  /** The page ScrollView around the graph: it waits while a drag or pinch is on the graph. */
  scrollRef?: RefObject<unknown>;
}

/**
 * The phone's 3D surface view (E16, D-133). The SDK projects, shades and depth-sorts the mesh
 * (frame3D, as on the web canvas); this paints it back to front as SVG paths, coloured by
 * height between two theme colours. One finger turns, two fingers pinch to zoom.
 */
export function Graph3DView({ meshes, range, view, onViewChange, onMovingChange, colors, height, scrollRef }: Graph3DViewProps) {
  const t = useTheme();
  const [size, setSize] = useState<Size3D>({ width: 360, height });
  // While a finger is down the view lives here and is stored once at the end.
  const [live, setLive] = useState<View3D | null>(null);
  const shown = live ?? view;
  const latest = useRef(shown);
  latest.current = shown;
  const turn = useRef<TurnGesture>(startTurn(view));
  const moved = useRef(false);

  function onLayout(e: LayoutChangeEvent) {
    const { width, height: h } = e.nativeEvent.layout;
    if (width > 0 && h > 0 && (width !== size.width || h !== size.height)) setSize({ width, height: h });
  }

  const begin = () => {
    turn.current = startTurn(latest.current);
    onMovingChange(true);
  };
  const move = (next: View3D) => {
    moved.current = true;
    latest.current = next;
    setLive(next);
  };
  const finish = () => {
    onMovingChange(false);
    if (moved.current) onViewChange(latest.current);
    moved.current = false;
    setLive(null);
  };
  const pan = Gesture.Pan()
    .maxPointers(1)
    .minDistance(2)
    .runOnJS(true)
    .onStart(begin)
    .onUpdate((e) => move(dragTurn(turn.current, e.translationX, e.translationY)))
    .onFinalize(finish);
  const pinch = Gesture.Pinch()
    .runOnJS(true)
    .onStart(begin)
    .onUpdate((e) => move(pinchZoom(turn.current, e.scale)))
    .onFinalize(finish);
  if (scrollRef) {
    const ref = scrollRef as Parameters<typeof pan.blocksExternalGesture>[0];
    pan.blocksExternalGesture(ref);
    pinch.blocksExternalGesture(ref);
  }
  const gesture = Gesture.Simultaneous(pinch, pan);

  const frame = useMemo(() => frame3D(meshes, range, shown, size), [meshes, range, shown, size]);
  const low = t.info;
  const high = t.accent;

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={{ height, backgroundColor: t.surfaceSecondary, borderRadius: t.radMd, overflow: 'hidden' }}
        onLayout={onLayout}
        accessibilityLabel="3D graph. Drag to turn, pinch to zoom."
      >
        <Svg width={size.width} height={size.height}>
          {frame.back.map(([x0, y0, x1, y1], i) => (
            <Line key={`b${i}`} x1={x0} y1={y0} x2={x1} y2={y1} stroke={t.borderDefault} strokeWidth={1} />
          ))}
          {frame.quads.map((q, i) => (
            <Path key={i} d={quadPath(q)} fill={quadFill(q, low, high)} stroke={colors[q.entry] ?? t.borderDefault} strokeOpacity={0.35} strokeWidth={0.5} />
          ))}
          {frame.front.map(([x0, y0, x1, y1], i) => (
            <Line key={`f${i}`} x1={x0} y1={y0} x2={x1} y2={y1} stroke={t.borderDefault} strokeWidth={1} />
          ))}
          {frame.labels.map((l, i) => (
            <SvgText key={`l${i}`} x={l.x} y={l.y + 3} fontSize={10} fill={t.textSecondary} textAnchor={l.axis === 'z' ? 'end' : 'middle'}>
              {l.text}
            </SvgText>
          ))}
        </Svg>
      </View>
    </GestureDetector>
  );
}
