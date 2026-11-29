import { Injectable, NgZone, OnDestroy } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { Video } from '../video/video';
import { VttSync } from '../vttsync/vttsync';
import { MediaKind, MediaPlaybackService } from '../media/media-playback.service';

/**
 * The call (LiveKit room) and the VTT session live in whichever window joined them, but a
 * broadcast can be started from any window. Every window advertises what it is running and
 * runs actions on behalf of the others, so callers see the features as active everywhere.
 */
export interface WindowFeatureStatus {
  callConnected: boolean;
  callChannelId: string | null;
  vttConnected: boolean;
  canSetVttBackground: boolean;
}

export type CrossWindowAction =
  | { type: 'call-overlay-text'; text: string }
  | { type: 'call-overlay-image'; url: string }
  | { type: 'call-atmosphere'; url: string }
  | { type: 'call-media'; url: string; filename: string; kind: MediaKind }
  | { type: 'vtt-background'; url: string }
  | { type: 'vtt-token'; name: string; icon: string };

type FeatureMessage =
  | { type: 'status'; sourceId: string; status: WindowFeatureStatus }
  | { type: 'gone'; sourceId: string }
  | { type: 'status-request'; sourceId: string }
  | { type: 'action'; sourceId: string; targetId: string; requestId: string; action: CrossWindowAction }
  | { type: 'action-result'; sourceId: string; targetId: string; requestId: string; ok: boolean; error?: string };

interface RemoteStatus {
  status: WindowFeatureStatus;
  seenAt: number;
}

const EMPTY_STATUS: WindowFeatureStatus = {
  callConnected: false,
  callChannelId: null,
  vttConnected: false,
  canSetVttBackground: false,
};

@Injectable({ providedIn: 'root' })
export class CrossWindowFeaturesService implements OnDestroy {
  private static readonly tauriEvent = 'dd-platform-window-features';
  private static readonly channelName = 'dd-platform-window-features';
  private static readonly pollMs = 1000;
  private static readonly heartbeatMs = 3000;
  private static readonly expiryMs = 8000;
  private static readonly actionTimeoutMs = 15000;

  private readonly instanceId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  private readonly remote = new Map<string, RemoteStatus>();
  private readonly pending = new Map<string, { resolve: (ok: boolean) => void; reject: (error: Error) => void; timeoutId: number }>();
  private readonly broadcastChannel?: BroadcastChannel;
  private tauriUnlisten?: UnlistenFn;
  private pollTimer?: number;
  private localStatus: WindowFeatureStatus = EMPTY_STATUS;
  private lastHeartbeatAt = 0;

  /** Features available to this window, whether they run here or in another window. */
  readonly features$ = new BehaviorSubject<WindowFeatureStatus>(EMPTY_STATUS);

  constructor(
    private video: Video,
    private vttSync: VttSync,
    private mediaPlayback: MediaPlaybackService,
    private zone: NgZone,
  ) {
    if (typeof window === 'undefined') return;

    if (!this.isTauriRuntime() && typeof BroadcastChannel !== 'undefined') {
      this.broadcastChannel = new BroadcastChannel(CrossWindowFeaturesService.channelName);
      this.broadcastChannel.onmessage = event => this.zone.run(() => this.handleMessage(event.data));
    }

    void this.setupTauri().finally(() => {
      this.send({ type: 'status-request', sourceId: this.instanceId });
      this.tick(true);
    });

    this.zone.runOutsideAngular(() => {
      this.pollTimer = window.setInterval(() => this.zone.run(() => this.tick()), CrossWindowFeaturesService.pollMs);
    });
    window.addEventListener('beforeunload', this.announceGone);
  }

  ngOnDestroy() {
    window.clearInterval(this.pollTimer);
    window.removeEventListener('beforeunload', this.announceGone);
    this.announceGone();
    this.tauriUnlisten?.();
    this.broadcastChannel?.close();
  }

  get features(): WindowFeatureStatus {
    return this.features$.value;
  }

  /** Re-reads this window's state and asks the other windows for theirs. */
  refresh() {
    this.send({ type: 'status-request', sourceId: this.instanceId });
    this.tick(true);
  }

  /** Runs the action here when this window owns the feature, otherwise in the window that does. */
  async run(action: CrossWindowAction): Promise<boolean> {
    if (this.canRunLocally(action)) {
      return this.execute(action);
    }

    const targetId = this.findOwner(action);
    if (!targetId) {
      console.warn('[CrossWindowFeatures] No window can run', action.type);
      return false;
    }

    const requestId = `${this.instanceId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    return new Promise<boolean>((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Timed out waiting for another window to run ${action.type}`));
      }, CrossWindowFeaturesService.actionTimeoutMs);

      this.pending.set(requestId, { resolve, reject, timeoutId });
      this.send({ type: 'action', sourceId: this.instanceId, targetId, requestId, action });
    });
  }

  private tick(forceAnnounce = false) {
    const next = this.readLocalStatus();
    const changed = !this.sameStatus(next, this.localStatus);
    this.localStatus = next;

    const now = Date.now();
    if (changed || forceAnnounce || now - this.lastHeartbeatAt >= CrossWindowFeaturesService.heartbeatMs) {
      this.lastHeartbeatAt = now;
      this.send({ type: 'status', sourceId: this.instanceId, status: next });
    }

    for (const [id, entry] of this.remote) {
      if (now - entry.seenAt > CrossWindowFeaturesService.expiryMs) {
        this.remote.delete(id);
      }
    }

    this.recompute();
  }

  private readLocalStatus(): WindowFeatureStatus {
    const callConnected = this.video.isCallConnected();
    return {
      callConnected,
      callChannelId: callConnected ? this.video.currentChannelId : null,
      vttConnected: this.vttSync.isConnected,
      canSetVttBackground: this.vttSync.canSetBroadcastBackground(),
    };
  }

  private recompute() {
    const statuses = [this.localStatus, ...Array.from(this.remote.values()).map(entry => entry.status)];
    const callOwner = statuses.find(status => status.callConnected);
    const merged: WindowFeatureStatus = {
      callConnected: !!callOwner,
      callChannelId: callOwner?.callChannelId ?? null,
      vttConnected: statuses.some(status => status.vttConnected),
      canSetVttBackground: statuses.some(status => status.canSetVttBackground),
    };

    if (!this.sameStatus(merged, this.features$.value)) {
      this.features$.next(merged);
    }
  }

  private canRunLocally(action: CrossWindowAction): boolean {
    return this.statusAllows(this.readLocalStatus(), action);
  }

  private statusAllows(status: WindowFeatureStatus, action: CrossWindowAction): boolean {
    switch (action.type) {
      case 'call-overlay-text':
      case 'call-overlay-image':
      case 'call-atmosphere':
      case 'call-media':
        return status.callConnected;
      case 'vtt-background':
        return status.canSetVttBackground;
      case 'vtt-token':
        return status.vttConnected;
    }
  }

  private findOwner(action: CrossWindowAction): string | null {
    let best: { id: string; seenAt: number } | null = null;
    for (const [id, entry] of this.remote) {
      if (this.statusAllows(entry.status, action) && (!best || entry.seenAt > best.seenAt)) {
        best = { id, seenAt: entry.seenAt };
      }
    }
    return best?.id ?? null;
  }

  private async execute(action: CrossWindowAction): Promise<boolean> {
    switch (action.type) {
      case 'call-overlay-text':
        return this.video.broadcastOverlayText(action.text);
      case 'call-overlay-image':
        this.video.broadcastOverlayImage(action.url);
        return true;
      case 'call-atmosphere':
        this.video.broadcastTemporaryAtmosphereBackground(action.url);
        return true;
      case 'call-media':
        await this.mediaPlayback.playUploadedOnCall({ url: action.url, filename: action.filename }, action.kind);
        return true;
      case 'vtt-background':
        return this.vttSync.setBroadcastBackground(action.url);
      case 'vtt-token': {
        const engine = this.vttSync.getEngine();
        if (!engine) return false;
        const options = { id: crypto.randomUUID(), name: action.name, icon: action.icon, isPlayer: false };
        engine.addToken(100, 100, options, false);
        this.vttSync.broadcastAction('token-added', { x: 100, y: 100, options });
        return true;
      }
    }
  }

  private handleMessage(message: FeatureMessage | null | undefined) {
    if (!message || message.sourceId === this.instanceId) return;

    switch (message.type) {
      case 'status':
        this.remote.set(message.sourceId, { status: message.status, seenAt: Date.now() });
        this.recompute();
        return;
      case 'gone':
        this.remote.delete(message.sourceId);
        this.recompute();
        return;
      case 'status-request':
        this.lastHeartbeatAt = Date.now();
        this.send({ type: 'status', sourceId: this.instanceId, status: this.readLocalStatus() });
        return;
      case 'action':
        if (message.targetId === this.instanceId) void this.runRemoteAction(message);
        return;
      case 'action-result': {
        if (message.targetId !== this.instanceId) return;
        const pending = this.pending.get(message.requestId);
        if (!pending) return;
        this.pending.delete(message.requestId);
        window.clearTimeout(pending.timeoutId);
        if (message.error) {
          pending.reject(new Error(message.error));
        } else {
          pending.resolve(message.ok);
        }
        return;
      }
    }
  }

  private async runRemoteAction(message: Extract<FeatureMessage, { type: 'action' }>) {
    let ok = false;
    let error: string | undefined;
    try {
      ok = this.canRunLocally(message.action) && await this.execute(message.action);
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
      console.error('[CrossWindowFeatures] Failed to run action for another window', message.action.type, caught);
    }

    this.send({
      type: 'action-result',
      sourceId: this.instanceId,
      targetId: message.sourceId,
      requestId: message.requestId,
      ok,
      error,
    });
  }

  private announceGone = () => {
    this.send({ type: 'gone', sourceId: this.instanceId });
  };

  private send(message: FeatureMessage) {
    this.broadcastChannel?.postMessage(message);

    if (!this.isTauriRuntime()) return;
    void import('@tauri-apps/api/event')
      .then(({ emit }) => emit(CrossWindowFeaturesService.tauriEvent, message))
      .catch(error => console.warn('[CrossWindowFeatures] Failed to send message', error));
  }

  private async setupTauri() {
    if (!this.isTauriRuntime()) return;

    try {
      const { listen } = await import('@tauri-apps/api/event');
      this.tauriUnlisten = await listen<FeatureMessage>(CrossWindowFeaturesService.tauriEvent, event => {
        this.zone.run(() => this.handleMessage(event.payload));
      });
    } catch (error) {
      console.warn('[CrossWindowFeatures] Tauri events are unavailable', error);
    }
  }

  private sameStatus(a: WindowFeatureStatus, b: WindowFeatureStatus): boolean {
    return a.callConnected === b.callConnected &&
      a.callChannelId === b.callChannelId &&
      a.vttConnected === b.vttConnected &&
      a.canSetVttBackground === b.canSetVttBackground;
  }

  private isTauriRuntime(): boolean {
    return typeof window !== 'undefined' && !!(window as any).__TAURI_INTERNALS__;
  }
}
