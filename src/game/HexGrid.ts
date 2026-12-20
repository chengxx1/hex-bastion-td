import {
  BUILDABLE_PAD_COORDS,
  GRID_COLS,
  GRID_ROWS,
  OMITTED_CORNER_KEYS,
  PATH_HEXES,
} from './config';
import { BoardPoint, HexCoord, HexTile, LayoutMode, ScreenPoint } from './types';

export const SQRT3 = Math.sqrt(3);

export function hexKey(col: number, row: number): string {
  return `${col},${row}`;
}

/**
 * Odd-q flat-top hex center in canonical unit-radius board space.
 * Hex radius = 1.0, center-to-center neighbor distance = sqrt(3).
 */
export function hexToBoard(col: number, row: number): BoardPoint {
  return {
    bx: col * 1.5,
    by: (row + (col % 2 === 1 ? 0.5 : 0)) * SQRT3,
  };
}

export interface BoardViewportTransform {
  layoutMode: LayoutMode;
  scale: number; // px per canonical unit (= hex outer radius in CSS px)
  centerX: number;
  centerY: number;
  midBx: number;
  midBy: number;
  angleOffset: number; // 0 in landscape, +PI/2 in portrait
}

export class HexBoardLayout {
  public readonly tiles: HexTile[] = [];
  public readonly tileByKey = new Map<string, HexTile>();
  public readonly padTiles: HexTile[] = [];
  public readonly pathPoints: BoardPoint[] = [];
  public readonly pathCumulativeDist: number[] = [];
  public readonly totalPathLength: number = 0;

  public readonly minBx: number;
  public readonly maxBx: number;
  public readonly minBy: number;
  public readonly maxBy: number;

  public transform: BoardViewportTransform = {
    layoutMode: 'landscape',
    scale: 42,
    centerX: 640,
    centerY: 360,
    midBx: 7.5,
    midBy: 5.0,
    angleOffset: 0,
  };

  constructor() {
    const pathIndexMap = new Map<string, number>();
    PATH_HEXES.forEach((coord, idx) => {
      pathIndexMap.set(hexKey(coord.col, coord.row), idx);
    });

    const padPriorityMap = new Map<string, number>();
    BUILDABLE_PAD_COORDS.forEach((coord, idx) => {
      padPriorityMap.set(hexKey(coord.col, coord.row), idx);
    });

    let minBx = Infinity;
    let maxBx = -Infinity;
    let minBy = Infinity;
    let maxBy = -Infinity;

    for (let col = 0; col < GRID_COLS; col++) {
      for (let row = 0; row < GRID_ROWS; row++) {
        const key = hexKey(col, row);
        if (OMITTED_CORNER_KEYS.has(key)) continue;

        const { bx, by } = hexToBoard(col, row);
        const pathIdx = pathIndexMap.get(key) ?? -1;
        const padPriority = padPriorityMap.get(key);

        let kind: HexTile['kind'] = 'void';
        if (pathIdx === 0) kind = 'spawn';
        else if (pathIdx === PATH_HEXES.length - 1) kind = 'bastion';
        else if (pathIdx > 0) kind = 'path';
        else if (padPriority !== undefined) kind = 'pad';

        const tile: HexTile = {
          id: kind === 'pad' ? `pad-${col}-${row}` : `hex-${col}-${row}`,
          col,
          row,
          bx,
          by,
          kind,
          pathIndex: pathIdx,
          priority: padPriority ?? 999,
        };

        this.tiles.push(tile);
        this.tileByKey.set(key, tile);

        if (kind === 'pad') {
          this.padTiles.push(tile);
        }

        // Compute tight bounding box across all active tiles (path + pads) so board fills screen cleanly
        if (kind !== 'void') {
          minBx = Math.min(minBx, bx - 1.04);
          maxBx = Math.max(maxBx, bx + 1.04);
          minBy = Math.min(minBy, by - SQRT3 * 0.54);
          maxBy = Math.max(maxBy, by + SQRT3 * 0.54);
        }
      }
    }

    // Sort pads in exact strategic priority order
    this.padTiles.sort((a, b) => a.priority - b.priority);

    this.minBx = minBx;
    this.maxBx = maxBx;
    this.minBy = minBy;
    this.maxBy = maxBy;

    // Precompute canonical polyline & cumulative distances for smooth enemy travel
    let accum = 0;
    for (let i = 0; i < PATH_HEXES.length; i++) {
      const pt = hexToBoard(PATH_HEXES[i].col, PATH_HEXES[i].row);
      this.pathPoints.push(pt);
      if (i > 0) {
        const prev = this.pathPoints[i - 1];
        accum += Math.hypot(pt.bx - prev.bx, pt.by - prev.by);
      }
      this.pathCumulativeDist.push(accum);
    }
    this.totalPathLength = accum;
  }

  /**
   * Computes exact board-to-screen isometric transform strictly inside the safe play rect
   * between top HUD and bottom dock so ZERO hex pads clip or overlap UI controls.
   */
  public fitToViewport(
    viewportWidth: number,
    viewportHeight: number,
    safeTop: number,
    safeBottom: number,
    safeMarginX = 14,
  ): LayoutMode {
    const layoutMode: LayoutMode = viewportHeight > viewportWidth * 1.02 ? 'portrait' : 'landscape';

    const availW = Math.max(160, viewportWidth - safeMarginX * 2);
    const availH = Math.max(180, viewportHeight - safeTop - safeBottom);

    const spanBx = this.maxBx - this.minBx;
    const spanBy = this.maxBy - this.minBy;
    const midBx = (this.minBx + this.maxBx) * 0.5;
    const midBy = (this.minBy + this.maxBy) * 0.5;

    let scale: number;
    let angleOffset: number;
    if (layoutMode === 'landscape') {
      scale = Math.min(availW / spanBx, availH / spanBy);
      angleOffset = 0;
    } else {
      // +90° clockwise rotation: canonical X flows Top -> Bottom, canonical Y spans Right -> Left
      scale = Math.min(availW / spanBy, availH / spanBx);
      angleOffset = Math.PI * 0.5;
    }

    scale = Math.max(16, Math.min(64, scale));

    this.transform = {
      layoutMode,
      scale,
      centerX: viewportWidth * 0.5,
      centerY: safeTop + availH * 0.5,
      midBx,
      midBy,
      angleOffset,
    };

    return layoutMode;
  }

  public boardToScreen(bx: number, by: number): ScreenPoint {
    const t = this.transform;
    const dx = bx - t.midBx;
    const dy = by - t.midBy;
    if (t.layoutMode === 'landscape') {
      return {
        x: t.centerX + dx * t.scale,
        y: t.centerY + dy * t.scale,
      };
    }
    // Pure +90° clockwise rotation (orientation-preserving isometry)
    return {
      x: t.centerX - dy * t.scale,
      y: t.centerY + dx * t.scale,
    };
  }

  public screenToBoard(sx: number, sy: number): BoardPoint {
    const t = this.transform;
    const dx = (sx - t.centerX) / t.scale;
    const dy = (sy - t.centerY) / t.scale;
    if (t.layoutMode === 'landscape') {
      return {
        bx: t.midBx + dx,
        by: t.midBy + dy,
      };
    }
    // Inverse of +90° clockwise rotation
    return {
      bx: t.midBx + dy,
      by: t.midBy - dx,
    };
  }

  /**
   * Generous hit-test finding the closest buildable hex pad within hex radius (0.98 canonical units).
   */
  public hitTestPad(sx: number, sy: number): HexTile | null {
    const { bx, by } = this.screenToBoard(sx, sy);
    let best: HexTile | null = null;
    let bestDistSq = 0.96 * 0.96; // covers full interior + slight forgiving rim
    for (const pad of this.padTiles) {
      const dx = bx - pad.bx;
      const dy = by - pad.by;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = pad;
      }
    }
    return best;
  }

  /**
   * Samples exact position and tangent heading along the canonical energy conduit polyline.
   */
  public samplePath(dist: number): { bx: number; by: number; angle: number; done: boolean } {
    if (dist <= 0) {
      const p0 = this.pathPoints[0];
      const p1 = this.pathPoints[1];
      return { bx: p0.bx, by: p0.by, angle: Math.atan2(p1.by - p0.by, p1.bx - p0.bx), done: false };
    }
    if (dist >= this.totalPathLength) {
      const last = this.pathPoints[this.pathPoints.length - 1];
      const prev = this.pathPoints[this.pathPoints.length - 2];
      return {
        bx: last.bx,
        by: last.by,
        angle: Math.atan2(last.by - prev.by, last.bx - prev.bx),
        done: true,
      };
    }

    // Binary or linear scan over 22 segments (super fast)
    for (let i = 1; i < this.pathCumulativeDist.length; i++) {
      if (dist <= this.pathCumulativeDist[i]) {
        const segStart = this.pathCumulativeDist[i - 1];
        const segLen = this.pathCumulativeDist[i] - segStart;
        const t = segLen > 0 ? (dist - segStart) / segLen : 0;
        const a = this.pathPoints[i - 1];
        const b = this.pathPoints[i];
        return {
          bx: a.bx + (b.bx - a.bx) * t,
          by: a.by + (b.by - a.by) * t,
          angle: Math.atan2(b.by - a.by, b.bx - a.bx),
          done: false,
        };
      }
    }

    const last = this.pathPoints[this.pathPoints.length - 1];
    return { bx: last.bx, by: last.by, angle: 0, done: true };
  }
}

/**
 * Traces a regular hexagon path on a 2D canvas context.
 * Uses flat-top in landscape (angleOffset=0) and pointy-top in portrait (angleOffset=PI/2).
 */
export function traceHexPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  angleOffset: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = angleOffset + (i * Math.PI) / 3;
    const vx = cx + Math.cos(a) * radius;
    const vy = cy + Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(vx, vy);
    else ctx.lineTo(vx, vy);
  }
  ctx.closePath();
}

export function getSpawnCoord(): HexCoord {
  return PATH_HEXES[0];
}

export function getBastionCoord(): HexCoord {
  return PATH_HEXES[PATH_HEXES.length - 1];
}
