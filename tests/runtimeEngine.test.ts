import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTPUT_SETTINGS, sanitizeOutputSettings } from '../src/lib/media';
import { buildCapabilityNotes, formatBinarySourceLabel } from '../src/lib/tauriBridge';

describe('outputEngine preferences sanitization', () => {
  it('defaults outputEngine to webview2', () => {
    expect(DEFAULT_OUTPUT_SETTINGS.outputEngine).toBe('webview2');
    expect(sanitizeOutputSettings(undefined).outputEngine).toBe('webview2');
    expect(sanitizeOutputSettings({}).outputEngine).toBe('webview2');
  });

  it('preserves valid d3d11 selection and falls back on unknown values', () => {
    expect(sanitizeOutputSettings({ outputEngine: 'd3d11' }).outputEngine).toBe('d3d11');
    expect(sanitizeOutputSettings({ outputEngine: 'webview2' }).outputEngine).toBe('webview2');
    expect(
      sanitizeOutputSettings({ outputEngine: 'vulkan' as unknown as 'webview2' }).outputEngine
    ).toBe('webview2');
  });
});

describe('FFmpeg runtime source labels and capability notes', () => {
  it('formats all binary source origins clearly for users', () => {
    expect(formatBinarySourceLabel('bundled-resource')).toBe('Bundled');
    expect(formatBinarySourceLabel('app-managed')).toBe('Auto-installed');
    expect(formatBinarySourceLabel('system-path')).toBe('System PATH');
    expect(formatBinarySourceLabel('env-override')).toBe('Env Override');
    expect(formatBinarySourceLabel('missing')).toBe('Missing');
    expect(formatBinarySourceLabel(undefined)).toBe('Missing');
  });

  it('reports bundled FFmpeg/ffprobe and standby D3D11 accurately', () => {
    const notes = buildCapabilityNotes({
      ffmpegAvailable: true,
      ffmpegVersion: 'ffmpeg version 7.1',
      ffmpegSource: 'bundled-resource',
      ffprobeAvailable: true,
      ffprobeVersion: 'ffprobe version 7.1',
      ffprobeSource: 'app-managed',
      nativeRenderer: {
        d3d11Compiled: true,
        deviceCreated: false,
        adapterName: null,
        gpuClass: null,
        isHardwareAdapter: false,
        nv12SrvSupported: false,
        swapchainActive: false,
        outputHwndActive: false,
        width: 0,
        height: 0,
        presentedFrames: 0,
        droppedLateFrames: 0,
        deviceLostRecoveries: 0,
        presentedFps: 0,
        decoderFps: 0,
        clockDriftMs: 0,
        lastFrameFormat: null,
        lastError: null,
      },
    });

    const joined = notes.join('\n');
    expect(joined).toContain('Bundled');
    expect(joined).toContain('Auto-installed');
    expect(joined).toContain('Settings -> Output');
    expect(joined).not.toContain('not found on PATH');
  });

  it('surfaces active D3D11 adapter info or errors honestly', () => {
    const activeNotes = buildCapabilityNotes({
      ffmpegAvailable: false,
      ffmpegVersion: null,
      ffmpegSource: 'missing',
      ffprobeAvailable: false,
      ffprobeVersion: null,
      ffprobeSource: 'missing',
      nativeRenderer: {
        d3d11Compiled: true,
        deviceCreated: true,
        adapterName: 'Intel(R) Iris(R) Xe Graphics',
        gpuClass: 'integrated-intel',
        isHardwareAdapter: true,
        nv12SrvSupported: true,
        swapchainActive: true,
        outputHwndActive: true,
        width: 1920,
        height: 1080,
        presentedFrames: 120,
        droppedLateFrames: 1,
        deviceLostRecoveries: 0,
        presentedFps: 59.94,
        decoderFps: 60.0,
        clockDriftMs: 2.1,
        lastFrameFormat: 'Nv12',
        lastError: null,
      },
    });

    const joinedActive = activeNotes.join('\n');
    expect(joinedActive).toContain('Intel(R) Iris(R) Xe Graphics');
    expect(joinedActive).toContain('Hardware GPU');
    expect(joinedActive).toContain('120 frames presented');
    expect(joinedActive).toContain('Install FFmpeg Runtime');

    const errorNotes = buildCapabilityNotes({
      ffmpegAvailable: false,
      ffmpegVersion: null,
      ffprobeAvailable: false,
      ffprobeVersion: null,
      nativeRenderer: {
        d3d11Compiled: true,
        deviceCreated: false,
        adapterName: null,
        gpuClass: null,
        isHardwareAdapter: false,
        nv12SrvSupported: false,
        swapchainActive: false,
        outputHwndActive: false,
        width: 0,
        height: 0,
        presentedFrames: 0,
        droppedLateFrames: 0,
        deviceLostRecoveries: 0,
        presentedFps: 0,
        decoderFps: 0,
        clockDriftMs: 0,
        lastFrameFormat: null,
        lastError: 'CreateSwapChainForHwnd failed',
      },
    });
    expect(errorNotes.join('\n')).toContain('CreateSwapChainForHwnd failed');
  });
});
