import { TURRET_SPECS } from '../game/config';
import { GameSnapshot, TurretType } from '../game/types';

export interface HudActions {
  onStart: () => void;
  onRestart: () => void;
  onTogglePause: () => void;
  onToggleBgm: () => void;
  onToggleSpeed: () => void;
  onSendWave: () => void;
  onSelectTurret: (type: TurretType) => void;
  onUpgradeTower: () => void;
  onSellTower: () => void;
  onCloseInspector: () => void;
}

function mustGetEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required HUD element #${id}`);
  return el as T;
}

export class HudController {
  private lastScore = -1;

  private rootEl: HTMLElement;
  private waveValEl: HTMLElement;
  private coreValEl: HTMLElement;
  private goldValEl: HTMLElement;
  private scoreValEl: HTMLElement;
  private bestValEl: HTMLElement;

  private waveBtnEl: HTMLButtonElement;
  private speedBtnEl: HTMLButtonElement;
  private audioStatusEl: HTMLElement;
  private bgmBtnEl: HTMLButtonElement;
  private pauseBtnEl: HTMLButtonElement;

  private waveBannerEl: HTMLElement;
  private turretCardEls: HTMLButtonElement[];

  private inspectorEl: HTMLElement;
  private inspDotEl: HTMLElement;
  private inspNameEl: HTMLElement;
  private inspStatsEl: HTMLElement;
  private upgradeBtnEl: HTMLButtonElement;
  private sellBtnEl: HTMLButtonElement;

  private titleOverlayEl: HTMLElement;
  private titleBestEl: HTMLElement;
  private pauseOverlayEl: HTMLElement;
  private pauseSubtextEl: HTMLElement;
  private resumeBtnEl: HTMLButtonElement;
  private pauseRestartBtnEl: HTMLButtonElement;

  private gameOverOverlayEl: HTMLElement;
  private finalScoreEl: HTMLElement;
  private finalBestEl: HTMLElement;
  private finalWaveEl: HTMLElement;
  private finalKillsEl: HTMLElement;

  constructor(actions: HudActions) {
    this.rootEl = mustGetEl('hud-root');
    this.waveValEl = mustGetEl('val-wave');
    this.coreValEl = mustGetEl('val-core');
    this.goldValEl = mustGetEl('val-gold');
    this.scoreValEl = mustGetEl('val-score');
    this.bestValEl = mustGetEl('val-best');

    this.waveBtnEl = mustGetEl<HTMLButtonElement>('btn-wave');
    this.speedBtnEl = mustGetEl<HTMLButtonElement>('btn-speed');
    this.audioStatusEl = mustGetEl('audio-status');
    this.bgmBtnEl = mustGetEl<HTMLButtonElement>('btn-bgm');
    this.pauseBtnEl = mustGetEl<HTMLButtonElement>('btn-pause');

    this.waveBannerEl = mustGetEl('wave-banner');
    this.turretCardEls = Array.from(document.querySelectorAll<HTMLButtonElement>('.turret-card'));

    this.inspectorEl = mustGetEl('tower-inspector');
    this.inspDotEl = mustGetEl('insp-dot');
    this.inspNameEl = mustGetEl('insp-name');
    this.inspStatsEl = mustGetEl('insp-stats');
    this.upgradeBtnEl = mustGetEl<HTMLButtonElement>('btn-upgrade');
    this.sellBtnEl = mustGetEl<HTMLButtonElement>('btn-sell');

    this.titleOverlayEl = mustGetEl('overlay-title');
    this.titleBestEl = mustGetEl('title-best-score');
    this.pauseOverlayEl = mustGetEl('overlay-pause');
    this.pauseSubtextEl = mustGetEl('pause-subtext');
    this.resumeBtnEl = mustGetEl<HTMLButtonElement>('btn-resume');
    this.pauseRestartBtnEl = mustGetEl<HTMLButtonElement>('btn-pause-restart');

    this.gameOverOverlayEl = mustGetEl('overlay-gameover');
    this.finalScoreEl = mustGetEl('final-score');
    this.finalBestEl = mustGetEl('final-best');
    this.finalWaveEl = mustGetEl('final-wave');
    this.finalKillsEl = mustGetEl('final-kills');

    // Bind button events
    mustGetEl('btn-play').addEventListener('click', () => actions.onStart());
    mustGetEl('btn-replay').addEventListener('click', () => actions.onRestart());
    this.resumeBtnEl.addEventListener('click', () => actions.onTogglePause());
    this.pauseRestartBtnEl.addEventListener('click', () => actions.onRestart());
    this.pauseBtnEl.addEventListener('click', () => actions.onTogglePause());
    this.bgmBtnEl.addEventListener('click', () => actions.onToggleBgm());
    this.speedBtnEl.addEventListener('click', () => actions.onToggleSpeed());
    this.waveBtnEl.addEventListener('click', () => actions.onSendWave());
    this.upgradeBtnEl.addEventListener('click', () => actions.onUpgradeTower());
    this.sellBtnEl.addEventListener('click', () => actions.onSellTower());
    mustGetEl('btn-inspector-close').addEventListener('click', () => actions.onCloseInspector());

    for (const card of this.turretCardEls) {
      const type = card.dataset.turret as TurretType | undefined;
      if (!type) continue;
      card.addEventListener('click', () => actions.onSelectTurret(type));
    }
  }

  public setAudioUiState(ytAudioEnabled: boolean, bgmEnabled: boolean): void {
    if (ytAudioEnabled) {
      this.audioStatusEl.textContent = 'SFX ON';
      this.audioStatusEl.classList.remove('is-muted');
    } else {
      this.audioStatusEl.textContent = 'MUTED';
      this.audioStatusEl.classList.add('is-muted');
    }
    this.audioStatusEl.setAttribute('data-audio-enabled', String(ytAudioEnabled));

    // Strictly subordinate BGM toggle: never overrides YouTube mute
    const effectiveBgm = ytAudioEnabled && bgmEnabled;
    this.bgmBtnEl.textContent = effectiveBgm ? 'BGM ON' : 'BGM OFF';
    this.bgmBtnEl.classList.toggle('is-active', effectiveBgm);
    this.bgmBtnEl.disabled = !ytAudioEnabled;
    this.bgmBtnEl.title = ytAudioEnabled
      ? 'Toggle tactical ambient synth'
      : 'Audio muted by YouTube Playables';
  }

  public render(s: GameSnapshot): void {
    this.rootEl.dataset.layout = s.layoutMode;

    // Core stats
    this.waveValEl.textContent = String(s.wave);
    this.coreValEl.textContent = `${s.coreHp}/${s.maxCoreHp}`;
    this.coreValEl.classList.toggle('is-danger', s.coreHp <= 6);
    this.goldValEl.textContent = String(s.gold);

    const scoreStr = s.score.toLocaleString('en-US');
    const bestStr = s.bestScore.toLocaleString('en-US');
    const scoreIncreased = this.lastScore >= 0 && s.score > this.lastScore;
    this.lastScore = s.score;

    this.scoreValEl.textContent = scoreStr;
    if (scoreIncreased) {
      this.scoreValEl.classList.remove('score-pop');
      void this.scoreValEl.offsetWidth;
      this.scoreValEl.classList.add('score-pop');
    }
    this.bestValEl.textContent = bestStr;
    this.titleBestEl.textContent = bestStr;

    // Speed toggle
    this.speedBtnEl.textContent = `${s.speedMultiplier}X`;
    this.speedBtnEl.classList.toggle('is-fast', s.speedMultiplier === 2);

    // Wave trigger button
    if (s.waveActive) {
      this.waveBtnEl.textContent = `W${s.wave} LIVE`;
      this.waveBtnEl.classList.add('is-active');
      this.waveBtnEl.disabled = true;
    } else {
      const secs = Math.ceil(s.nextWaveCountdown);
      this.waveBtnEl.textContent = secs > 0 ? `W${s.nextWaveNumber} (${secs}s)` : `W${s.nextWaveNumber} ▶`;
      this.waveBtnEl.classList.remove('is-active');
      this.waveBtnEl.disabled = s.phase !== 'playing';
    }

    // Pause button
    this.pauseBtnEl.textContent = s.phase === 'paused' ? '▶' : '❚❚';
    this.pauseBtnEl.disabled = s.pausedByHost || s.phase === 'title' || s.phase === 'gameover';
    this.pauseBtnEl.setAttribute('aria-label', s.phase === 'paused' ? 'Resume game' : 'Pause game');

    // Turret build cards
    for (const card of this.turretCardEls) {
      const type = card.dataset.turret as TurretType | undefined;
      if (!type) continue;
      const spec = TURRET_SPECS[type];
      card.classList.toggle('is-selected', s.selectedBuildType === type && !s.selectedTower);
      card.classList.toggle('is-unaffordable', s.gold < spec.cost);
    }

    // Compact Turret Upgrade / Sell Inspector
    if (s.phase === 'playing' && s.selectedTower) {
      const t = s.selectedTower;
      this.inspectorEl.classList.add('is-open');
      this.inspDotEl.style.background = t.color;
      this.inspDotEl.style.boxShadow = `0 0 8px ${t.color}`;
      this.inspNameEl.textContent = `${t.name} LV.${t.level}/3`;
      this.inspStatsEl.textContent = `DMG ${t.damage} · RNG ${t.range.toFixed(1)}`;

      if (t.upgradeCost !== null) {
        this.upgradeBtnEl.textContent = `UPGRADE ${t.upgradeCost}G`;
        this.upgradeBtnEl.disabled = !t.canUpgrade;
      } else {
        this.upgradeBtnEl.textContent = 'MAX LV';
        this.upgradeBtnEl.disabled = true;
      }
      this.sellBtnEl.textContent = `SELL +${t.sellRefund}G`;
    } else {
      this.inspectorEl.classList.remove('is-open');
    }

    // Non-blocking floating banner
    if (s.phase === 'playing' && s.banner) {
      this.waveBannerEl.textContent = s.banner.text;
      this.waveBannerEl.className = `wave-banner is-visible tone-${s.banner.tone}`;
    } else {
      this.waveBannerEl.classList.remove('is-visible');
    }

    // Modal overlays
    this.titleOverlayEl.classList.toggle('is-open', s.phase === 'title');
    this.pauseOverlayEl.classList.toggle('is-open', s.phase === 'paused');
    this.gameOverOverlayEl.classList.toggle('is-open', s.phase === 'gameover');

    // Strict YouTube Playables host-pause compliance:
    // Show "Paused by YouTube Playables" and HIDE + DISABLE both Resume and Restart!
    if (s.phase === 'paused') {
      this.pauseSubtextEl.textContent = s.pausedByHost
        ? 'Paused by YouTube Playables'
        : 'Defense grid on standby';
      const allowManualControls = !s.pausedByHost;
      this.resumeBtnEl.style.display = allowManualControls ? 'inline-flex' : 'none';
      this.resumeBtnEl.disabled = !allowManualControls;
      this.pauseRestartBtnEl.style.display = allowManualControls ? 'inline-flex' : 'none';
      this.pauseRestartBtnEl.disabled = !allowManualControls;
    }

    if (s.phase === 'gameover') {
      this.finalScoreEl.textContent = scoreStr;
      this.finalBestEl.textContent = bestStr;
      this.finalWaveEl.textContent = String(s.wave);
      this.finalKillsEl.textContent = String(s.kills);
    }
  }
}
