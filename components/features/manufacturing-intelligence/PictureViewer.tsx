'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Scan, ZoomIn, ZoomOut } from '@/components/ui/icons';
import {
  FIT,
  MAX_SCALE,
  MIN_SCALE,
  STEP,
  inSight,
  moved,
  scaleLabel,
  zoomed,
  type PictureView,
  type Size,
} from '@/lib/viewer/picture-view';

export function PictureViewer({ src, name }: { src: string; name: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<PictureView>(FIT);
  const [dragging, setDragging] = useState(false);
  const size = useCallback(
    (): Size => ({
      width: box.current?.clientWidth ?? 0,
      height: box.current?.clientHeight ?? 0,
    }),
    [],
  );

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const frame = element.getBoundingClientRect();
      const about = {
        x: event.clientX - frame.left - frame.width / 2,
        y: event.clientY - frame.top - frame.height / 2,
      };
      setView((current) =>
        zoomed(
          current,
          event.deltaY < 0 ? STEP : 1 / STEP,
          { width: frame.width, height: frame.height },
          about,
        ),
      );
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
    };
  }, []);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const watch = new ResizeObserver(() => {
      setView((current) =>
        inSight(current, { width: element.clientWidth, height: element.clientHeight }),
      );
    });
    watch.observe(element);
    return () => {
      watch.disconnect();
    };
  }, []);

  const zoom = (factor: number) => {
    setView((current) => zoomed(current, factor, size()));
  };
  const movable = view.scale > 1;

  return (
    <div className="relative h-full w-full bg-muted/30">
      <div
        ref={box}
        role="img"
        aria-label={name}
        tabIndex={0}
        className={`h-full w-full touch-none select-none overflow-hidden outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${movable ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : ''}`}
        onPointerDown={(event) => {
          if (movable) {
            event.currentTarget.setPointerCapture(event.pointerId);
            setDragging(true);
          }
        }}
        onPointerMove={(event) => {
          if (dragging)
            setView((current) =>
              moved(current, event.movementX, event.movementY, size()),
            );
        }}
        onPointerUp={() => {
          setDragging(false);
        }}
        onPointerCancel={() => {
          setDragging(false);
        }}
        onDoubleClick={() => {
          setView(FIT);
        }}
        onKeyDown={(event) => {
          if (event.key === '+' || event.key === '=') zoom(STEP);
          else if (event.key === '-') zoom(1 / STEP);
          else if (event.key === '0') setView(FIT);
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a blob of the person's own file: there is nothing for the image optimizer to fetch */}
        <img
          src={src}
          alt=""
          draggable={false}
          className="h-full w-full object-contain"
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            transition: dragging ? 'none' : 'transform 120ms ease-out',
          }}
        />
      </div>
      <div className="absolute bottom-3 right-3 flex items-center gap-0.5 rounded-full border border-border bg-card/95 p-1 shadow-sm">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 rounded-full"
          aria-label="Zoom out"
          title="Zoom out (-)"
          disabled={view.scale <= MIN_SCALE}
          onClick={() => {
            zoom(1 / STEP);
          }}
        >
          <ZoomOut className="h-4 w-4" />
        </Button>
        <span
          className="min-w-11 text-center text-xs tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {scaleLabel(view)}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 rounded-full"
          aria-label="Zoom in"
          title="Zoom in (+)"
          disabled={view.scale >= MAX_SCALE}
          onClick={() => {
            zoom(STEP);
          }}
        >
          <ZoomIn className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 rounded-full"
          aria-label="Fit the picture to the panel"
          title="Fit (0, or double-click)"
          disabled={view.scale === 1 && view.x === 0 && view.y === 0}
          onClick={() => {
            setView(FIT);
          }}
        >
          <Scan className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
