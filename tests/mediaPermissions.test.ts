import { describe, expect, it } from 'vitest';
import {
  evaluateStoredPermission,
  formatMediaAccessError,
  resolvePermissionAction,
} from '../src/components/PermissionDialog';
import {
  executePermissionDecisionFlow,
  toNativePermissionKind,
} from '../src/lib/tauriBridge';

describe('Native WebView2 media permission policy & IPC ordering', () => {
  it('maps frontend kinds to exact Rust IPC kind names', () => {
    expect(toNativePermissionKind('camera')).toBe('camera');
    expect(toNativePermissionKind('mic')).toBe('microphone');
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

  it('formats actionable Windows Privacy Settings errors for Camera and Mic', () => {
    const camDenied = formatMediaAccessError('camera', { name: 'NotAllowedError' });
    expect(camDenied).toContain('Windows Settings → Privacy & security → Camera');

    const micDenied = formatMediaAccessError('mic', { name: 'PermissionDeniedError' });
    expect(micDenied).toContain('Windows Settings → Privacy & security → Microphone');

    const busy = formatMediaAccessError('camera', { name: 'NotReadableError' });
    expect(busy.toLowerCase()).toContain('busy');
  });
});
