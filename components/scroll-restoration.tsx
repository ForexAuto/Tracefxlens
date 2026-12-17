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
  if (!path) return;
  try {
    const positions = readPositions();
    positions[path] = { x: window.scrollX, y: window.scrollY, updatedAt: Date.now() };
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

  // Save before Next.js processes an internal navigation. Its default behavior
  // may scroll to the top before the outgoing route's effect cleanup runs.
  useEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';

    let saveFrame = 0;
    const saveCurrent = () => savePosition(pathname);

    const onScroll = () => {
      if (saveFrame) return;
      saveFrame = window.requestAnimationFrame(() => {
        saveFrame = 0;
        saveCurrent();
      });
    };

    const onDocumentClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target === '_blank' || anchor.hasAttribute('download')) return;

      const destination = new URL(anchor.href, window.location.href);
      if (destination.origin !== window.location.origin || destination.pathname === pathname) return;
      saveCurrent();
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('click', onDocumentClick, true);
    window.addEventListener('pagehide', saveCurrent);
    window.addEventListener('beforeunload', saveCurrent);

    return () => {
      // Do not save here: Next.js may already have reset scroll during navigation.
      if (saveFrame) window.cancelAnimationFrame(saveFrame);
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('click', onDocumentClick, true);
      window.removeEventListener('pagehide', saveCurrent);
      window.removeEventListener('beforeunload', saveCurrent);
    };
  }, [pathname]);

  useEffect(() => {
    if (!pathname || window.location.hash) return;

    let cancelled = false;
    let userMoved = false;
    let observer: ResizeObserver | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let frame = 0;

    const saved = readPositions()[pathname];
    if (!saved || (!saved.x && !saved.y)) return;

    const cleanup = () => {
      if (observer) observer.disconnect();
      if (retryTimer) clearTimeout(retryTimer);
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('wheel', onUserInput);
      window.removeEventListener('touchstart', onUserInput);
      window.removeEventListener('pointerdown', onUserInput);
      window.removeEventListener('keydown', onUserInput);
    };

    const onUserInput = () => {
      userMoved = true;
      cleanup();
    };

    const restore = () => {
      if (cancelled || userMoved) return;
      const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const maxX = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
      // Wait for asynchronously rendered page content instead of restoring to a
      // clamped position near the top.
      if (saved.y > maxY + 2 && retryTimer === null) {
        observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
          if (saved.y <= document.documentElement.scrollHeight - window.innerHeight + 2) {
            if (observer) observer.disconnect();
            observer = null;
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = null;
            frame = window.requestAnimationFrame(() => window.scrollTo({ left: Math.min(saved.x, maxX), top: saved.y, behavior: 'auto' }));
          }
        }) : null;
        if (observer) {
          observer.observe(document.documentElement);
          observer.observe(document.body);
        }
        retryTimer = setTimeout(() => {
          if (observer) observer.disconnect();
          observer = null;
          retryTimer = null;
          if (!cancelled && !userMoved) window.scrollTo({ left: saved.x, top: Math.min(saved.y, Math.max(0, document.documentElement.scrollHeight - window.innerHeight)), behavior: 'auto' });
          cleanup();
        }, 2500);
        return;
      }
      window.scrollTo({ left: Math.min(saved.x, maxX), top: Math.min(saved.y, maxY), behavior: 'auto' });
      cleanup();
    };

    window.addEventListener('wheel', onUserInput, { passive: true });
    window.addEventListener('touchstart', onUserInput, { passive: true });
    window.addEventListener('pointerdown', onUserInput, { passive: true });
    window.addEventListener('keydown', onUserInput);

    frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(restore);
    });

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [pathname]);

  return null;
}
