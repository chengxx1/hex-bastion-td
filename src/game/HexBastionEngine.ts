import { soundEngine } from '../audio/SoundEngine';
import {
  buildWaveQueue,
  EARLY_WAVE_BONUS_GOLD,
  ENEMY_ARCHETYPES,
  FIRST_WAVE_DELAY_SEC,
  INTER_WAVE_DELAY_SEC,
  MAX_CORE_HP,
  SELL_REFUND_RATIO,
  STARTING_GOLD,
  TURRET_SPECS,
  WaveSpawnEntry,
} from './config';
import { HexBoardLayout, SQRT3, traceHexPath } from './HexGrid';
import {
  BannerNotice,
  BeamEffect,
  Enemy,
  FloatingText,
  GameDebugState,
  GamePhase,
  GameSnapshot,
  HexTile,
  LayoutMode,
  Particle,
  Projectile,
  SelectedTowerInfo,
  ShockwaveEffect,
  Tower,
  TurretType,
} from './types';

export interface EngineCallbacks {
  onFirstFrameRendered: () => void;
  onStateChange: (snapshot: GameSnapshot) => void;
  onScoreMilestone: (score: number, bestScore: number, bestWave: number, isNewBest: boolean) => void;
  onGameOver: (score: number, bestScore: number, bestWave: number) => void;
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function normalizeAngleDiff(target: number, current: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

/**
 * Shortest distance from point (px, py) to segment (x1, y1)-(x2, y2).
 */
function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

export class HexBastionEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private callbacks: EngineCallbacks;
  private board = new HexBoardLayout();

  private rafId = 0;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private firstFrameSignaled = false;
  private viewportW = 1280;
  private viewportH = 720;
  private dpr = 1;
  private layoutMode: LayoutMode = 'landscape';

  // Core game state
  private phase: GamePhase = 'title';
  private phaseBeforeHostPause: GamePhase = 'title';
  private pausedByHost = false;

  private score = 0;
  private bestScore = 0;
  private bestWave = 0;
  private wave = 0;
  private gold = STARTING_GOLD;
  private coreHp = MAX_CORE_HP;
  private kills = 0;
  private speedMultiplier: 1 | 2 = 1;
  private selectedBuildType: TurretType = 'pulse';
  private selectedTowerId: string | null = null;
  private hoveredPadId: string | null = null;

  // Entities
  private towers: Tower[] = [];
  private towerByPadId = new Map<string, Tower>();
  private enemies: Enemy[] = [];
  private projectiles: Projectile[] = [];
  private beams: BeamEffect[] = [];
  private shockwaves: ShockwaveEffect[] = [];
  private particles: Particle[] = [];
  private floatingTexts: FloatingText[] = [];

  private nextEnemyId = 1;
  private nextProjectileId = 1;
  private nextTowerSeq = 1;

  // Wave manager
  private waveActive = false;
  private spawnQueue: WaveSpawnEntry[] = [];
  private spawnTimer = 0;
  private nextWaveCountdown = FIRST_WAVE_DELAY_SEC;

  // Game feel (trauma camera shake, real-time hit-stop, bastion hit recoil)
  private trauma = 0;
  private shakeClock = 0;
  private hitStopUntilMs = 0;
  private bastionHitFlash = 0;
  private bastionPulse = 0;

  // Banner notifications
  private bannerSeq = 1;
  private activeBanner: BannerNotice | null = null;
  private bannerTimer = 0;

  // Throttled HUD sync while idle/countdown
  private lastUiSyncMs = 0;
  private uiDirty = true;

  // Bound listeners
  private onResizeBound: () => void;
  private onPointerMoveBound: (e: PointerEvent) => void;
  private onPointerDownBound: (e: PointerEvent) => void;
  private onPointerLeaveBound: () => void;

  constructor(canvas: HTMLCanvasElement, callbacks: EngineCallbacks) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Unable to initialize 2D canvas context');
    this.ctx = ctx;
    this.callbacks = callbacks;

    this.onResizeBound = () => this.resize();
    this.onPointerMoveBound = (e) => this.handlePointerMove(e);
    this.onPointerDownBound = (e) => this.handlePointerDown(e);
    this.onPointerLeaveBound = () => {
      this.hoveredPadId = null;
    };

    window.addEventListener('resize', this.onResizeBound);
    this.canvas.addEventListener('pointermove', this.onPointerMoveBound);
    this.canvas.addEventListener('pointerdown', this.onPointerDownBound);
    this.canvas.addEventListener('pointerleave', this.onPointerLeaveBound);

    this.resize();
  }

  public start(): void {
    // Paint the very first frame immediately and trigger ytSdk.firstFrameReady()
    this.render();
    if (!this.firstFrameSignaled) {
      this.firstFrameSignaled = true;
      this.callbacks.onFirstFrameRendered();
    }
    this.emitState();

    this.lastFrameMs = performance.now();
    const tick = (nowMs: number): void => {
      this.rafId = window.requestAnimationFrame(tick);
      const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;

      this.update(rawDt, nowMs);
      this.render();

      if (this.uiDirty || nowMs - this.lastUiSyncMs >= 120) {
        this.emitState();
        this.lastUiSyncMs = nowMs;
        this.uiDirty = false;
      }
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  public setInitialProgress(bestScore: number, bestWave: number): void {
    this.bestScore = Math.max(this.bestScore, bestScore);
    this.bestWave = Math.max(this.bestWave, bestWave);
    this.uiDirty = true;
    this.emitState();
  }

  public resize(): void {
    const w = Math.max(320, window.innerWidth);
    const h = Math.max(360, window.innerHeight);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.viewportW = w;
    this.viewportH = h;

    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;

    const portrait = h > w * 1.02;
    const hudRoot = document.getElementById('hud-root');
    if (hudRoot) {
      hudRoot.dataset.layout = portrait ? 'portrait' : 'landscape';
    }

    // Measure actual top bar and reserve clean clearance for dock + compact inspector
    const topEl = document.getElementById('hud-top');
    const topRect = topEl?.getBoundingClientRect();

    const safeTop = Math.max(portrait ? 108 : 66, (topRect?.height ?? (portrait ? 80 : 56)) + (portrait ? 28 : 10));
    const safeBottom = portrait ? 138 : 140;
    const safeMarginX = portrait ? 10 : 18;

    this.layoutMode = this.board.fitToViewport(w, h, safeTop, safeBottom, safeMarginX);
    this.uiDirty = true;
  }

  public startGame(): void {
    if (this.pausedByHost) return;
    soundEngine.unlock();
    soundEngine.playUiClick();
    this.resetRunState();
    this.phase = 'playing';
    this.showBanner('DEPLOY TURRETS — WAVE 1 INCOMING', 'info', 2.2);
    this.emitState();
    // Re-measure HUD in case layout settled after opening
    this.resize();
  }

  public restartGame(): void {
    // Mandatory YouTube Playables guard: never restart while paused by YouTube host
    if (this.pausedByHost) return;
    soundEngine.unlock();
    soundEngine.playUiClick();
    this.resetRunState();
    this.phase = 'playing';
    soundEngine.setPaused(false);
    this.showBanner('SECTOR RESET — WAVE 1 INCOMING', 'info', 2.0);
    this.emitState();
    this.resize();
  }

  public toggleUserPause(): void {
    if (this.pausedByHost) return;
    if (this.phase === 'playing') {
      this.phase = 'paused';
      soundEngine.playUiClick();
      soundEngine.setPaused(true);
      this.emitState();
    } else if (this.phase === 'paused') {
      this.phase = 'playing';
      soundEngine.setPaused(false);
      soundEngine.unlock();
      soundEngine.playUiClick();
      this.emitState();
    }
  }

  public setHostPaused(paused: boolean): void {
    if (paused) {
      if (!this.pausedByHost) {
        this.phaseBeforeHostPause = this.phase;
      }
      this.pausedByHost = true;
      this.phase = 'paused';
      soundEngine.setPaused(true);
      this.emitState();
    } else {
      if (!this.pausedByHost) return;
      this.pausedByHost = false;
      this.phase = this.phaseBeforeHostPause;
      soundEngine.setPaused(this.phase === 'paused');
      this.emitState();
    }
  }

  public selectBuildType(type: TurretType): void {
    if (this.phase !== 'playing') return;
    soundEngine.unlock();
    this.selectedBuildType = type;
    this.selectedTowerId = null;
    soundEngine.playUiClick();
    this.emitState();
  }

  public closeTowerInspector(): void {
    if (this.selectedTowerId !== null) {
      this.selectedTowerId = null;
      this.emitState();
    }
  }

  public toggleSpeed(): void {
    if (this.phase !== 'playing') return;
    soundEngine.unlock();
    this.speedMultiplier = this.speedMultiplier === 1 ? 2 : 1;
    soundEngine.playUiClick();
    this.emitState();
  }

  public triggerNextWaveEarly(): void {
    if (this.phase !== 'playing') return;
    if (this.waveActive) return;
    soundEngine.unlock();

    // Award early-launch bonus when launching Wave 2+ early
    if (this.wave >= 1 && this.nextWaveCountdown > 0.3) {
      this.gold += EARLY_WAVE_BONUS_GOLD;
      const spawn = this.board.pathPoints[0];
      this.spawnFloatingText(spawn.bx, spawn.by - 0.5, `+${EARLY_WAVE_BONUS_GOLD}G EARLY`, '#fde047', 1.0);
    }

    this.launchNextWave();
    this.emitState();
  }

  public upgradeSelectedTower(): boolean {
    if (this.phase !== 'playing' || !this.selectedTowerId) return false;
    const tower = this.towers.find((t) => t.id === this.selectedTowerId);
    if (!tower || tower.level >= 3) return false;

    const spec = TURRET_SPECS[tower.type];
    const currentStats = spec.levels[tower.level - 1];
    const cost = currentStats.upgradeCost;
    if (cost === undefined || this.gold < cost) {
      soundEngine.playErrorBlip();
      return false;
    }

    soundEngine.unlock();
    this.gold -= cost;
    tower.totalInvested += cost;
    tower.level = (tower.level + 1) as 2 | 3;
    tower.popTimer = 1.0;

    this.addTrauma(0.18);
    this.shockwaves.push({
      bx: tower.bx,
      by: tower.by,
      maxRadius: 1.55,
      color: spec.color,
      lineWidth: 2.8,
      life: 0.36,
      maxLife: 0.36,
      hexShape: true,
    });
    this.emitParticles(tower.bx, tower.by, 12, spec.color, 3.2, true);
    this.spawnFloatingText(tower.bx, tower.by - 0.7, `LV.${tower.level}`, spec.accentColor, 1.15);
    soundEngine.playUpgrade(tower.level);
    this.emitState();
    return true;
  }

  public sellSelectedTower(): boolean {
    if (this.phase !== 'playing' || !this.selectedTowerId) return false;
    const idx = this.towers.findIndex((t) => t.id === this.selectedTowerId);
    if (idx < 0) return false;

    soundEngine.unlock();
    const tower = this.towers[idx];
    const refund = Math.round(tower.totalInvested * SELL_REFUND_RATIO);
    this.gold += refund;
    this.towers.splice(idx, 1);
    this.towerByPadId.delete(tower.padId);
    this.selectedTowerId = null;

    this.shockwaves.push({
      bx: tower.bx,
      by: tower.by,
      maxRadius: 1.15,
      color: '#fde047',
      lineWidth: 2,
      life: 0.25,
      maxLife: 0.25,
      hexShape: true,
    });
    this.emitParticles(tower.bx, tower.by, 8, '#fde047', 2.4, false);
    this.spawnFloatingText(tower.bx, tower.by - 0.5, `+${refund}G`, '#fde047', 1.05);
    soundEngine.playSell();
    this.emitState();
    return true;
  }

  public getPhase(): GamePhase {
    return this.phase;
  }

  public getDebugState(): GameDebugState {
    const rect = this.canvas.getBoundingClientRect();

    const buildablePads = this.board.padTiles
      .filter((pad) => !this.towerByPadId.has(pad.id))
      .map((pad) => {
        const sp = this.board.boardToScreen(pad.bx, pad.by);
        return {
          id: pad.id,
          x: Math.round(rect.left + sp.x),
          y: Math.round(rect.top + sp.y),
        };
      });

    const placedTowers = this.towers.map((t) => {
      const sp = this.board.boardToScreen(t.bx, t.by);
      return {
        id: t.id,
        type: t.type,
        level: t.level,
        x: Math.round(rect.left + sp.x),
        y: Math.round(rect.top + sp.y),
      };
    });

    return {
      phase: this.phase,
      score: this.score,
      bestScore: this.bestScore,
      wave: this.wave,
      gold: this.gold,
      coreHp: this.coreHp,
      maxCoreHp: MAX_CORE_HP,
      towerCount: this.towers.length,
      enemyCount: this.enemies.length,
      kills: this.kills,
      speedMultiplier: this.speedMultiplier,
      selectedBuildType: this.selectedBuildType,
      buildablePads,
      placedTowers,
      pausedByHost: this.pausedByHost,
      layoutMode: this.layoutMode,
    };
  }

  private resetRunState(): void {
    this.score = 0;
    this.wave = 0;
    this.gold = STARTING_GOLD;
    this.coreHp = MAX_CORE_HP;
    this.kills = 0;
    this.speedMultiplier = 1;
    this.selectedBuildType = 'pulse';
    this.selectedTowerId = null;
    this.hoveredPadId = null;

    this.towers = [];
    this.towerByPadId.clear();
    this.enemies = [];
    this.projectiles = [];
    this.beams = [];
    this.shockwaves = [];
    this.particles = [];
    this.floatingTexts = [];

    this.waveActive = false;
    this.spawnQueue = [];
    this.spawnTimer = 0;
    this.nextWaveCountdown = FIRST_WAVE_DELAY_SEC;

    this.trauma = 0;
    this.hitStopUntilMs = 0;
    this.bastionHitFlash = 0;
    this.activeBanner = null;
    this.bannerTimer = 0;
    this.uiDirty = true;
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.phase !== 'playing') {
      this.hoveredPadId = null;
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const pad = this.board.hitTestPad(sx, sy);
    this.hoveredPadId = pad ? pad.id : null;
    this.canvas.style.cursor = pad ? 'pointer' : 'default';
  }

  private handlePointerDown(e: PointerEvent): void {
    if (this.phase !== 'playing') return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    soundEngine.unlock();
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    const pad = this.board.hitTestPad(sx, sy);
    if (!pad) {
      if (this.selectedTowerId !== null) {
        this.selectedTowerId = null;
        this.emitState();
      }
      return;
    }

    const existing = this.towerByPadId.get(pad.id);
    if (existing) {
      this.selectedTowerId = this.selectedTowerId === existing.id ? null : existing.id;
      soundEngine.playUiClick();
      this.emitState();
      return;
    }

    // Attempt to place selected turret on empty hex pad
    this.placeTowerOnPad(pad, this.selectedBuildType);
  }

  private placeTowerOnPad(pad: HexTile, type: TurretType): void {
    const spec = TURRET_SPECS[type];
    if (this.gold < spec.cost) {
      soundEngine.playErrorBlip();
      this.spawnFloatingText(pad.bx, pad.by - 0.4, `NEED ${spec.cost}G`, '#fb7185', 0.95);
      this.shockwaves.push({
        bx: pad.bx,
        by: pad.by,
        maxRadius: 1.0,
        color: '#fb7185',
        lineWidth: 2,
        life: 0.25,
        maxLife: 0.25,
        hexShape: true,
      });
      return;
    }

    this.gold -= spec.cost;
    const tower: Tower = {
      id: `tower-${this.nextTowerSeq++}`,
      padId: pad.id,
      col: pad.col,
      row: pad.row,
      bx: pad.bx,
      by: pad.by,
      type,
      level: 1,
      totalInvested: spec.cost,
      angle: this.computeInitialTowerAngle(pad),
      cooldown: 0.08,
      recoil: 0,
      popTimer: 1.0,
      barrelToggle: 0,
      targetId: null,
      cryoBeamTarget: null,
      cryoPulsePhase: 0,
      kills: 0,
    };

    this.towers.push(tower);
    this.towerByPadId.set(pad.id, tower);
    this.selectedTowerId = null;

    this.addTrauma(0.14);
    this.shockwaves.push({
      bx: pad.bx,
      by: pad.by,
      maxRadius: 1.35,
      color: spec.color,
      lineWidth: 2.4,
      life: 0.32,
      maxLife: 0.32,
      hexShape: true,
    });
    this.emitParticles(pad.bx, pad.by, 10, spec.color, 2.8, true);
    this.spawnFloatingText(pad.bx, pad.by - 0.65, `-${spec.cost}G`, spec.accentColor, 0.92);
    soundEngine.playBuild(type);
    this.emitState();
  }

  private computeInitialTowerAngle(pad: HexTile): number {
    // Face nearest conduit path tile so newly placed turrets immediately aim dramatically at the lane
    let bestAngle = 0;
    let bestDistSq = Infinity;
    for (const pt of this.board.pathPoints) {
      const dx = pt.bx - pad.bx;
      const dy = pt.by - pad.by;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestAngle = Math.atan2(dy, dx);
      }
    }
    return bestAngle;
  }

  private launchNextWave(): void {
    this.wave += 1;
    this.waveActive = true;
    this.spawnQueue = buildWaveQueue(this.wave);
    this.spawnTimer = 0; // First enemy emerges immediately!

    const isBossWave = this.wave % 5 === 0;
    this.showBanner(
      isBossWave ? `BOSS WAVE ${this.wave} — CORE TITAN DETECTED!` : `WAVE ${this.wave} INCOMING`,
      isBossWave ? 'boss' : 'info',
      2.4,
    );
    soundEngine.playWaveStart(isBossWave);
    if (isBossWave) {
      this.addTrauma(0.32);
    }

    const spawn = this.board.pathPoints[0];
    this.shockwaves.push({
      bx: spawn.bx,
      by: spawn.by,
      maxRadius: 1.8,
      color: '#ff2e63',
      lineWidth: 3,
      life: 0.45,
      maxLife: 0.45,
      hexShape: true,
    });
    this.uiDirty = true;
  }

  private showBanner(text: string, tone: BannerNotice['tone'], durationSec: number): void {
    this.activeBanner = {
      id: this.bannerSeq++,
      text,
      tone,
    };
    this.bannerTimer = durationSec;
    this.uiDirty = true;
  }

  private addTrauma(amount: number): void {
    this.trauma = Math.min(1.0, this.trauma + Math.max(0, amount));
  }

  private triggerHitStop(durationSec: number): void {
    const deadline = performance.now() + durationSec * 1000;
    if (deadline > this.hitStopUntilMs) {
      this.hitStopUntilMs = deadline;
    }
  }

  private update(rawDt: number, nowMs: number): void {
    // Always decay camera trauma in real unscaled time (per game-feel skill)
    if (this.trauma > 0) {
      this.trauma = Math.max(0, this.trauma - 2.6 * rawDt);
      this.shakeClock += rawDt * 34;
    } else {
      this.shakeClock = 0;
    }

    if (this.bastionHitFlash > 0) {
      this.bastionHitFlash = Math.max(0, this.bastionHitFlash - rawDt * 2.8);
    }

    if (this.phase === 'paused') {
      return;
    }

    // Live animated backdrop on Title & Game Over screens
    if (this.phase === 'title' || this.phase === 'gameover') {
      this.elapsedSec += rawDt;
      this.bastionPulse += rawDt * 2.2;
      this.updateVisualEffects(rawDt);
      return;
    }

    // Banner timer in real time
    if (this.bannerTimer > 0) {
      this.bannerTimer -= rawDt;
      if (this.bannerTimer <= 0) {
        this.activeBanner = null;
        this.uiDirty = true;
      }
    }

    // Single-owner hit-stop scaling (never overrides speedMultiplier permanently)
    const inHitStop = nowMs < this.hitStopUntilMs;
    const simScale = inHitStop ? 0.12 : this.speedMultiplier;
    const dt = rawDt * simScale;

    this.elapsedSec += dt;
    this.bastionPulse += rawDt * 2.6;

    // 1. Wave Spawner & Auto-Countdown
    if (!this.waveActive) {
      this.nextWaveCountdown -= dt;
      if (this.nextWaveCountdown <= 0) {
        this.launchNextWave();
      }
    } else {
      if (this.spawnQueue.length > 0) {
        this.spawnTimer -= dt;
        if (this.spawnTimer <= 0) {
          const entry = this.spawnQueue.shift()!;
          this.spawnEnemy(entry);
          this.spawnTimer = entry.interval;
        }
      } else if (this.enemies.length === 0) {
        this.handleWaveCleared();
      }
    }

    // 2. Update Enemies
    this.updateEnemies(dt);

    // 3. Update Towers (targeting, aiming, firing, recoil, pop tweens)
    this.updateTowers(dt, rawDt);

    // 4. Update Projectiles
    this.updateProjectiles(dt);

    // 5. Update Beams, Shockwaves, Particles & Floating Texts
    this.updateVisualEffects(dt);
  }

  private spawnEnemy(entry: WaveSpawnEntry): void {
    const arch = ENEMY_ARCHETYPES[entry.type];
    const start = this.board.samplePath(0);
    const maxHp = Math.round(arch.baseHp * entry.hpScale);
    const maxShield = Math.round(arch.baseShield * entry.shieldScale);

    const enemy: Enemy = {
      id: this.nextEnemyId++,
      type: entry.type,
      bx: start.bx,
      by: start.by,
      angle: start.angle,
      pathDist: 0,
      hp: maxHp,
      maxHp,
      shield: maxShield,
      maxShield,
      speed: arch.speed * entry.speedScale,
      bounty: arch.bounty,
      scoreValue: arch.score,
      coreDamage: arch.coreDamage,
      radius: arch.radius,
      slowTimer: 0,
      slowAmount: 0,
      hitFlash: 0,
      pulsePhase: Math.random() * Math.PI * 2,
    };

    this.enemies.push(enemy);
    this.emitParticles(start.bx, start.by, 4, arch.color, 1.5, false);
    this.uiDirty = true;
  }

  private updateEnemies(dt: number): void {
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      e.pulsePhase += dt * 6;
      if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt * 8.5);
      if (e.slowTimer > 0) {
        e.slowTimer -= dt;
        if (e.slowTimer <= 0) {
          e.slowTimer = 0;
          e.slowAmount = 0;
        }
      }

      const effectiveSpeed = e.speed * (1 - e.slowAmount);
      e.pathDist += effectiveSpeed * dt;
      const sample = this.board.samplePath(e.pathDist);
      e.bx = sample.bx;
      e.by = sample.by;
      e.angle = sample.angle;

      if (sample.done) {
        // Enemy breached the Hex Core Bastion!
        this.enemies.splice(i, 1);
        this.damageBastion(e.coreDamage, e.bx, e.by);
        if (this.phase === 'gameover') return;
      }
    }
  }

  private damageBastion(dmg: number, bx: number, by: number): void {
    this.coreHp = Math.max(0, this.coreHp - dmg);
    this.bastionHitFlash = 1.0;
    this.addTrauma(0.62);
    this.triggerHitStop(0.055);
    this.shockwaves.push({
      bx,
      by,
      maxRadius: 2.2,
      color: '#ff2e63',
      lineWidth: 3.5,
      life: 0.45,
      maxLife: 0.45,
      hexShape: true,
    });
    this.emitParticles(bx, by, 20, '#ff2e63', 4.4, true);
    this.spawnFloatingText(bx, by - 0.75, `-${dmg} CORE`, '#ff4d79', 1.25);
    soundEngine.playCoreHit();
    this.uiDirty = true;

    if (this.coreHp <= 0) {
      this.triggerGameOver();
    }
  }

  private triggerGameOver(): void {
    this.phase = 'gameover';
    this.selectedTowerId = null;
    if (this.score > this.bestScore) this.bestScore = this.score;
    if (this.wave > this.bestWave) this.bestWave = this.wave;
    soundEngine.playGameOver();
    this.callbacks.onGameOver(this.score, this.bestScore, this.bestWave);
    this.emitState();
  }

  private handleWaveCleared(): void {
    this.waveActive = false;
    this.nextWaveCountdown = INTER_WAVE_DELAY_SEC;

    const bonusGold = 30 + this.wave * 8;
    const bonusScore = 100 + this.wave * 40;
    this.gold += bonusGold;
    this.addScore(bonusScore, true);

    if (this.wave > this.bestWave) {
      this.bestWave = this.wave;
    }

    const bastion = this.board.pathPoints[this.board.pathPoints.length - 1];
    this.shockwaves.push({
      bx: bastion.bx,
      by: bastion.by,
      maxRadius: 2.4,
      color: '#00f0ff',
      lineWidth: 2.6,
      life: 0.55,
      maxLife: 0.55,
      hexShape: true,
    });
    this.spawnFloatingText(bastion.bx, bastion.by - 0.9, `+${bonusGold}G CLEAR`, '#fde047', 1.2);
    this.showBanner(`WAVE ${this.wave} CLEARED!  +${bonusGold}G  +${bonusScore} PTS`, 'clear', 2.4);
    soundEngine.playWaveClear();
    this.callbacks.onScoreMilestone(this.score, this.bestScore, this.bestWave, true);
    this.emitState();
  }

  private addScore(points: number, forceMilestone = false): void {
    this.score += points;
    let isNewBest = false;
    if (this.score > this.bestScore) {
      this.bestScore = this.score;
      isNewBest = true;
    }
    if (this.wave > this.bestWave) {
      this.bestWave = this.wave;
    }
    if (isNewBest || forceMilestone) {
      this.callbacks.onScoreMilestone(this.score, this.bestScore, this.bestWave, isNewBest);
    }
    this.uiDirty = true;
  }

  private updateTowers(dt: number, rawDt: number): void {
    for (const tower of this.towers) {
      // Visual pop & recoil tweens run crisply in real time
      if (tower.popTimer > 0) {
        tower.popTimer = Math.max(0, tower.popTimer - rawDt * 4.2);
      }
      if (tower.recoil > 0) {
        tower.recoil = Math.max(0, tower.recoil - rawDt * 6.5);
      }

      const spec = TURRET_SPECS[tower.type];
      const stats = spec.levels[tower.level - 1];
      tower.cryoBeamTarget = null;

      // Acquire leading target (furthest along path within range)
      const target = this.findBestTarget(tower.bx, tower.by, stats.range, tower.type === 'rail');
      if (!target) {
        tower.targetId = null;
        if (tower.cooldown > 0) tower.cooldown = Math.max(0, tower.cooldown - dt);
        continue;
      }

      tower.targetId = target.id;
      const desiredAngle = Math.atan2(target.by - tower.by, target.bx - tower.bx);
      const turnRate = tower.type === 'rail' ? 11 : 16;
      const diff = normalizeAngleDiff(desiredAngle, tower.angle);
      const step = Math.min(Math.abs(diff), turnRate * dt) * Math.sign(diff);
      tower.angle += step;

      // Continuous beam turret: CRYO
      if (tower.type === 'cryo') {
        tower.cryoBeamTarget = { bx: target.bx, by: target.by };
        tower.cryoPulsePhase += dt * 7;
        const slowFactor = stats.slowFactor ?? 0.42;
        const slowDur = stats.slowDuration ?? 1.8;
        const splashR = stats.splashRadius ?? 1.35;

        // Continuous chill + damage to primary target
        this.applySlow(target, slowFactor, slowDur);
        this.damageEnemy(target, stats.damage * dt, tower, '#5ce1e6');

        // Chill pulse affecting pack around target
        for (const other of this.enemies) {
          if (other.id === target.id) continue;
          const dist = Math.hypot(other.bx - target.bx, other.by - target.by);
          if (dist <= splashR) {
            this.applySlow(other, slowFactor * 0.85, slowDur * 0.85);
            this.damageEnemy(other, stats.damage * 0.35 * dt, tower, '#a5f3fc');
          }
        }

        tower.cooldown -= dt;
        if (tower.cooldown <= 0) {
          tower.cooldown = 0.42;
          this.shockwaves.push({
            bx: target.bx,
            by: target.by,
            maxRadius: splashR,
            color: '#5ce1e6',
            lineWidth: 1.8,
            life: 0.28,
            maxLife: 0.28,
            hexShape: true,
          });
          soundEngine.playTurretFire('cryo');
        }
        continue;
      }

      // Cooldown-based turrets (Pulse, Nova, Rail)
      if (tower.cooldown > 0) {
        tower.cooldown -= dt;
      }

      if (tower.cooldown <= 0 && Math.abs(diff) < 0.35) {
        tower.cooldown = 1 / stats.fireRate;
        tower.recoil = 1.0;

        if (tower.type === 'pulse') {
          this.firePulseSalvo(tower, target, stats.damage);
        } else if (tower.type === 'nova') {
          this.fireNovaMortar(tower, target, stats.damage, stats.splashRadius ?? 1.9);
        } else if (tower.type === 'rail') {
          this.fireRailBeam(tower, target, stats.damage, stats.range);
        }
      }
    }
  }

  private findBestTarget(bx: number, by: number, range: number, preferHeavy: boolean): Enemy | null {
    const rSq = range * range;
    let best: Enemy | null = null;
    let bestScore = -Infinity;

    for (const e of this.enemies) {
      const dx = e.bx - bx;
      const dy = e.by - by;
      if (dx * dx + dy * dy > rSq) continue;
      // Standard TD "First" targeting (furthest along path), with heavy-unit tie boost for Railgun
      const score = e.pathDist + (preferHeavy ? (e.hp + e.shield) * 0.015 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  private firePulseSalvo(tower: Tower, target: Enemy, totalDamage: number): void {
    const cos = Math.cos(tower.angle);
    const sin = Math.sin(tower.angle);
    const perpX = -sin;
    const perpY = cos;
    const barrelOffset = 0.16;
    const muzzleDist = 0.52;
    const halfDmg = totalDamage * 0.5;

    tower.barrelToggle = 1 - tower.barrelToggle;

    for (const side of [-1, 1]) {
      const sx = tower.bx + cos * muzzleDist + perpX * barrelOffset * side;
      const sy = tower.by + sin * muzzleDist + perpY * barrelOffset * side;
      const dx = target.bx - sx;
      const dy = target.by - sy;
      const dist = Math.max(0.01, Math.hypot(dx, dy));
      const speed = 15.5;

      this.projectiles.push({
        id: this.nextProjectileId++,
        kind: 'pulse',
        bx: sx,
        by: sy,
        startBx: sx,
        startBy: sy,
        targetBx: target.bx,
        targetBy: target.by,
        targetEnemyId: target.id,
        vx: (dx / dist) * speed,
        vy: (dy / dist) * speed,
        speed,
        progress: 0,
        duration: 0.4,
        damage: halfDmg,
        splashRadius: 0,
        color: '#00f0ff',
        trail: [{ bx: sx, by: sy }],
        alive: true,
      });
    }

    this.emitParticles(tower.bx + cos * muzzleDist, tower.by + sin * muzzleDist, 3, '#7dd3fc', 2.2, true);
    soundEngine.playTurretFire('pulse');
  }

  private fireNovaMortar(tower: Tower, target: Enemy, damage: number, splashRadius: number): void {
    const cos = Math.cos(tower.angle);
    const sin = Math.sin(tower.angle);
    const sx = tower.bx + cos * 0.46;
    const sy = tower.by + sin * 0.46;
    // Slight predictive lead along enemy path
    const leadDist = Math.min(this.board.totalPathLength, target.pathDist + target.speed * (1 - target.slowAmount) * 0.24);
    const lead = this.board.samplePath(leadDist);
    const dist = Math.hypot(lead.bx - sx, lead.by - sy);
    const duration = Math.max(0.24, Math.min(0.46, dist / 9.2));

    this.projectiles.push({
      id: this.nextProjectileId++,
      kind: 'nova',
      bx: sx,
      by: sy,
      startBx: sx,
      startBy: sy,
      targetBx: lead.bx,
      targetBy: lead.by,
      targetEnemyId: null,
      vx: 0,
      vy: 0,
      speed: 9.2,
      progress: 0,
      duration,
      damage,
      splashRadius,
      color: '#ffaa00',
      trail: [{ bx: sx, by: sy }],
      alive: true,
    });

    this.emitParticles(sx, sy, 5, '#fde047', 2.4, true);
    soundEngine.playTurretFire('nova');
  }

  private fireRailBeam(tower: Tower, target: Enemy, damage: number, range: number): void {
    const angle = Math.atan2(target.by - tower.by, target.bx - tower.bx);
    tower.angle = angle;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const x1 = tower.bx + cos * 0.56;
    const y1 = tower.by + sin * 0.56;
    const beamLen = range + 1.4;
    const x2 = tower.bx + cos * beamLen;
    const y2 = tower.by + sin * beamLen;

    this.beams.push({
      x1,
      y1,
      x2,
      y2,
      color: '#ff2ad4',
      coreColor: '#ffffff',
      width: 5.5 + tower.level * 1.4,
      life: 0.24,
      maxLife: 0.24,
    });

    this.addTrauma(0.2);
    this.emitParticles(x1, y1, 7, '#f0abfc', 3.4, true);
    soundEngine.playTurretFire('rail');

    // Pierce EVERY enemy intersected by the railgun line!
    const snapshotEnemies = [...this.enemies];
    for (const enemy of snapshotEnemies) {
      const d = pointToSegmentDist(enemy.bx, enemy.by, x1, y1, x2, y2);
      if (d <= enemy.radius + 0.34) {
        this.emitParticles(enemy.bx, enemy.by, 7, '#ff2ad4', 3.6, true);
        this.damageEnemy(enemy, damage, tower, '#ff2ad4');
      }
    }
  }

  private updateProjectiles(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      if (!p.alive) {
        this.projectiles.splice(i, 1);
        continue;
      }

      if (p.kind === 'pulse') {
        // Gentle homing onto locked target if still alive
        if (p.targetEnemyId !== null) {
          const target = this.enemies.find((e) => e.id === p.targetEnemyId);
          if (target) {
            p.targetBx = target.bx;
            p.targetBy = target.by;
          }
        }

        const dx = p.targetBx - p.bx;
        const dy = p.targetBy - p.by;
        const dist = Math.hypot(dx, dy);
        const step = p.speed * dt;

        p.trail.push({ bx: p.bx, by: p.by });
        if (p.trail.length > 5) p.trail.shift();

        if (dist <= step + 0.28) {
          // Impact!
          p.alive = false;
          const hitEnemy =
            (p.targetEnemyId !== null
              ? this.enemies.find((e) => e.id === p.targetEnemyId)
              : undefined) ??
            this.enemies.find((e) => Math.hypot(e.bx - p.targetBx, e.by - p.targetBy) <= e.radius + 0.35);

          if (hitEnemy) {
            this.emitParticles(hitEnemy.bx, hitEnemy.by, 4, '#00f0ff', 2.4, true);
            this.damageEnemy(hitEnemy, p.damage, null, '#00f0ff');
          }
          this.projectiles.splice(i, 1);
        } else {
          p.bx += (dx / dist) * step;
          p.by += (dy / dist) * step;
        }
      } else {
        // Nova plasma mortar arcing shell
        p.progress += dt / p.duration;
        const t = Math.min(1, p.progress);
        p.bx = p.startBx + (p.targetBx - p.startBx) * t;
        p.by = p.startBy + (p.targetBy - p.startBy) * t;
        p.trail.push({ bx: p.bx, by: p.by });
        if (p.trail.length > 8) p.trail.shift();

        if (p.progress >= 1) {
          p.alive = false;
          this.detonateNova(p.targetBx, p.targetBy, p.damage, p.splashRadius);
          this.projectiles.splice(i, 1);
        }
      }
    }
  }

  private detonateNova(bx: number, by: number, damage: number, splashRadius: number): void {
    this.addTrauma(0.24);
    this.shockwaves.push({
      bx,
      by,
      maxRadius: splashRadius,
      color: '#ffaa00',
      lineWidth: 3.2,
      life: 0.34,
      maxLife: 0.34,
    });
    this.shockwaves.push({
      bx,
      by,
      maxRadius: splashRadius * 0.62,
      color: '#fef08a',
      lineWidth: 2,
      life: 0.22,
      maxLife: 0.22,
      hexShape: true,
    });
    this.emitParticles(bx, by, 14, '#ffaa00', 4.2, true);
    soundEngine.playNovaBlast();

    const targets = [...this.enemies];
    for (const enemy of targets) {
      const dist = Math.hypot(enemy.bx - bx, enemy.by - by);
      if (dist <= splashRadius + enemy.radius) {
        const falloff = dist <= splashRadius * 0.55 ? 1.0 : 0.72;
        this.damageEnemy(enemy, damage * falloff, null, '#ffaa00');
      }
    }
  }

  private applySlow(enemy: Enemy, factor: number, duration: number): void {
    enemy.slowAmount = Math.max(enemy.slowAmount, factor);
    enemy.slowTimer = Math.max(enemy.slowTimer, duration);
  }

  private damageEnemy(enemy: Enemy, dmg: number, sourceTower: Tower | null, hitColor: string): void {
    const idx = this.enemies.indexOf(enemy);
    if (idx < 0) return;

    enemy.hitFlash = 1.0;

    // Energy shield absorbs incoming damage first
    let remaining = dmg;
    if (enemy.shield > 0) {
      const absorbed = Math.min(enemy.shield, remaining);
      enemy.shield -= absorbed;
      remaining -= absorbed;
    }
    if (remaining > 0) {
      enemy.hp -= remaining;
    }

    if (enemy.hp <= 0) {
      this.enemies.splice(idx, 1);
      if (sourceTower) sourceTower.kills += 1;
      this.kills += 1;
      this.gold += enemy.bounty;
      this.addScore(enemy.scoreValue, false);

      const isBoss = enemy.type === 'boss';
      const arch = ENEMY_ARCHETYPES[enemy.type];
      if (isBoss) {
        this.addTrauma(0.75);
        this.triggerHitStop(0.065);
        this.shockwaves.push({
          bx: enemy.bx,
          by: enemy.by,
          maxRadius: 2.6,
          color: '#f43f5e',
          lineWidth: 4,
          life: 0.55,
          maxLife: 0.55,
          hexShape: true,
        });
        this.shockwaves.push({
          bx: enemy.bx,
          by: enemy.by,
          maxRadius: 1.7,
          color: '#c084fc',
          lineWidth: 2.6,
          life: 0.42,
          maxLife: 0.42,
        });
        this.emitParticles(enemy.bx, enemy.by, 32, arch.color, 5.5, true);
        this.emitParticles(enemy.bx, enemy.by, 16, '#c084fc', 4.0, true);
        this.spawnFloatingText(enemy.bx, enemy.by - 0.7, `BOSS +${enemy.bounty}G`, '#f0abfc', 1.35);
      } else {
        this.addTrauma(enemy.type === 'tank' ? 0.22 : 0.08);
        this.shockwaves.push({
          bx: enemy.bx,
          by: enemy.by,
          maxRadius: enemy.type === 'tank' ? 1.2 : 0.78,
          color: arch.color,
          lineWidth: 2.2,
          life: 0.24,
          maxLife: 0.24,
        });
        this.emitParticles(enemy.bx, enemy.by, enemy.type === 'tank' ? 14 : 9, arch.color, 3.4, true);
        this.emitParticles(enemy.bx, enemy.by, 3, hitColor, 2.2, false);
        this.spawnFloatingText(enemy.bx, enemy.by - 0.4, `+${enemy.bounty}G`, '#fde047', 0.92);
      }

      soundEngine.playEnemyKill(isBoss);
      this.uiDirty = true;
    }
  }

  private emitParticles(
    bx: number,
    by: number,
    count: number,
    color: string,
    speed: number,
    spark: boolean,
  ): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = speed * (0.35 + Math.random() * 0.85);
      const maxLife = 0.22 + Math.random() * 0.28;
      this.particles.push({
        bx,
        by,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        size: spark ? 0.08 + Math.random() * 0.07 : 0.09 + Math.random() * 0.09,
        color,
        life: maxLife,
        maxLife,
        drag: spark ? 4.2 : 2.8,
        spark,
      });
    }
    // Cap total particles for crisp 60fps on mobile
    if (this.particles.length > 260) {
      this.particles.splice(0, this.particles.length - 260);
    }
  }

  private spawnFloatingText(bx: number, by: number, text: string, color: string, scale = 1): void {
    this.floatingTexts.push({
      bx,
      by,
      vy: -1.15,
      text,
      color,
      life: 0.85,
      maxLife: 0.85,
      scale,
    });
    if (this.floatingTexts.length > 24) {
      this.floatingTexts.shift();
    }
  }

  private updateVisualEffects(dt: number): void {
    for (let i = this.beams.length - 1; i >= 0; i--) {
      this.beams[i].life -= dt;
      if (this.beams[i].life <= 0) this.beams.splice(i, 1);
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      this.shockwaves[i].life -= dt;
      if (this.shockwaves[i].life <= 0) this.shockwaves.splice(i, 1);
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vy *= damp;
      p.bx += p.vx * dt;
      p.by += p.vy * dt;
    }

    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const ft = this.floatingTexts[i];
      ft.life -= dt;
      if (ft.life <= 0) {
        this.floatingTexts.splice(i, 1);
        continue;
      }
      ft.by += ft.vy * dt;
      ft.vy *= Math.exp(-2.2 * dt);
    }
  }

  private emitState(): void {
    const selectedTower = this.buildSelectedTowerInfo();
    this.callbacks.onStateChange({
      phase: this.phase,
      layoutMode: this.layoutMode,
      score: this.score,
      bestScore: this.bestScore,
      bestWave: this.bestWave,
      wave: this.wave,
      gold: this.gold,
      coreHp: this.coreHp,
      maxCoreHp: MAX_CORE_HP,
      towerCount: this.towers.length,
      enemyCount: this.enemies.length,
      kills: this.kills,
      speedMultiplier: this.speedMultiplier,
      selectedBuildType: this.selectedBuildType,
      selectedTower,
      waveActive: this.waveActive,
      nextWaveNumber: this.wave + 1,
      nextWaveCountdown: Math.max(0, this.nextWaveCountdown),
      pausedByHost: this.pausedByHost,
      banner: this.activeBanner,
    });
  }

  private buildSelectedTowerInfo(): SelectedTowerInfo | null {
    if (!this.selectedTowerId) return null;
    const tower = this.towers.find((t) => t.id === this.selectedTowerId);
    if (!tower) return null;

    const spec = TURRET_SPECS[tower.type];
    const stats = spec.levels[tower.level - 1];
    const upgradeCost = stats.upgradeCost ?? null;

    return {
      id: tower.id,
      type: tower.type,
      name: spec.name,
      level: tower.level,
      color: spec.color,
      damage: stats.damage,
      range: stats.range,
      kills: tower.kills,
      upgradeCost,
      canUpgrade: upgradeCost !== null && this.gold >= upgradeCost,
      sellRefund: Math.round(tower.totalInvested * SELL_REFUND_RATIO),
    };
  }

  // =========================================================================
  // STUDIO-GRADE HIGH-DPI CANVAS 2D RENDERER
  // =========================================================================

  private render(): void {
    const ctx = this.ctx;
    const w = this.viewportW;
    const h = this.viewportH;
    const t = this.board.transform;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Tactical Obsidian Background + Atmospheric Glows
    this.drawBackground(ctx, w, h);

    // Apply trauma camera shake strictly to world rendering layer
    if (this.trauma > 0.001) {
      const shake = this.trauma * this.trauma;
      const maxOffset = Math.min(11, t.scale * 0.24);
      const sx = Math.sin(this.shakeClock * 1.7) * maxOffset * shake;
      const sy = Math.cos(this.shakeClock * 2.3) * maxOffset * shake;
      ctx.translate(sx, sy);
    }

    // 2. Hex Battlefield Tiles (Void, Path, Buildable Pads)
    this.drawHexTiles(ctx);

    // 3. Glowing Cyan/Violet Energy Conduit Pipeline + Animated Flow Pulses
    this.drawEnergyConduit(ctx);

    // 4. Spawn Gate & Hex Core Bastion Landmarks
    this.drawSpawnGate(ctx);
    this.drawHexCoreBastion(ctx);

    // 5. Range Rings (Selected Placed Tower OR Hovered Empty Pad Preview)
    this.drawRangeOverlays(ctx);

    // 6. Placed Turrets (with Rotating Barrels, Level Pips & Recoil)
    this.drawTowers(ctx);

    // 7. Cryo Continuous Beams
    this.drawCryoBeams(ctx);

    // 8. Enemies (Swarmers, Striders, Hex-Tanks, Boss Cores + Shields & HP Bars)
    this.drawEnemies(ctx);

    // 9. Projectiles, Railgun Beams, Shockwaves, Sparks & Floating Popups
    this.drawProjectiles(ctx);
    this.drawRailBeams(ctx);
    this.drawShockwaves(ctx);
    this.drawParticles(ctx);
    this.drawFloatingTexts(ctx);

    ctx.restore();
  }

  private drawBackground(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.48, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
    bgGrad.addColorStop(0, '#0d182d');
    bgGrad.addColorStop(0.55, '#081020');
    bgGrad.addColorStop(1, '#040812');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle ambient architectural hex mesh across viewport
    const bgR = this.layoutMode === 'portrait' ? 32 : 44;
    const stepX = bgR * 1.5;
    const stepY = bgR * SQRT3;
    const cols = Math.ceil(w / stepX) + 2;
    const rows = Math.ceil(h / stepY) + 2;

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(42, 74, 122, 0.12)';
    ctx.beginPath();
    for (let c = -1; c < cols; c++) {
      const cx = c * stepX;
      const offsetY = (c & 1) === 1 ? stepY * 0.5 : 0;
      for (let r = -1; r < rows; r++) {
        const cy = r * stepY + offsetY;
        for (let k = 0; k < 6; k++) {
          const a = (k * Math.PI) / 3;
          const px = cx + Math.cos(a) * (bgR - 2);
          const py = cy + Math.sin(a) * (bgR - 2);
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
    }
    ctx.stroke();

    // Subtle radial energy auras under Spawn Gate (crimson) and Core Bastion (cyan)
    const spawnPt = this.board.boardToScreen(this.board.pathPoints[0].bx, this.board.pathPoints[0].by);
    const bastionPt = this.board.boardToScreen(
      this.board.pathPoints[this.board.pathPoints.length - 1].bx,
      this.board.pathPoints[this.board.pathPoints.length - 1].by,
    );
    const auraR = this.board.transform.scale * 3.8;

    const spawnGlow = ctx.createRadialGradient(spawnPt.x, spawnPt.y, 4, spawnPt.x, spawnPt.y, auraR);
    spawnGlow.addColorStop(0, 'rgba(255, 46, 99, 0.22)');
    spawnGlow.addColorStop(1, 'rgba(255, 46, 99, 0)');
    ctx.fillStyle = spawnGlow;
    ctx.beginPath();
    ctx.arc(spawnPt.x, spawnPt.y, auraR, 0, Math.PI * 2);
    ctx.fill();

    const bastionGlow = ctx.createRadialGradient(bastionPt.x, bastionPt.y, 4, bastionPt.x, bastionPt.y, auraR);
    bastionGlow.addColorStop(0, this.bastionHitFlash > 0.1 ? 'rgba(255, 64, 110, 0.34)' : 'rgba(0, 240, 255, 0.22)');
    bastionGlow.addColorStop(1, 'rgba(0, 240, 255, 0)');
    ctx.fillStyle = bastionGlow;
    ctx.beginPath();
    ctx.arc(bastionPt.x, bastionPt.y, auraR, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawHexTiles(ctx: CanvasRenderingContext2D): void {
    const t = this.board.transform;
    const R = t.scale;
    const pulseWave = 0.5 + 0.5 * Math.sin(this.elapsedSec * 3.1);
    const buildSpec = TURRET_SPECS[this.selectedBuildType];
    const canAffordSelected = this.gold >= buildSpec.cost;

    for (const tile of this.board.tiles) {
      const sp = this.board.boardToScreen(tile.bx, tile.by);

      if (tile.kind === 'void') {
        traceHexPath(ctx, sp.x, sp.y, R * 0.94, t.angleOffset);
        ctx.fillStyle = 'rgba(11, 20, 38, 0.72)';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(56, 98, 152, 0.18)';
        ctx.stroke();

        // Subtle inner tech bevel
        traceHexPath(ctx, sp.x, sp.y, R * 0.56, t.angleOffset);
        ctx.strokeStyle = 'rgba(30, 58, 98, 0.18)';
        ctx.stroke();
        continue;
      }

      if (tile.kind === 'path' || tile.kind === 'spawn' || tile.kind === 'bastion') {
        // Recessed obsidian energy trench hex
        traceHexPath(ctx, sp.x, sp.y, R * 0.95, t.angleOffset);
        ctx.fillStyle = '#071022';
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle =
          tile.kind === 'spawn'
            ? 'rgba(255, 46, 99, 0.55)'
            : tile.kind === 'bastion'
              ? 'rgba(0, 240, 255, 0.6)'
              : 'rgba(99, 102, 241, 0.34)';
        ctx.stroke();

        // Inner conduit cell highlight
        traceHexPath(ctx, sp.x, sp.y, R * 0.74, t.angleOffset);
        ctx.fillStyle =
          tile.kind === 'spawn'
            ? 'rgba(255, 46, 99, 0.12)'
            : tile.kind === 'bastion'
              ? 'rgba(0, 240, 255, 0.12)'
              : 'rgba(14, 30, 62, 0.65)';
        ctx.fill();
        continue;
      }

      // Buildable Hex Pad!
      const tower = this.towerByPadId.get(tile.id);
      const isHovered = this.phase === 'playing' && this.hoveredPadId === tile.id;
      const isSelectedTower = tower !== undefined && tower.id === this.selectedTowerId;

      traceHexPath(ctx, sp.x, sp.y, R * 0.93, t.angleOffset);
      if (tower) {
        const tSpec = TURRET_SPECS[tower.type];
        ctx.fillStyle = '#0f1d35';
        ctx.fill();
        ctx.lineWidth = isSelectedTower ? 2.5 : 1.6;
        ctx.strokeStyle = isSelectedTower ? tSpec.color : `${tSpec.color}88`;
        ctx.stroke();
      } else {
        // Empty glowing buildable blueprint pad
        const hoverColor = canAffordSelected ? buildSpec.color : '#fb7185';
        ctx.fillStyle = isHovered ? 'rgba(18, 42, 74, 0.95)' : 'rgba(14, 30, 54, 0.88)';
        ctx.fill();

        ctx.lineWidth = isHovered ? 2.4 : 1.5;
        ctx.strokeStyle = isHovered
          ? hoverColor
          : `rgba(56, 189, 248, ${(0.36 + pulseWave * 0.22).toFixed(3)})`;
        ctx.stroke();

        // Inner blueprint hex trace
        traceHexPath(ctx, sp.x, sp.y, R * 0.72, t.angleOffset);
        ctx.lineWidth = 1;
        ctx.strokeStyle = isHovered
          ? `${hoverColor}88`
          : `rgba(0, 240, 255, ${(0.14 + pulseWave * 0.12).toFixed(3)})`;
        ctx.stroke();

        // Crisp tactical "+" blueprint node in center
        const cross = R * (isHovered ? 0.24 : 0.2);
        ctx.strokeStyle = isHovered
          ? hoverColor
          : `rgba(125, 211, 252, ${(0.45 + pulseWave * 0.32).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.6, R * 0.055);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sp.x - cross, sp.y);
        ctx.lineTo(sp.x + cross, sp.y);
        ctx.moveTo(sp.x, sp.y - cross);
        ctx.lineTo(sp.x, sp.y + cross);
        ctx.stroke();
      }
    }
  }

  private drawEnergyConduit(ctx: CanvasRenderingContext2D): void {
    const pts = this.board.pathPoints.map((p) => this.board.boardToScreen(p.bx, p.by));
    if (pts.length < 2) return;
    const R = this.board.transform.scale;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Outer violet-cyan ambient conduit glow
    const grad = ctx.createLinearGradient(pts[0].x, pts[0].y, pts[pts.length - 1].x, pts[pts.length - 1].y);
    grad.addColorStop(0, 'rgba(255, 46, 99, 0.42)');
    grad.addColorStop(0.25, 'rgba(139, 92, 246, 0.36)');
    grad.addColorStop(0.75, 'rgba(56, 189, 248, 0.38)');
    grad.addColorStop(1, 'rgba(0, 240, 255, 0.5)');

    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(7, R * 0.26);
    ctx.stroke();

    // Inner bright core rail
    const coreGrad = ctx.createLinearGradient(pts[0].x, pts[0].y, pts[pts.length - 1].x, pts[pts.length - 1].y);
    coreGrad.addColorStop(0, '#ff4d79');
    coreGrad.addColorStop(0.28, '#a78bfa');
    coreGrad.addColorStop(0.72, '#38bdf8');
    coreGrad.addColorStop(1, '#00f0ff');

    ctx.strokeStyle = coreGrad;
    ctx.lineWidth = Math.max(2.2, R * 0.075);
    ctx.stroke();

    // Animated energy flow chevrons & luminous pulses traveling Spawn -> Bastion
    const pulseCount = 7;
    const totalLen = this.board.totalPathLength;
    for (let i = 0; i < pulseCount; i++) {
      const frac = ((this.elapsedSec * 0.14 + i / pulseCount) % 1 + 1) % 1;
      const sample = this.board.samplePath(frac * totalLen);
      const sp = this.board.boardToScreen(sample.bx, sample.by);
      const screenAngle = sample.angle + this.board.transform.angleOffset;

      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate(screenAngle);

      const sz = Math.max(4, R * 0.14);
      ctx.strokeStyle = frac < 0.25 ? 'rgba(255, 130, 170, 0.85)' : 'rgba(186, 230, 253, 0.85)';
      ctx.lineWidth = Math.max(1.5, R * 0.048);
      ctx.beginPath();
      ctx.moveTo(-sz * 0.65, -sz * 0.72);
      ctx.lineTo(sz * 0.55, 0);
      ctx.lineTo(-sz * 0.65, sz * 0.72);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  private drawSpawnGate(ctx: CanvasRenderingContext2D): void {
    const t = this.board.transform;
    const R = t.scale;
    const sp = this.board.boardToScreen(this.board.pathPoints[0].bx, this.board.pathPoints[0].by);
    const pulse = 0.5 + 0.5 * Math.sin(this.elapsedSec * 4.4);

    ctx.save();
    ctx.translate(sp.x, sp.y);

    // Pulsing crimson threat ring
    traceHexPath(ctx, 0, 0, R * (0.64 + pulse * 0.09), t.angleOffset + this.elapsedSec * 0.7);
    ctx.strokeStyle = 'rgba(255, 46, 99, 0.85)';
    ctx.lineWidth = Math.max(2, R * 0.065);
    ctx.stroke();

    // Counter-rotating inner rift triangle
    ctx.save();
    ctx.rotate(-this.elapsedSec * 1.6);
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = (i * Math.PI * 2) / 3;
      const r = R * 0.42;
      if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 46, 99, 0.35)';
    ctx.fill();
    ctx.strokeStyle = '#ff6b93';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();

    // Bright crimson rift core
    const grad = ctx.createRadialGradient(0, 0, 1, 0, 0, R * 0.34);
    grad.addColorStop(0, '#ffe4e6');
    grad.addColorStop(0.45, '#ff2e63');
    grad.addColorStop(1, 'rgba(255, 46, 99, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.34, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  private drawHexCoreBastion(ctx: CanvasRenderingContext2D): void {
    const t = this.board.transform;
    const R = t.scale;
    const last = this.board.pathPoints[this.board.pathPoints.length - 1];
    const sp = this.board.boardToScreen(last.bx, last.by);
    const hpRatio = Math.max(0, this.coreHp / MAX_CORE_HP);
    const pulse = 0.5 + 0.5 * Math.sin(this.bastionPulse);
    const coreColor = this.bastionHitFlash > 0.15 ? '#ff4d79' : hpRatio > 0.35 ? '#00f0ff' : '#fb923c';

    ctx.save();
    ctx.translate(sp.x, sp.y);

    // Shield HP arc ring around Bastion
    const ringR = R * 0.72;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(15, 35, 66, 0.85)';
    ctx.lineWidth = Math.max(3, R * 0.09);
    ctx.stroke();

    if (hpRatio > 0) {
      ctx.beginPath();
      ctx.arc(0, 0, ringR, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * hpRatio);
      ctx.strokeStyle = coreColor;
      ctx.lineWidth = Math.max(3, R * 0.09);
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // Rotating crystalline hex shield
    traceHexPath(ctx, 0, 0, R * (0.5 + pulse * 0.045), t.angleOffset + this.elapsedSec * 0.55);
    ctx.fillStyle = this.bastionHitFlash > 0.15 ? 'rgba(255, 46, 99, 0.35)' : 'rgba(0, 240, 255, 0.24)';
    ctx.fill();
    ctx.strokeStyle = coreColor;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Inner glowing Bastion diamond core
    traceHexPath(ctx, 0, 0, R * 0.28, -this.elapsedSec * 0.9);
    ctx.fillStyle = '#e0ffff';
    ctx.fill();

    // Crisp HP integer badge centered cleanly
    ctx.fillStyle = '#041224';
    ctx.font = `800 ${Math.max(10, Math.round(R * 0.28))}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(this.coreHp), 0, 1);

    ctx.restore();
  }

  private drawRangeOverlays(ctx: CanvasRenderingContext2D): void {
    const t = this.board.transform;

    // 1. Selected existing tower glowing range ring
    if (this.selectedTowerId) {
      const tower = this.towers.find((tw) => tw.id === this.selectedTowerId);
      if (tower) {
        const spec = TURRET_SPECS[tower.type];
        const stats = spec.levels[tower.level - 1];
        const sp = this.board.boardToScreen(tower.bx, tower.by);
        const radiusPx = stats.range * t.scale;

        ctx.save();
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, radiusPx, 0, Math.PI * 2);
        ctx.fillStyle = `${spec.color}18`;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = `${spec.color}bb`;
        ctx.stroke();

        // Next-level upgrade range preview ring (dashed)
        if (tower.level === 1 || tower.level === 2) {
          const nextStats = spec.levels[tower.level];
          ctx.beginPath();
          ctx.setLineDash([6, 6]);
          ctx.arc(sp.x, sp.y, nextStats.range * t.scale, 0, Math.PI * 2);
          ctx.strokeStyle = `${spec.color}55`;
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }
    }

    // 2. Hovered empty buildable pad preview range ring + holographic ghost
    if (this.phase === 'playing' && this.hoveredPadId && !this.towerByPadId.has(this.hoveredPadId)) {
      const pad = this.board.padTiles.find((p) => p.id === this.hoveredPadId);
      if (pad) {
        const spec = TURRET_SPECS[this.selectedBuildType];
        const stats = spec.levels[0];
        const sp = this.board.boardToScreen(pad.bx, pad.by);
        const radiusPx = stats.range * t.scale;
        const affordable = this.gold >= spec.cost;
        const ringColor = affordable ? spec.color : '#fb7185';

        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([7, 5]);
        ctx.arc(sp.x, sp.y, radiusPx, 0, Math.PI * 2);
        ctx.fillStyle = affordable ? `${spec.color}14` : 'rgba(251, 113, 133, 0.08)';
        ctx.fill();
        ctx.strokeStyle = `${ringColor}aa`;
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
    }
  }

  private drawTowers(ctx: CanvasRenderingContext2D): void {
    const t = this.board.transform;
    const R = t.scale;

    for (const tower of this.towers) {
      const sp = this.board.boardToScreen(tower.bx, tower.by);
      const spec = TURRET_SPECS[tower.type];
      const screenAngle = tower.angle + t.angleOffset;
      const popScale = tower.popTimer > 0 ? easeOutBack(1 - tower.popTimer) : 1;
      const recoilOffset = tower.recoil * R * 0.14;

      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.scale(popScale, popScale);

      // Recessed dark tactical base socket
      traceHexPath(ctx, 0, 0, R * 0.64, t.angleOffset);
      ctx.fillStyle = '#091426';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = `${spec.color}99`;
      ctx.stroke();

      // Rotating turret assembly
      ctx.save();
      ctx.rotate(screenAngle);

      if (tower.type === 'pulse') {
        // Twin cyan rapid-fire rail barrels
        const barrelLen = R * 0.58;
        const barrelW = Math.max(3, R * 0.11);
        const sep = R * 0.16;
        const rLeft = tower.barrelToggle === 0 ? recoilOffset : recoilOffset * 0.35;
        const rRight = tower.barrelToggle === 1 ? recoilOffset : recoilOffset * 0.35;

        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(R * 0.06 - rLeft, -sep - barrelW * 0.5, barrelLen, barrelW);
        ctx.fillRect(R * 0.06 - rRight, sep - barrelW * 0.5, barrelLen, barrelW);

        // Glowing tips
        ctx.fillStyle = '#e0ffff';
        ctx.fillRect(R * 0.06 + barrelLen - R * 0.1 - rLeft, -sep - barrelW * 0.35, R * 0.1, barrelW * 0.7);
        ctx.fillRect(R * 0.06 + barrelLen - R * 0.1 - rRight, sep - barrelW * 0.35, R * 0.1, barrelW * 0.7);

        // Sleek octagonal turret housing
        ctx.beginPath();
        ctx.arc(0, 0, R * 0.35, 0, Math.PI * 2);
        ctx.fillStyle = '#0f2544';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = spec.color;
        ctx.stroke();

        // Cyan reactor core
        ctx.beginPath();
        ctx.arc(0, 0, R * 0.15, 0, Math.PI * 2);
        ctx.fillStyle = '#e0ffff';
        ctx.fill();
      } else if (tower.type === 'cryo') {
        // Cryo prism emitter forks
        ctx.strokeStyle = '#a5f3fc';
        ctx.lineWidth = Math.max(2, R * 0.075);
        ctx.beginPath();
        ctx.moveTo(R * 0.1, -R * 0.24);
        ctx.lineTo(R * 0.52, -R * 0.12);
        ctx.moveTo(R * 0.1, R * 0.24);
        ctx.lineTo(R * 0.52, R * 0.12);
        ctx.stroke();

        // Rotating internal frost crystal
        ctx.save();
        ctx.rotate(this.elapsedSec * 2.2);
        traceHexPath(ctx, 0, 0, R * 0.34, 0);
        ctx.fillStyle = 'rgba(92, 225, 230, 0.35)';
        ctx.fill();
        ctx.strokeStyle = '#5ce1e6';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();

        // Glowing ice heart
        ctx.beginPath();
        ctx.arc(R * 0.36, 0, R * 0.12, 0, Math.PI * 2);
        ctx.fillStyle = '#e0f2fe';
        ctx.fill();
      } else if (tower.type === 'nova') {
        // Heavy plasma mortar barrel
        const barrelLen = R * 0.56;
        const barrelW = Math.max(6, R * 0.28);
        ctx.fillStyle = '#451a03';
        ctx.strokeStyle = '#ffaa00';
        ctx.lineWidth = 1.8;
        ctx.fillRect(-R * 0.08 - recoilOffset, -barrelW * 0.5, barrelLen, barrelW);
        ctx.strokeRect(-R * 0.08 - recoilOffset, -barrelW * 0.5, barrelLen, barrelW);

        // Glowing magma core strip inside mortar
        ctx.fillStyle = '#fef08a';
        ctx.fillRect(R * 0.1 - recoilOffset, -barrelW * 0.18, barrelLen * 0.58, barrelW * 0.36);

        // Heavy armored turret chassis
        traceHexPath(ctx, 0, 0, R * 0.38, Math.PI / 6);
        ctx.fillStyle = '#271308';
        ctx.fill();
        ctx.strokeStyle = '#ffaa00';
        ctx.lineWidth = 2.2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(0, 0, R * 0.16, 0, Math.PI * 2);
        ctx.fillStyle = '#ffaa00';
        ctx.fill();
      } else {
        // RAIL: long twin-pronged hyper-magenta railgun spire
        const railLen = R * 0.72;
        const gap = R * 0.11;
        const barW = Math.max(2.4, R * 0.085);

        ctx.fillStyle = '#ff2ad4';
        ctx.fillRect(-R * 0.05 - recoilOffset, -gap - barW, railLen, barW);
        ctx.fillRect(-R * 0.05 - recoilOffset, gap, railLen, barW);

        // Glowing plasma charge line between rails
        const chargeRatio = Math.max(0, Math.min(1, 1 - tower.cooldown * TURRET_SPECS.rail.levels[tower.level - 1].fireRate));
        ctx.fillStyle = `rgba(245, 208, 254, ${(0.3 + chargeRatio * 0.7).toFixed(2)})`;
        ctx.fillRect(R * 0.06 - recoilOffset, -R * 0.04, railLen * 0.8 * chargeRatio, R * 0.08);

        // Sleek swept stabilizer body
        ctx.beginPath();
        ctx.moveTo(R * 0.25, 0);
        ctx.lineTo(-R * 0.28, -R * 0.34);
        ctx.lineTo(-R * 0.14, 0);
        ctx.lineTo(-R * 0.28, R * 0.34);
        ctx.closePath();
        ctx.fillStyle = '#2a0b36';
        ctx.fill();
        ctx.strokeStyle = '#ff2ad4';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(0, 0, R * 0.12, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
      }

      ctx.restore();

      // Level indicator gems cleanly anchored at bottom edge of hex socket (always upright!)
      const pipCount = tower.level;
      const pipSpacing = R * 0.22;
      const pipY = R * 0.54;
      const startX = -((pipCount - 1) * pipSpacing) * 0.5;
      for (let i = 0; i < pipCount; i++) {
        ctx.beginPath();
        ctx.arc(startX + i * pipSpacing, pipY, Math.max(2.5, R * 0.075), 0, Math.PI * 2);
        ctx.fillStyle = tower.level === 3 ? '#fde047' : spec.accentColor;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#060c1a';
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  private drawCryoBeams(ctx: CanvasRenderingContext2D): void {
    const R = this.board.transform.scale;
    for (const tower of this.towers) {
      if (tower.type !== 'cryo' || !tower.cryoBeamTarget) continue;
      const p1 = this.board.boardToScreen(tower.bx, tower.by);
      const p2 = this.board.boardToScreen(tower.cryoBeamTarget.bx, tower.cryoBeamTarget.by);

      ctx.save();
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.strokeStyle = 'rgba(92, 225, 230, 0.38)';
      ctx.lineWidth = Math.max(6, R * 0.19);
      ctx.stroke();

      ctx.strokeStyle = '#e0f2fe';
      ctx.lineWidth = Math.max(2, R * 0.06);
      ctx.stroke();

      // Shimmer frost ring on locked target
      ctx.beginPath();
      ctx.arc(p2.x, p2.y, R * (0.28 + 0.06 * Math.sin(tower.cryoPulsePhase)), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(165, 243, 252, 0.8)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawEnemies(ctx: CanvasRenderingContext2D): void {
    const t = this.board.transform;
    const R = t.scale;

    for (const e of this.enemies) {
      const sp = this.board.boardToScreen(e.bx, e.by);
      const arch = ENEMY_ARCHETYPES[e.type];
      const rad = e.radius * R;
      const screenAngle = e.angle + t.angleOffset;
      const isSlowed = e.slowTimer > 0;
      const fillCol = e.hitFlash > 0.25 ? '#ffffff' : isSlowed ? '#67e8f9' : arch.color;

      ctx.save();
      ctx.translate(sp.x, sp.y);

      // Slow frost halo
      if (isSlowed) {
        traceHexPath(ctx, 0, 0, rad * 1.32, this.elapsedSec * 1.5);
        ctx.strokeStyle = 'rgba(103, 232, 249, 0.65)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Shield bubble aura while shield > 0
      if (e.shield > 0) {
        ctx.beginPath();
        ctx.arc(0, 0, rad * 1.24, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.82)';
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      // Rotating geometric silhouette
      ctx.save();
      ctx.rotate(screenAngle);

      if (e.type === 'swarmer') {
        // Sleek chevron drone
        ctx.beginPath();
        ctx.moveTo(rad * 1.15, 0);
        ctx.lineTo(-rad * 0.85, -rad * 0.88);
        ctx.lineTo(-rad * 0.35, 0);
        ctx.lineTo(-rad * 0.85, rad * 0.88);
        ctx.closePath();
        ctx.fillStyle = fillCol;
        ctx.fill();
        ctx.strokeStyle = arch.accent;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else if (e.type === 'strider') {
        // Razor swept-wing dart
        ctx.beginPath();
        ctx.moveTo(rad * 1.3, 0);
        ctx.lineTo(-rad * 0.4, -rad * 0.95);
        ctx.lineTo(-rad * 0.95, -rad * 0.35);
        ctx.lineTo(-rad * 0.55, 0);
        ctx.lineTo(-rad * 0.95, rad * 0.35);
        ctx.lineTo(-rad * 0.4, rad * 0.95);
        ctx.closePath();
        ctx.fillStyle = fillCol;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      } else if (e.type === 'tank') {
        // Heavy armored double-hexagon
        traceHexPath(ctx, 0, 0, rad, 0);
        ctx.fillStyle = '#2b1206';
        ctx.fill();
        ctx.strokeStyle = fillCol;
        ctx.lineWidth = Math.max(2.4, R * 0.08);
        ctx.stroke();

        traceHexPath(ctx, 0, 0, rad * 0.54, Math.PI / 6);
        ctx.fillStyle = fillCol;
        ctx.fill();
      } else {
        // BOSS CORE: rotating multi-ring crimson-violet dreadnought
        traceHexPath(ctx, 0, 0, rad * 1.05, this.elapsedSec * 0.9);
        ctx.fillStyle = '#22061c';
        ctx.fill();
        ctx.strokeStyle = fillCol;
        ctx.lineWidth = Math.max(3, R * 0.1);
        ctx.stroke();

        traceHexPath(ctx, 0, 0, rad * 0.68, -this.elapsedSec * 1.5);
        ctx.strokeStyle = '#c084fc';
        ctx.lineWidth = 2.2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(0, 0, rad * (0.3 + 0.06 * Math.sin(e.pulsePhase)), 0, Math.PI * 2);
        ctx.fillStyle = e.hitFlash > 0.25 ? '#ffffff' : '#f43f5e';
        ctx.fill();
      }
      ctx.restore();

      // Upright HP & Shield bars cleanly above enemy
      const showBars = e.hp < e.maxHp || e.shield > 0 || e.type === 'boss' || e.type === 'tank';
      if (showBars) {
        const barW = Math.max(22, rad * 2.2);
        const barH = e.type === 'boss' ? 5 : 3.5;
        const barY = -rad - (e.type === 'boss' ? 12 : 8);

        ctx.fillStyle = 'rgba(4, 10, 22, 0.85)';
        ctx.fillRect(-barW * 0.5 - 1, barY - 1, barW + 2, barH + 2);

        const hpPct = Math.max(0, e.hp / e.maxHp);
        ctx.fillStyle = hpPct > 0.5 ? '#22c55e' : hpPct > 0.25 ? '#facc15' : '#fb7185';
        ctx.fillRect(-barW * 0.5, barY, barW * hpPct, barH);

        if (e.maxShield > 0 && e.shield > 0) {
          const shPct = Math.max(0, e.shield / e.maxShield);
          ctx.fillStyle = '#38bdf8';
          ctx.fillRect(-barW * 0.5, barY - 3.5, barW * shPct, 2.2);
        }
      }

      ctx.restore();
    }
  }

  private drawProjectiles(ctx: CanvasRenderingContext2D): void {
    const R = this.board.transform.scale;

    for (const p of this.projectiles) {
      const sp = this.board.boardToScreen(p.bx, p.by);

      if (p.trail.length >= 2) {
        ctx.beginPath();
        for (let i = 0; i < p.trail.length; i++) {
          const tp = this.board.boardToScreen(p.trail[i].bx, p.trail[i].by);
          if (i === 0) ctx.moveTo(tp.x, tp.y);
          else ctx.lineTo(tp.x, tp.y);
        }
        ctx.lineTo(sp.x, sp.y);
        ctx.strokeStyle = p.kind === 'pulse' ? 'rgba(0, 240, 255, 0.55)' : 'rgba(255, 170, 0, 0.5)';
        ctx.lineWidth = p.kind === 'pulse' ? Math.max(2, R * 0.065) : Math.max(3, R * 0.11);
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      if (p.kind === 'pulse') {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, Math.max(2.6, R * 0.08), 0, Math.PI * 2);
        ctx.fillStyle = '#e0ffff';
        ctx.fill();
      } else {
        // Parabolic height arc scaling for Nova mortar shell
        const arcLift = Math.sin(Math.min(1, p.progress) * Math.PI);
        const rad = Math.max(4, R * (0.14 + arcLift * 0.11));

        ctx.beginPath();
        ctx.arc(sp.x, sp.y - arcLift * R * 0.35, rad, 0, Math.PI * 2);
        ctx.fillStyle = '#ffaa00';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(sp.x, sp.y - arcLift * R * 0.35, rad * 0.5, 0, Math.PI * 2);
        ctx.fillStyle = '#fef9c3';
        ctx.fill();
      }
    }
  }

  private drawRailBeams(ctx: CanvasRenderingContext2D): void {
    for (const b of this.beams) {
      const alpha = Math.max(0, b.life / b.maxLife);
      const p1 = this.board.boardToScreen(b.x1, b.y1);
      const p2 = this.board.boardToScreen(b.x2, b.y2);

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.lineCap = 'round';

      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.strokeStyle = b.color;
      ctx.lineWidth = b.width * (0.7 + alpha * 0.9);
      ctx.stroke();

      ctx.strokeStyle = b.coreColor;
      ctx.lineWidth = Math.max(1.8, b.width * 0.38 * alpha);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawShockwaves(ctx: CanvasRenderingContext2D): void {
    const t = this.board.transform;
    for (const sw of this.shockwaves) {
      const progress = 1 - sw.life / sw.maxLife;
      const eased = easeOutCubic(progress);
      const alpha = Math.max(0, 1 - progress);
      const sp = this.board.boardToScreen(sw.bx, sw.by);
      const rad = Math.max(2, sw.maxRadius * eased * t.scale);

      ctx.save();
      ctx.globalAlpha = alpha * 0.9;
      ctx.strokeStyle = sw.color;
      ctx.lineWidth = Math.max(1, sw.lineWidth * (1 - progress * 0.5));
      if (sw.hexShape) {
        traceHexPath(ctx, sp.x, sp.y, rad, t.angleOffset);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawParticles(ctx: CanvasRenderingContext2D): void {
    const R = this.board.transform.scale;
    for (const p of this.particles) {
      const alpha = Math.max(0, p.life / p.maxLife);
      const sp = this.board.boardToScreen(p.bx, p.by);
      const sz = Math.max(1.8, p.size * R * (0.4 + alpha * 0.6));

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sz, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawFloatingTexts(ctx: CanvasRenderingContext2D): void {
    const R = this.board.transform.scale;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const ft of this.floatingTexts) {
      const progress = 1 - ft.life / ft.maxLife;
      const alpha = progress < 0.7 ? 1 : Math.max(0, (1 - progress) / 0.3);
      const sp = this.board.boardToScreen(ft.bx, ft.by);
      const fontSize = Math.max(11, Math.round(R * 0.27 * ft.scale));

      ctx.globalAlpha = alpha;
      ctx.font = `800 ${fontSize}px system-ui, -apple-system, sans-serif`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(4, 9, 20, 0.85)';
      ctx.strokeText(ft.text, sp.x, sp.y);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, sp.x, sp.y);
    }
    ctx.restore();
  }

  public destroy(): void {
    window.cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResizeBound);
    this.canvas.removeEventListener('pointermove', this.onPointerMoveBound);
    this.canvas.removeEventListener('pointerdown', this.onPointerDownBound);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeaveBound);
  }
}
