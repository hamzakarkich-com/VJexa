import { describe, expect, it, vi } from 'vitest';
import {
  evaluateStoredPermission,
  formatMediaAccessError,
  resolvePermissionAction,
} from '../src/components/PermissionDialog';
import {
  executePermissionDecisionFlow,
  subscribeMediaPermissionRequests,
  toNativePermissionKind,
  type NativePermissionRequest,
} from '../src/lib/tauriBridge';

describe('Native WebView2 media permission policy & IPC ordering', () => {
  it('maps frontend kinds to exact Rust IPC kind names', () => {
    expect(toNativePermissionKind('camera')).toBe('camera');
    expect(toNativePermissionKind('mic')).toBe('microphone');
    expect(toNativePermissionKind('midi')).toBe('midi');
  });

  it('evaluates stored choices and remembers only when requested', () => {
    expect(evaluateStoredPermission('ask')).toBe('ask');
    expect(evaluateStoredPermission('allow')).toBe('allow');
    expect(evaluateStoredPermission('deny')).toBe('deny');

    expect(resolvePermissionAction('accept', false, 'ask')).toBe('ask');
    expect(resolvePermissionAction('deny', false, 'ask')).toBe('ask');
    expect(resolvePermissionAction('accept', true, 'ask')).toBe('allow');
    expect(resolvePermissionAction('deny', true, 'ask')).toBe('deny');
    // Resetting back to ask is preserved when not remembering
    expect(resolvePermissionAction('accept', false, 'allow')).toBe('allow');
  });

  it('awaits set_media_permission_policy before getUserMedia proceeds (no nativeRequestId)', async () => {
    const order: string[] = [];
    await executePermissionDecisionFlow({
      kind: 'mic',
      allow: true,
      remember: false,
      setPolicy: async (kind, policy) => {
        await Promise.resolve();
        order.push(`setPolicy:${kind}:${policy}`);
      },
      resolveNativeRequest: async () => {
        order.push('resolveNativeRequest');
      },
      onProceed: (allowed) => {
        order.push(`getUserMedia:${allowed}`);
      },
    });

    expect(order).toEqual(['setPolicy:mic:allow', 'getUserMedia:true']);
  });

  it('awaits set_media_permission_policy before requestMIDIAccess proceeds (no nativeRequestId)', async () => {
    const order: string[] = [];
    await executePermissionDecisionFlow({
      kind: 'midi',
      allow: true,
      remember: true,
      setPolicy: async (kind, policy) => {
        await Promise.resolve();
        order.push(`setPolicy:${kind}:${policy}`);
      },
      resolveNativeRequest: async () => {
        order.push('resolveNativeRequest');
      },
      onProceed: (allowed) => {
        order.push(`requestMIDIAccess:${allowed}`);
      },
    });

    expect(order).toEqual(['setPolicy:midi:allow', 'requestMIDIAccess:true']);
  });

  it('sets policy, resolves deferred WebView2 request, and only then proceeds', async () => {
    const order: string[] = [];
    await executePermissionDecisionFlow({
      kind: 'camera',
      allow: false,
      remember: true,
      nativeRequestId: 42,
      setPolicy: async (kind, policy) => {
        await Promise.resolve();
        order.push(`setPolicy:${kind}:${policy}`);
      },
      resolveNativeRequest: async (id, allow, remember) => {
        await Promise.resolve();
        order.push(`resolve:${id}:${allow}:${remember}`);
      },
      onProceed: (allowed) => {
        order.push(`proceed:${allowed}`);
      },
    });

    expect(order).toEqual([
      'setPolicy:camera:deny',
      'resolve:42:false:true',
      'proceed:false',
    ]);
  });

  it('resolves deferred native MIDI requests before proceeding', async () => {
    const order: string[] = [];
    await executePermissionDecisionFlow({
      kind: 'midi',
      allow: true,
      remember: true,
      nativeRequestId: 101,
      setPolicy: async (kind, policy) => {
        await Promise.resolve();
        order.push(`setPolicy:${kind}:${policy}`);
      },
      resolveNativeRequest: async (id, allow, remember) => {
        await Promise.resolve();
        order.push(`resolve:${id}:${allow}:${remember}`);
      },
      onProceed: (allowed) => {
        order.push(`proceed:${allowed}`);
      },
    });

    expect(order).toEqual([
      'setPolicy:midi:allow',
      'resolve:101:true:true',
      'proceed:true',
    ]);
  });

  it('does not lock session deny policy on one-time Deny (remember=false)', async () => {
    const order: string[] = [];
    await executePermissionDecisionFlow({
      kind: 'camera',
      allow: false,
      remember: false,
      nativeRequestId: 7,
      setPolicy: async (kind, policy) => {
        order.push(`setPolicy:${kind}:${policy}`);
      },
      resolveNativeRequest: async (id, allow, remember) => {
        order.push(`resolve:${id}:${allow}:${remember}`);
      },
      onProceed: (allowed) => {
        order.push(`proceed:${allowed}`);
      },
    });

    expect(order).toEqual(['resolve:7:false:false', 'proceed:false']);
  });

  it('does not lock session allow policy when resolving a deferred native request once', async () => {
    const order: string[] = [];
    await executePermissionDecisionFlow({
      kind: 'mic',
      allow: true,
      remember: false,
      nativeRequestId: 9,
      setPolicy: async (kind, policy) => {
        order.push(`setPolicy:${kind}:${policy}`);
      },
      resolveNativeRequest: async (id, allow, remember) => {
        order.push(`resolve:${id}:${allow}:${remember}`);
      },
      onProceed: (allowed) => {
        order.push(`proceed:${allowed}`);
      },
    });

    expect(order).toEqual(['resolve:9:true:false', 'proceed:true']);
  });

  it('forwards native midi permission request events from Tauri', async () => {
    let listener: ((ev: { payload: { id?: unknown; kind?: unknown } }) => void) | null = null;
    const unlisten = vi.fn();
    const w = window as unknown as {
      __TAURI__?: {
        event?: {
          emit: (event: string, payload?: unknown) => Promise<void>;
          listen: (
            event: string,
            cb: (ev: { payload: { id?: unknown; kind?: unknown } }) => void
          ) => Promise<() => void>;
        };
      };
    };
    const originalTauri = w.__TAURI__;
    w.__TAURI__ = {
      event: {
        emit: async () => {},
        listen: async (_event, cb) => {
          listener = cb;
          return unlisten;
        },
      },
    };

    try {
      const received: NativePermissionRequest[] = [];
      const stop = subscribeMediaPermissionRequests((req) => received.push(req));
      await Promise.resolve();

      listener?.({ payload: { id: 1, kind: 'midi' } });
      listener?.({ payload: { id: 2, kind: 'midi_sysex' } });
      listener?.({ payload: { id: 3, kind: 'microphone' } });
      listener?.({ payload: { id: 4, kind: 'camera' } });
      listener?.({ payload: { id: 5, kind: 'geolocation' } });

      expect(received).toEqual([
        { id: 1, kind: 'midi' },
        { id: 2, kind: 'midi' },
        { id: 3, kind: 'mic' },
        { id: 4, kind: 'camera' },
      ]);

      stop();
      expect(unlisten).toHaveBeenCalledTimes(1);
    } finally {
      if (originalTauri === undefined) {
        delete w.__TAURI__;
      } else {
        w.__TAURI__ = originalTauri;
      }
    }
  });

  it('formats actionable errors for Camera, Mic, and MIDI without scary jargon', () => {
    const camDenied = formatMediaAccessError('camera', { name: 'NotAllowedError' });
    expect(camDenied).toContain('Windows Settings → Privacy & security → Camera');

    const micDenied = formatMediaAccessError('mic', { name: 'PermissionDeniedError' });
    expect(micDenied).toContain('Windows Settings → Privacy & security → Microphone');

    const busy = formatMediaAccessError('camera', { name: 'NotReadableError' });
    expect(busy.toLowerCase()).toContain('busy');

    const midiDenied = formatMediaAccessError('midi', { name: 'SecurityError' });
    expect(midiDenied).toContain('Settings → Preferences');
    expect(midiDenied.toLowerCase()).not.toContain('reprogram');

    const midiUnsupported = formatMediaAccessError('midi', { name: 'NotSupportedError' });
    expect(midiUnsupported.toLowerCase()).toContain('not supported');
  });
});
