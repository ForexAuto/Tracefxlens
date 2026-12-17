'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

const STORAGE_KEY = 'tracefxlens.scroll-positions.v1';
const MAX_SAVED_ROUTES = 24;

type ScrollPosition = { x: number; y: number; updatedAt: number };
type ScrollPositionMap = Record<string, ScrollPosition>;

function readPositions(): ScrollPositionMap {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as ScrollPositionMap) : {};
  } catch {
    return {};
  }
}

function savePosition(path: string) {
  try {
    const positions = readPositions();
    positions[path] = {
      x: window.scrollX,
      y: window.scrollY,
      updatedAt: Date.now(),
    };

    const trimmed = Object.entries(positions)
      .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
      .slice(0, MAX_SAVED_ROUTES);
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch {
    // Scroll restoration is an enhancement; storage may be unavailable.
  }
}

export function ScrollRestoration() {
  const pathname = usePathname();

  useEffect(() => {
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }

    let activePath = pathname;
    let saveFrame = 0;

    const persistCurrentPosition = () => {
      if (saveFrame) return;
      saveFrame = window.requestAnimationFrame(() => {
        saveFrame = 0;
        savePosition(activePath);
      });
    };

    const persistImmediately = () => savePosition(activePath);

    window.addEventListener('scroll', persistCurrentPosition, { passive: true });
    window.addEventListener('pagehide', persistImmediately);
    window.addEventListener('beforeunload', persistImmediately);

    return () => {
      persistImmediately();
      if (saveFrame) window.cancelAnimationFrame(saveFrame);
      window.removeEventListener('scroll', persistCurrentPosition);
      window.removeEventListener('pagehide', persistImmediately);
      window.removeEventListener('beforeunload', persistImmediately);
    };
  }, [pathname]);

  useEffect(() => {
    if (!pathname || window.location.hash) return;

    let cancelled = false;
    let userMoved = false;
    let observer: ResizeObserver | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let firstFrame = 0;
    let secondFrame = 0;

    const saved = readPositions()[pathname];
    if (!saved || (!saved.x && !saved.y)) return;

    const markUserMovement = () => {
      userMoved = true;
      cleanup();
    };

    const cleanup = () => {
      if (observer) observer.disconnect();
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (firstFrame) window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
      window.removeEventListener('wheel', markUserMovement);
      window.removeEventListener('touchstart', markUserMovement);
      window.removeEventListener('keydown', markUserMovement);
    };

    const restore = () => {
      if (cancelled || userMoved) return;
      window.scrollTo({ left: saved.x, top: saved.y, behavior: 'auto' });
      cleanup();
    };

    const canRestoreWithoutClamping = () =>
      document.documentElement.scrollHeight >= saved.y + window.innerHeight - 2;

    window.addEventListener('wheel', markUserMovement, { passive: true });
    window.addEventListener('touchstart', markUserMovement, { passive: true });
    window.addEventListener('keydown', markUserMovement);

    firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        if (canRestoreWithoutClamping()) {
          restore();
          return;
        }

        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(() => {
            if (canRestoreWithoutClamping()) restore();
          });
          observer.observe(document.documentElement);
          if (document.body) observer.observe(document.body);
        }

        fallbackTimer = setTimeout(restore, 1800);
      });
    });

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [pathname]);

  return null;
}
