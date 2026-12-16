import type { DadaMistriState, NoiseEvent, NoiseKind, Storey } from '@dada-mistri/shared';
import { clamp, distance3, viewDirection, type Point3 } from '../util/math.js';

const OPEN_HZ = 20_000;
const MAX_VOICES = 32;

export interface Listener extends Point3 { storey: Storey; isInTunnel: boolean }

/**
 * Low-pass cutoff for a sound. Masonry between storeys and the walls of a crawl tunnel swallow the
 * highs, down to 600 Hz; in the open nothing is filtered.
 */
export function occlusionCutoff(sourceStorey: Storey, listener: Pick<Listener, 'storey' | 'isInTunnel'>): number {
  const storeys = Math.abs(sourceStorey - listener.storey);
  if (storeys === 0 && !listener.isInTunnel) return OPEN_HZ;
  return clamp(1200 - 200 * Math.max(storeys - 1, 0) - (listener.isInTunnel && storeys > 0 ? 300 : 0), 600, 1200);
}

/** How each kind of noise is synthesised. There are no sound files. */
interface Recipe { type: 'thud' | 'clang' | 'crash' | 'cough' | 'scrape'; hz: number; seconds: number; gain: number }
const RECIPES: Readonly<Record<Exclude<NoiseKind, 'voice'>, Recipe>> = {
  footstep: { type: 'thud', hz: 110, seconds: 0.12, gain: 0.8 },
  furniture_bump: { type: 'crash', hz: 420, seconds: 0.35, gain: 0.8 },
  thrown_sabotage: { type: 'crash', hz: 1500, seconds: 0.7, gain: 1 },
  kick_debris: { type: 'clang', hz: 620, seconds: 0.5, gain: 0.7 },
  door_slam: { type: 'thud', hz: 60, seconds: 0.55, gain: 1.6 },
  puzzle_alarm: { type: 'clang', hz: 340, seconds: 1.8, gain: 1.2 },
  bridge_build: { type: 'scrape', hz: 900, seconds: 0.6, gain: 0.8 },
  cough: { type: 'cough', hz: 480, seconds: 0.4, gain: 0.9 },
};

/** A sound source that stays and moves, such as a teammate's voice or a flying key. */
export interface MovingSource {
  move(position: Point3, storey: Storey): void;
  stop(): void;
}

interface Chain { panner: PannerNode; filter: BiquadFilterNode }

/** Web Audio scene. World axes are right-handed with Y up, exactly like the Web Audio API's. */
export class SpatialAudioEngine {
  context: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private listener: Listener = { x: 0, y: 0, z: 0, storey: 1, isInTunnel: false };
  private playing = 0;
  private volume = 0.8;
  private nextBootAtS = 0;
  private lastDada: Point3 | null = null;
  private nextRumbleAtS = 0;

  /** Browsers only allow sound after a click or key press, so call this from such a handler. */
  unlock(): void {
    if (!this.context) {
      const context = new AudioContext();
      const limiter = context.createDynamicsCompressor();
      this.master = context.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(limiter).connect(context.destination);
      this.noiseBuffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
      const samples = this.noiseBuffer.getChannelData(0);
      for (let index = 0; index < samples.length; index += 1) samples[index] = Math.random() * 2 - 1;
      this.context = context;
    }
    const state: string = this.context.state;
    if (state === 'suspended' || state === 'interrupted') void this.context.resume().catch(() => {});
  }

  setVolume(volume: number): void {
    this.volume = clamp(volume, 0, 1);
    if (this.master) this.master.gain.value = this.volume;
  }

  updateListener(listener: Listener, yaw: number, pitch: number): void {
    this.listener = listener;
    const { context } = this;
    if (!context) return;
    const ear = context.listener;
    const [fx, fy, fz] = viewDirection(yaw, pitch);
    const [ux, uy, uz] = viewDirection(yaw, pitch + Math.PI / 2);
    if (ear.positionX) {
      const at = context.currentTime;
      const set = (param: AudioParam, value: number): void => {
        param.setTargetAtTime(value, at, 0.015);
      };
      set(ear.positionX, listener.x);
      set(ear.positionY, listener.y);
      set(ear.positionZ, listener.z);
      set(ear.forwardX, fx);
      set(ear.forwardY, fy);
      set(ear.forwardZ, fz);
      set(ear.upX, ux);
      set(ear.upY, uy);
      set(ear.upZ, uz);
    } else { // Firefox
      ear.setPosition(listener.x, listener.y, listener.z);
      ear.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  playNoise(event: NoiseEvent): void {
    if (event.kind === 'voice') return; // Heard through WebRTC instead.
    const recipe = RECIPES[event.kind];
    this.play(recipe, event, event.storey, (event.loudness / 100) * recipe.gain);
  }

  /** Boots while he walks, his trowel inside the wall while he telegraphs. Call this every frame. */
  updateDada(dada: DadaMistriState | null, wallPoint: Point3 | null): void {
    const { context } = this;
    if (!context || !dada) {
      this.lastDada = null;
      return;
    }
    const now = context.currentTime;
    const moved = this.lastDada ? distance3(this.lastDada, dada) : 0;
    if (now < this.nextBootAtS) return;
    this.lastDada = { x: dada.x, y: dada.y, z: dada.z };
    if (dada.aiState === 'wall_telegraph' || dada.aiState === 'wall_phase') {
      this.nextBootAtS = now + 0.35;
      this.play({ type: 'scrape', hz: 2200, seconds: 0.32, gain: 1 }, wallPoint ?? dada, dada.storey, 0.8);
      return;
    }
    const isChasing = dada.aiState === 'chase';
    this.nextBootAtS = now + (isChasing ? 0.32 : 0.6);
    if (moved > 0.15) this.play({ type: 'thud', hz: 52, seconds: 0.3, gain: 1 }, dada, dada.storey, isChasing ? 1.4 : 0.9);
  }

  /** Stone grinding on stone. Call it every frame while a shaft is about to move or moving. */
  rumble(at: Point3, storey: Storey, isShifting: boolean): void {
    const { context } = this;
    if (!context || context.currentTime < this.nextRumbleAtS) return;
    this.nextRumbleAtS = context.currentTime + 0.4;
    this.play({ type: 'scrape', hz: isShifting ? 130 : 80, seconds: 0.7, gain: 1 }, at, storey, isShifting ? 1.2 : 0.7);
  }

  /** The jingle of a flying key, which moves with it. */
  keyChime(at: Point3, storey: Storey): MovingSource | null {
    const { context } = this;
    if (!context) return null;
    const chain = this.chain(at, storey, 'equalpower');
    const gain = context.createGain();
    gain.gain.value = 0.16;
    gain.connect(chain.filter);
    const tremolo = context.createOscillator();
    const depth = context.createGain();
    tremolo.frequency.value = 9;
    depth.gain.value = 0.12;
    tremolo.connect(depth).connect(gain.gain);
    const tones = [1975, 2637, 3322].map((hz) => {
      const tone = context.createOscillator();
      tone.frequency.value = hz;
      tone.connect(gain);
      tone.start();
      return tone;
    });
    tremolo.start();
    return {
      move: (position, newStorey) => this.place(chain, position, newStorey),
      stop: () => {
        gain.gain.setTargetAtTime(0, context.currentTime, 0.1);
        for (const node of [tremolo, ...tones]) node.stop(context.currentTime + 0.6);
        tremolo.onended = () => chain.panner.disconnect();
      },
    };
  }

  /** A teammate's WebRTC stream, heard from where they stand. */
  voiceSource(stream: MediaStream): MovingSource | null {
    const { context } = this;
    if (!context) return null;
    const source = context.createMediaStreamSource(stream);
    const chain = this.chain(this.listener, this.listener.storey);
    source.connect(chain.filter);
    return {
      move: (position, storey) => this.place(chain, position, storey),
      stop: () => {
        source.disconnect();
        chain.panner.disconnect();
      },
    };
  }

  /** Short interface sounds without a position. */
  cue(kind: 'success' | 'failure' | 'alert'): void {
    const { context, master } = this;
    if (!context || !master) return;
    const notes = { success: [523, 784], failure: [196, 147], alert: [330, 330] }[kind];
    notes.forEach((hz, index) => {
      const at = context.currentTime + index * 0.14;
      const tone = context.createOscillator();
      const gain = this.envelope(at, 0.25, 0.12);
      tone.type = kind === 'failure' ? 'sawtooth' : 'triangle';
      tone.frequency.value = hz;
      tone.connect(gain).connect(master);
      tone.start(at);
      tone.stop(at + 0.3);
    });
  }

  private chain(at: Point3, storey: Storey, panningModel: PanningModelType = 'HRTF'): Chain {
    const context = this.context!;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    const panner = new PannerNode(context, {
      panningModel, distanceModel: 'inverse', refDistance: 2, rolloffFactor: 1.4, maxDistance: 60,
    });
    filter.connect(panner).connect(this.master!);
    const chain = { panner, filter };
    this.place(chain, at, storey);
    return chain;
  }

  private place({ panner, filter }: Chain, { x, y, z }: Point3, storey: Storey): void {
    const at = this.context!.currentTime;
    panner.positionX.setTargetAtTime(x, at, 0.03);
    panner.positionY.setTargetAtTime(y, at, 0.03);
    panner.positionZ.setTargetAtTime(z, at, 0.03);
    filter.frequency.setTargetAtTime(occlusionCutoff(storey, this.listener), at, 0.08);
  }

  private envelope(at: number, seconds: number, peak: number): GainNode {
    const gain = this.context!.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    return gain;
  }

  private play(recipe: Recipe, position: Point3, storey: Storey, gain: number): void {
    const { context } = this;
    if (!context || context.state !== 'running' || this.playing >= MAX_VOICES || gain <= 0.005) return;
    const chain = this.chain(position, storey, 'equalpower');
    // `setTargetAtTime` would glide in from the origin.
    chain.panner.positionX.setValueAtTime(position.x, context.currentTime);
    chain.panner.positionY.setValueAtTime(position.y, context.currentTime);
    chain.panner.positionZ.setValueAtTime(position.z, context.currentTime);
    chain.filter.frequency.setValueAtTime(occlusionCutoff(storey, this.listener), context.currentTime);

    const at = context.currentTime;
    const { hz, seconds } = recipe;
    const pitch = hz * (0.92 + Math.random() * 0.16);
    const grit = (cutoff: number, q: number, peak: number, length: number, start = at, type: BiquadFilterType = 'bandpass'): void => {
      const source = context.createBufferSource();
      source.buffer = this.noiseBuffer;
      const band = context.createBiquadFilter();
      band.type = type;
      band.frequency.value = cutoff;
      band.Q.value = q;
      source.connect(band).connect(this.envelope(start, length, peak)).connect(chain.filter);
      source.start(start, Math.random(), length + 0.05);
    };
    const tone = (frequency: number, peak: number, length: number, type: OscillatorType = 'sine', fall = 1): void => {
      const source = context.createOscillator();
      source.type = type;
      source.frequency.setValueAtTime(frequency, at);
      if (fall !== 1) source.frequency.exponentialRampToValueAtTime(frequency * fall, at + length);
      source.connect(this.envelope(at, length, peak)).connect(chain.filter);
      source.start(at);
      source.stop(at + length + 0.05);
    };

    switch (recipe.type) {
      case 'thud':
        tone(pitch, gain, seconds, 'sine', 0.5);
        grit(pitch * 4, 0.8, gain * 0.5, seconds * 0.6, at, 'lowpass');
        break;
      case 'clang':
        [1, 2.76, 5.4].forEach((ratio, index) => tone(pitch * ratio, gain * 0.4 / (index + 1), seconds / (index * 0.5 + 1), 'triangle'));
        grit(pitch * 3, 1, gain * 0.4, 0.08);
        break;
      case 'crash':
        for (let shard = 0; shard < 4; shard += 1) {
          grit(pitch * (1 + Math.random() * 2), 4, gain * 0.9, seconds * 0.6, at + shard * 0.05 * Math.random());
        }
        tone(pitch * 2.1, gain * 0.25, seconds, 'triangle');
        break;
      case 'cough':
        grit(pitch, 1.5, gain, 0.14);
        grit(pitch * 0.8, 1.5, gain * 0.8, 0.18, at + 0.2);
        break;
      case 'scrape':
        grit(pitch, 2.5, gain * 0.8, seconds);
        grit(pitch * 1.6, 3, gain * 0.3, seconds * 0.5, at + seconds * 0.3);
    }
    this.playing += 1;
    setTimeout(() => {
      this.playing -= 1;
      chain.panner.disconnect();
      chain.filter.disconnect();
    }, seconds * 1000 + 600);
  }
}
