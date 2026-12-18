'use client';

import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Pause, Play } from '@/components/ui/icons';
import { formatSeconds } from '@/lib/cam/nc-programs';

export const PLAYBACK_SPEEDS = [1, 10, 60, 600] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

export interface ToolpathPlaybackState {
  t: number;
  setT: (t: number) => void;
  playing: boolean;
  setPlaying: (playing: boolean) => void;
  speed: PlaybackSpeed;
  setSpeed: (speed: PlaybackSpeed) => void;
  clock: { t: number };
}

export function useToolpathPlayback(total: number): ToolpathPlaybackState {
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(60);
  const tRef = useRef(t);
  const clock = useRef({ t: 0 }).current;
  useEffect(() => {
    tRef.current = t;
    clock.t = t;
  }, [t, clock]);
  useEffect(() => {
    if (!playing || total <= 0) return;
    let frame = 0;
    let last = performance.now();
    let shownAt = 0;
    const tick = (now: number) => {
      const next = Math.min(tRef.current + ((now - last) / 1000) * speed, total);
      last = now;
      tRef.current = next;
      clock.t = next;
      if (now - shownAt >= 100 || next >= total) {
        shownAt = now;
        setT(next);
      }
      if (next >= total) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [playing, speed, total, clock]);
  return { t, setT, playing, setPlaying, speed, setSpeed, clock };
}

export function PlaybackTransport({
  playback,
  total,
}: {
  playback: ToolpathPlaybackState;
  total: number;
}) {
  const { t, setT, playing, setPlaying } = playback;
  return (
    <div className="flex items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-6 w-6 p-0"
        aria-label={playing ? 'Pause' : 'Play'}
        onClick={() => {
          if (t >= total) setT(0);
          setPlaying(!playing);
        }}
      >
        {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
      </Button>
      <input
        type="range"
        min={0}
        max={total}
        step={Math.max(total / 1000, 0.01)}
        value={t}
        aria-label="Machine time shown"
        className="min-w-0 flex-1"
        onChange={(e) => {
          setPlaying(false);
          setT(Number(e.target.value));
        }}
      />
      <span className="shrink-0 tabular-nums">
        {formatSeconds(t)} / {formatSeconds(total)}
      </span>
    </div>
  );
}

export function PlaybackSpeedSelect({ playback }: { playback: ToolpathPlaybackState }) {
  return (
    <label className="flex items-center gap-1">
      Speed
      <select
        className="rounded border border-border bg-background px-1 py-0.5"
        value={playback.speed}
        onChange={(e) => {
          playback.setSpeed(Number(e.target.value) as PlaybackSpeed);
        }}
      >
        {PLAYBACK_SPEEDS.map((s) => (
          <option key={s} value={s}>
            ×{s}
          </option>
        ))}
      </select>
    </label>
  );
}
