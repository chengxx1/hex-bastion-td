import { TurretType } from '../game/types';

/**
 * 100% Procedural Web Audio synthesizer for Hex Bastion TD.
 * Zero external audio files. Strictly subordinate to YouTube Playables
 * `ytgame.system.isAudioEnabled()` and `onPause()` / `onResume()`.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private bgmGain: GainNode | null = null;
  private bgmOscs: OscillatorNode[] = [];
  private bgmPulseTimer: number | null = null;

  private ytAudioEnabled = true;
  private bgmEnabled = false;
  private paused = false;

  // Throttle rapid combat shots so heavy battles sound crisp and punchy, never muddy
  private lastShotAt: Record<TurretType, number> = {
    pulse: 0,
    cryo: 0,
    nova: 0,
    rail: 0,
  };
  private lastKillAt = 0;

  public get isEffectiveAudioEnabled(): boolean {
    return this.ytAudioEnabled && !this.paused;
  }

  public get isYtAudioEnabled(): boolean {
    return this.ytAudioEnabled;
  }

  public get isBgmEnabled(): boolean {
    return this.bgmEnabled;
  }

  public unlock(): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    this.syncBgmState();
  }

  public setYtAudioEnabled(enabled: boolean): void {
    this.ytAudioEnabled = Boolean(enabled);
    this.syncAudioOutput();
  }

  public setPaused(paused: boolean): void {
    this.paused = Boolean(paused);
    this.syncAudioOutput();
  }

  public toggleBgm(): boolean {
    // Strictly subordinate: never allow unmuting while YouTube host audio is disabled
    if (!this.ytAudioEnabled) return false;
    this.bgmEnabled = !this.bgmEnabled;
    if (this.bgmEnabled && this.isEffectiveAudioEnabled) {
      this.ensureContext();
    }
    this.syncBgmState();
    return this.bgmEnabled;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (this.ctx) return this.ctx;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    try {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.isEffectiveAudioEnabled ? 0.5 : 0;
      this.masterGain.connect(this.ctx.destination);
      return this.ctx;
    } catch {
      return null;
    }
  }

  private syncAudioOutput(): void {
    if (!this.ctx || !this.masterGain) {
      if (!this.isEffectiveAudioEnabled) {
        this.stopBgmNodes();
      }
      return;
    }

    const now = this.ctx.currentTime;
    if (this.isEffectiveAudioEnabled) {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(0.5, now, 0.025);
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      this.syncBgmState();
    } else {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(0, now);
      this.stopBgmNodes();
      if (this.ctx.state === 'running') {
        void this.ctx.suspend().catch(() => {});
      }
    }
  }

  private syncBgmState(): void {
    if (!this.ctx || !this.masterGain) return;
    const shouldPlay = this.bgmEnabled && this.isEffectiveAudioEnabled;

    if (shouldPlay && this.bgmOscs.length === 0) {
      try {
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 390;
        filter.Q.value = 1.8;

        const gain = this.ctx.createGain();
        gain.gain.value = 0.0001;
        filter.connect(gain);
        gain.connect(this.masterGain);

        // Tactical obsidian synth pad (D2 - A2 - F3 - C4 subtle harmonic bed)
        const freqs = [73.42, 110.0, 174.61, 220.0];
        const oscs: OscillatorNode[] = [];
        for (let i = 0; i < freqs.length; i++) {
          const osc = this.ctx.createOscillator();
          osc.type = i === 0 ? 'sawtooth' : i === 1 ? 'triangle' : 'sine';
          osc.frequency.value = freqs[i];
          const pGain = this.ctx.createGain();
          pGain.gain.value = i === 0 ? 0.24 : i === 1 ? 0.28 : 0.14;
          osc.connect(pGain);
          pGain.connect(filter);
          osc.start();
          oscs.push(osc);
        }

        const now = this.ctx.currentTime;
        gain.gain.setTargetAtTime(0.11, now, 0.4);
        this.bgmGain = gain;
        this.bgmOscs = oscs;

        // Subtle rhythmic tactical arpeggio pulse every 480ms
        let step = 0;
        const arp = [293.66, 349.23, 440.0, 523.25, 440.0, 349.23];
        this.bgmPulseTimer = window.setInterval(() => {
          if (!this.isEffectiveAudioEnabled || !this.bgmEnabled || !this.ctx || !this.masterGain) return;
          if (this.ctx.state !== 'running') return;
          const t0 = this.ctx.currentTime;
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(arp[step % arp.length], t0);
          step += 1;
          g.gain.setValueAtTime(0.0008, t0);
          g.gain.linearRampToValueAtTime(0.028, t0 + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.26);
          osc.connect(g);
          g.connect(this.masterGain);
          osc.start(t0);
          osc.stop(t0 + 0.28);
        }, 480);
      } catch {
        // Ignore synth errors in restricted headless environments
      }
    } else if (!shouldPlay && (this.bgmOscs.length > 0 || this.bgmPulseTimer !== null)) {
      this.stopBgmNodes();
    }
  }

  private stopBgmNodes(): void {
    if (this.bgmPulseTimer !== null) {
      window.clearInterval(this.bgmPulseTimer);
      this.bgmPulseTimer = null;
    }
    const oscs = this.bgmOscs;
    this.bgmOscs = [];
    const gain = this.bgmGain;
    this.bgmGain = null;

    if (gain && this.ctx) {
      try {
        gain.gain.cancelScheduledValues(this.ctx.currentTime);
        gain.gain.setValueAtTime(0, this.ctx.currentTime);
      } catch {
        // ignore
      }
    }

    for (const osc of oscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // ignore
      }
    }
  }

  public playUiClick(): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(620, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.04);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  public playErrorBlip(): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(120, now + 0.09);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.09, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public playBuild(type: TurretType): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;

    const baseFreqs: Record<TurretType, number> = {
      pulse: 392,
      cryo: 440,
      nova: 329.63,
      rail: 523.25,
    };
    const root = baseFreqs[type];
    const now = ctx.currentTime;
    [1, 1.5, 2].forEach((mult, idx) => {
      const t0 = now + idx * 0.032;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(root * mult, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.14 - idx * 0.03, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.16);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(t0);
      osc.stop(t0 + 0.18);
    });
  }

  public playUpgrade(level: number): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const notes = level >= 3 ? [523.25, 659.25, 783.99, 1046.5] : [440, 554.37, 659.25];
    notes.forEach((freq, idx) => {
      const t0 = now + idx * 0.042;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.15, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(t0);
      osc.stop(t0 + 0.26);
    });
  }

  public playSell(): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    [520, 390].forEach((freq, idx) => {
      const t0 = now + idx * 0.045;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.11, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.11);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(t0);
      osc.stop(t0 + 0.12);
    });
  }

  public playTurretFire(type: TurretType): void {
    if (!this.isEffectiveAudioEnabled) return;
    const nowMs = performance.now();
    const minGap: Record<TurretType, number> = {
      pulse: 75,
      cryo: 220,
      nova: 120,
      rail: 90,
    };
    if (nowMs - this.lastShotAt[type] < minGap[type]) return;
    this.lastShotAt[type] = nowMs;

    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;
    const now = ctx.currentTime;

    if (type === 'pulse') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(860 + Math.random() * 80, now);
      osc.frequency.exponentialRampToValueAtTime(280, now + 0.065);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.085, now + 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.08);
      return;
    }

    if (type === 'cryo') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1180, now);
      osc.frequency.exponentialRampToValueAtTime(1520, now + 0.09);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.045, now + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.12);
      return;
    }

    if (type === 'nova') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(84, now + 0.14);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.14, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.16);
      return;
    }

    // Railgun hyper-pierce crack
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const g = ctx.createGain();
    osc1.type = 'sawtooth';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(1320, now);
    osc1.frequency.exponentialRampToValueAtTime(140, now + 0.19);
    osc2.frequency.setValueAtTime(520, now);
    osc2.frequency.exponentialRampToValueAtTime(65, now + 0.21);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.16, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc1.connect(g);
    osc2.connect(g);
    g.connect(this.masterGain);
    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.24);
    osc2.stop(now + 0.24);
  }

  public playNovaBlast(): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.22);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.17, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  public playEnemyKill(isBoss: boolean): void {
    if (!this.isEffectiveAudioEnabled) return;
    const nowMs = performance.now();
    if (!isBoss && nowMs - this.lastKillAt < 55) return;
    this.lastKillAt = nowMs;

    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;
    const now = ctx.currentTime;

    if (isBoss) {
      const notes = [110, 220, 440, 659.25, 880];
      notes.forEach((f, i) => {
        const t0 = now + i * 0.04;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = i < 2 ? 'sawtooth' : 'triangle';
        osc.frequency.setValueAtTime(f, t0);
        osc.frequency.exponentialRampToValueAtTime(i < 2 ? f * 0.45 : f * 1.15, t0 + 0.42);
        g.gain.setValueAtTime(0.001, t0);
        g.gain.linearRampToValueAtTime(0.16, t0 + 0.015);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.45);
        osc.connect(g);
        g.connect(this.masterGain!);
        osc.start(t0);
        osc.stop(t0 + 0.48);
      });
      return;
    }

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420 + Math.random() * 140, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.075);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.09, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  public playWaveStart(isBossWave: boolean): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const notes = isBossWave ? [146.83, 185.0, 220.0, 146.83] : [293.66, 440.0];
    notes.forEach((freq, i) => {
      const t0 = now + i * 0.08;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = isBossWave ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.12, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(t0);
      osc.stop(t0 + 0.26);
    });
  }

  public playWaveClear(): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    [392.0, 493.88, 587.33, 783.99].forEach((freq, i) => {
      const t0 = now + i * 0.055;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.12, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.3);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(t0);
      osc.stop(t0 + 0.32);
    });
  }

  public playCoreHit(): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.28);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.22, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.32);
  }

  public playGameOver(): void {
    if (!this.isEffectiveAudioEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    [392.0, 349.23, 293.66, 220.0].forEach((freq, i) => {
      const t0 = now + i * 0.11;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.16, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.34);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(t0);
      osc.stop(t0 + 0.36);
    });
  }
}

export const soundEngine = new SoundEngine();
