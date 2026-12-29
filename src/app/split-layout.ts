/**
 * Pure, testable side-by-side split-pane geometry resolver for wide & unfolded displays
 * (unfolded Apple iPhone Duo inner display, Android foldables, iPad, and desktop browsers).
 * Mirrors `SplitLayoutSpec` in `ios/Interleaf/Core/ReaderStore.swift` 1:1.
 *
 * Narrow / folded viewports (`< 600px`) automatically fall back to clean single-pane
 * Reader or Raw while preserving armed `"split"` state for seamless fold/unfold transitions.
 * On foldable browsers exposing the W3C Viewport Segments API (`window.viewport.segments`),
 * the default 50/50 split snaps automatically onto the physical hardware hinge.
 */

export type SplitViewMode = "reader" | "raw" | "split";
export type SplitRawSide = "leading" | "trailing";

export const MIN_SPLIT_WIDTH = 600;
export const MIN_PANE_WIDTH = 260;
export const DIVIDER_WIDTH = 1;
export const DEFAULT_SPLIT_RATIO = 0.5;
export const MIN_SPLIT_RATIO = 0.28;
export const MAX_SPLIT_RATIO = 0.72;
export const CENTER_SNAP_TOLERANCE = 0.015;

export interface HardwareHingeGeometry {
  readonly leftPaneRatio: number;
  readonly hingeGapPx: number;
}

export interface ResolvedSplitLayout {
  readonly canSplit: boolean;
  readonly isSplitActive: boolean;
  readonly effectiveSingleMode: "reader" | "raw";
  readonly showsReader: boolean;
  readonly showsRaw: boolean;
  readonly clampedReaderRatio: number;
  /** Fraction `[0, 1]` of usable width occupied by the visual left pane. */
  readonly leftFraction: number;
  /** Gap width in px for the center crease (`1px` normal, or hardware hinge width when snapped). */
  readonly dividerWidthPx: number;
  /** True when aligned to a physical horizontal viewport-segment fold crease. */
  readonly snappedToHardwareHinge: boolean;
}

export function supportsSplit(viewportWidth: number): boolean {
  return Number.isFinite(viewportWidth) && viewportWidth >= MIN_SPLIT_WIDTH;
}

export function clampSplitRatio(ratio: number, viewportWidth: number): number {
  const safeRatio = Number.isFinite(ratio) ? ratio : DEFAULT_SPLIT_RATIO;
  if (!Number.isFinite(viewportWidth) || viewportWidth <= DIVIDER_WIDTH) {
    return DEFAULT_SPLIT_RATIO;
  }
  const usable = viewportWidth - DIVIDER_WIDTH;
  const minFromWidth = MIN_PANE_WIDTH / usable;
  const lower = Math.min(0.5, Math.max(MIN_SPLIT_RATIO, minFromWidth));
  const upper = Math.max(0.5, Math.min(MAX_SPLIT_RATIO, 1 - minFromWidth));
  return Math.min(upper, Math.max(lower, safeRatio));
}

export function splitRatioForDividerX(
  x: number,
  rawSide: SplitRawSide,
  viewportWidth: number,
  snapToCenter = true,
  hinge?: HardwareHingeGeometry | null,
): number {
  const usable = Math.max(1, viewportWidth - DIVIDER_WIDTH);
  const leftFraction = x / usable;
  const rawReaderFraction = rawSide === "trailing" ? leftFraction : 1 - leftFraction;
  const clamped = clampSplitRatio(rawReaderFraction, viewportWidth);
  const targetDefault =
    hinge && rawSide === "trailing"
      ? hinge.leftPaneRatio
      : hinge && rawSide === "leading"
        ? 1 - hinge.leftPaneRatio
        : DEFAULT_SPLIT_RATIO;
  if (snapToCenter && Math.abs(clamped - targetDefault) <= CENTER_SNAP_TOLERANCE) {
    return DEFAULT_SPLIT_RATIO;
  }
  return Math.round(clamped * 10000) / 10000;
}

/**
 * Reads W3C Visual/Viewport Segments (`window.viewport.segments`) when present on
 * dual-screen / foldable browsers (Chrome/Edge Foldables, future Safari Duo WebKit).
 * Returns `null` on single-segment displays.
 */
export function detectHardwareHinge(): HardwareHingeGeometry | null {
  if (typeof window === "undefined") return null;
  const vp = (window as unknown as {
    viewport?: {
      segments?: ReadonlyArray<{
        left: number;
        top: number;
        right: number;
        width: number;
        height: number;
      }>;
    };
  }).viewport;
  const segs = vp?.segments;
  if (!segs || segs.length !== 2) return null;
  const [a, b] = segs;
  // Side-by-side horizontal segments (book posture)
  const leftSeg = a.left <= b.left ? a : b;
  const rightSeg = a.left <= b.left ? b : a;
  if (Math.abs(leftSeg.top - rightSeg.top) > 8) return null;
  if (rightSeg.left < leftSeg.right - 2) return null;
  const totalWidth = Math.max(1, rightSeg.right - leftSeg.left);
  const hingeGapPx = Math.max(DIVIDER_WIDTH, Math.round(rightSeg.left - leftSeg.right));
  const usable = Math.max(1, totalWidth - hingeGapPx);
  const leftPaneRatio = clampSplitRatio(leftSeg.width / usable, totalWidth);
  return { leftPaneRatio, hingeGapPx };
}

export function resolveSplitLayout(params: {
  readonly viewMode: SplitViewMode;
  readonly rawSide: SplitRawSide;
  readonly readerRatio: number;
  readonly compactFallbackPane: "reader" | "raw";
  readonly viewportWidth: number;
  readonly hinge?: HardwareHingeGeometry | null;
}): ResolvedSplitLayout {
  const { viewMode, rawSide, readerRatio, compactFallbackPane, viewportWidth, hinge = null } = params;
  const canSplit = supportsSplit(viewportWidth);
  const normalizedFallback: "reader" | "raw" = compactFallbackPane === "raw" ? "raw" : "reader";

  if (viewMode !== "split" || !canSplit) {
    const effectiveSingleMode: "reader" | "raw" = viewMode === "split" ? normalizedFallback : viewMode;
    const clampedReaderRatio = clampSplitRatio(readerRatio, Math.max(viewportWidth, MIN_SPLIT_WIDTH));
    return {
      canSplit,
      isSplitActive: false,
      effectiveSingleMode,
      showsReader: effectiveSingleMode === "reader",
      showsRaw: effectiveSingleMode === "raw",
      clampedReaderRatio,
      leftFraction: rawSide === "trailing" ? clampedReaderRatio : 1 - clampedReaderRatio,
      dividerWidthPx: DIVIDER_WIDTH,
      snappedToHardwareHinge: false,
    };
  }

  const clampedReaderRatio = clampSplitRatio(readerRatio, viewportWidth);
  const isAtDefaultCenter = Math.abs(clampedReaderRatio - DEFAULT_SPLIT_RATIO) <= CENTER_SNAP_TOLERANCE;
  if (hinge && isAtDefaultCenter) {
    const leftFraction = clampSplitRatio(hinge.leftPaneRatio, viewportWidth);
    return {
      canSplit: true,
      isSplitActive: true,
      effectiveSingleMode: normalizedFallback,
      showsReader: true,
      showsRaw: true,
      clampedReaderRatio: rawSide === "trailing" ? leftFraction : 1 - leftFraction,
      leftFraction,
      dividerWidthPx: Math.max(DIVIDER_WIDTH, hinge.hingeGapPx),
      snappedToHardwareHinge: true,
    };
  }

  const leftFraction = rawSide === "trailing" ? clampedReaderRatio : 1 - clampedReaderRatio;
  return {
    canSplit: true,
    isSplitActive: true,
    effectiveSingleMode: normalizedFallback,
    showsReader: true,
    showsRaw: true,
    clampedReaderRatio,
    leftFraction,
    dividerWidthPx: DIVIDER_WIDTH,
    snappedToHardwareHinge: false,
  };
}
