/**
 * Voice chat (GDD §11.8): WebRTC audio between the players of a room, signalled through the
 * room server ('rtc' messages). A full mesh, opened lazily: two players connect once either of
 * them has the mic on, and stay connected until one leaves. The lower player id offers, with a
 * single sendrecv audio transceiver, so there is never glare or renegotiation: the mic goes in
 * and out with replaceTrack. Muting stops the mic track (the system mic indicator goes off).
 *
 * STUN only, no TURN relay: two players who are both behind strict carrier NAT (common on
 * mobile data) can't hear each other. Add a TURN entry to VOICE_ICE to fix that.
 */
import type { PlayerInfo, RtcSignal } from './protocol';

export const VOICE_ICE: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

export type MicResult = 'on' | 'off' | 'denied' | 'unsupported';

interface Peer {
  pc: RTCPeerConnection;
  offerer: boolean;
  audio: HTMLAudioElement | null;
  /** ICE candidates that arrived before the remote description. */
  pending: RTCIceCandidateInit[];
  restarted: boolean;
}

/** Player ids are `p<n>`: the lower number offers. */
const idNum = (id: string) => Number(id.replace(/\D/g, '')) || 0;

/** Why voice can't work here (null: it can). Capture and peer connections need a secure context. */
export function voiceMissing(): string | null {
  if (window.isSecureContext === false) return 'INSECURE';
  if (typeof RTCPeerConnection === 'undefined') return 'NO WEBRTC';
  if (!navigator.mediaDevices?.getUserMedia) return 'NO MEDIADEVICES';
  return null;
}

export function voiceSupported(): boolean {
  return voiceMissing() === null;
}

const errName = (e: unknown) => String((e as { name?: string } | null)?.name ?? e);

export class VoiceMesh {
  private peers = new Map<string, Peer>();
  private track: MediaStreamTrack | null = null;
  private outputMuted = false;
  private closed = false;
  /** Why the last setMic(true) failed (an error name, for ?debug). */
  lastError = '';
  /** The mic stopped on its own (device lost, call on the phone). */
  onMicLost: () => void = () => {};

  constructor(
    private myId: string,
    private send: (to: string, data: RtcSignal) => void,
  ) {}

  get micOn(): boolean {
    return this.track !== null;
  }

  /** Opens the connections this side offers, and drops the players who left. */
  sync(players: PlayerInfo[]): void {
    if (this.closed || !voiceSupported()) return;
    const ids = new Set(players.map((p) => p.id));
    for (const id of [...this.peers.keys()]) if (!ids.has(id)) this.drop(id);
    for (const p of players) {
      if (p.id === this.myId || this.peers.has(p.id) || !(p.mic || this.micOn)) continue;
      if (idNum(this.myId) < idNum(p.id)) this.open(p.id, true);
    }
  }

  /** A signal from another player. Bad or stale ones are ignored. */
  async signal(from: string, data: RtcSignal): Promise<void> {
    if (this.closed || !voiceSupported()) return;
    try {
      if ('sdp' in data) {
        if (data.sdp.type === 'offer') {
          let peer = this.peers.get(from);
          if (peer?.offerer) return; // only the lower id offers
          peer ??= this.open(from, false);
          await peer.pc.setRemoteDescription(data.sdp);
          const t = peer.pc.getTransceivers()[0];
          if (t) {
            t.direction = 'sendrecv';
            await t.sender.replaceTrack(this.track);
          }
          const answer = await peer.pc.createAnswer();
          await peer.pc.setLocalDescription(answer);
          this.send(from, { sdp: { type: 'answer', sdp: answer.sdp ?? '' } });
          await this.flushIce(peer);
        } else {
          const peer = this.peers.get(from);
          if (!peer?.offerer) return;
          await peer.pc.setRemoteDescription(data.sdp);
          await this.flushIce(peer);
        }
      } else if (data.ice) {
        const peer = this.peers.get(from);
        if (!peer) return;
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.ice);
        else peer.pending.push(data.ice);
      }
    } catch {
      // A signal for a connection that has moved on.
    }
  }

  /** Call from the tap (iOS asks for the mic only from a user gesture). */
  async setMic(on: boolean): Promise<MicResult> {
    if (!on) {
      this.stopTrack();
      return 'off';
    }
    if (this.track) return 'on';
    this.lastError = voiceMissing() ?? '';
    if (this.lastError) return 'unsupported';
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      this.lastError = errName(e);
      if (this.lastError === 'NotAllowedError' || this.lastError === 'SecurityError') return 'denied';
      // Some browsers reject the processing constraints: try a plain mic once.
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e2) {
        this.lastError = errName(e2);
        console.warn('mic:', e, e2);
        return this.lastError === 'NotAllowedError' || this.lastError === 'SecurityError' ? 'denied' : 'unsupported';
      }
    }
    const track = stream.getAudioTracks()[0];
    if (this.closed || !track) {
      for (const t of stream.getTracks()) t.stop();
      return this.closed ? 'off' : 'unsupported';
    }
    this.track = track;
    track.onended = () => {
      if (this.track !== track) return;
      this.stopTrack();
      this.onMicLost();
    };
    for (const p of this.peers.values()) this.attachTrack(p);
    return 'on';
  }

  /** Mutes or unmutes the other players' voices (the game's master mute). */
  setOutputMuted(muted: boolean): void {
    this.outputMuted = muted;
    for (const p of this.peers.values()) if (p.audio) p.audio.muted = muted;
  }

  /** Call on every user gesture: iOS may hold back autoplay until then. */
  resumePlayback(): void {
    for (const p of this.peers.values()) if (p.audio?.paused && p.audio.srcObject) p.audio.play().catch(() => {});
  }

  close(): void {
    this.closed = true;
    this.stopTrack();
    for (const id of [...this.peers.keys()]) this.drop(id);
  }

  /** Test/debug: connection state per player. */
  states(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [id, p] of this.peers) out[id] = p.pc.connectionState;
    return out;
  }

  private open(id: string, offerer: boolean): Peer {
    const pc = new RTCPeerConnection({ iceServers: VOICE_ICE });
    const peer: Peer = { pc, offerer, audio: null, pending: [], restarted: false };
    this.peers.set(id, peer);
    pc.onicecandidate = (e) => {
      if (e.candidate) this.send(id, { ice: e.candidate.toJSON() as { candidate: string } });
    };
    pc.ontrack = (e) => {
      const audio = peer.audio ?? this.makeAudio();
      peer.audio = audio;
      audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      audio.play().catch(() => {});
    };
    const offer = async (iceRestart: boolean) => {
      try {
        const o = await pc.createOffer({ iceRestart });
        await pc.setLocalDescription(o);
        this.send(id, { sdp: { type: 'offer', sdp: o.sdp ?? '' } });
      } catch {
        // Closed meanwhile.
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' && offerer && !peer.restarted) {
        peer.restarted = true;
        void offer(true);
      }
    };
    if (offerer) {
      pc.addTransceiver('audio', { direction: 'sendrecv' });
      this.attachTrack(peer);
      void offer(false);
    }
    return peer;
  }

  private async flushIce(peer: Peer): Promise<void> {
    const list = peer.pending;
    peer.pending = [];
    for (const c of list) await peer.pc.addIceCandidate(c).catch(() => {});
  }

  private attachTrack(peer: Peer): void {
    const t = peer.pc.getTransceivers()[0];
    if (t && t.direction !== 'stopped') t.sender.replaceTrack(this.track).catch(() => {});
  }

  private stopTrack(): void {
    const track = this.track;
    if (!track) return;
    this.track = null;
    for (const p of this.peers.values()) this.attachTrack(p);
    track.stop();
  }

  private makeAudio(): HTMLAudioElement {
    const a = document.createElement('audio');
    a.autoplay = true;
    a.setAttribute('playsinline', '');
    a.muted = this.outputMuted;
    a.hidden = true;
    document.body.appendChild(a);
    return a;
  }

  private drop(id: string): void {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    p.pc.close();
    if (p.audio) {
      p.audio.srcObject = null;
      p.audio.remove();
    }
  }
}
