/**
 * Lightweight Web MIDI API controller manager with MIDI Learn and localStorage persistence.
 * Supports note/pad triggers (clips & live actions) and CC knobs/faders (opacity/volume/speed).
 */

export type MidiActionTarget =
  | 'blackout'
  | 'flash'
  | 'stopAll'
  | 'pauseAll'
  | 'resumeAll'
  | 'masterOpacity'
  | 'masterVolume'
  | 'layerOpacity'
  | 'layerSpeed'
  | `clip:${number}`;

export interface MidiMapping {
  id: string;
  target: MidiActionTarget;
  label: string;
  type: 'note' | 'cc';
  channel: number;
  number: number;
}

export interface MidiInputInfo {
  id: string;
  name: string;
  manufacturer: string;
}

export interface MidiEventPayload {
  type: 'note' | 'cc';
  channel: number;
  number: number;
  /** Normalized 0..1 */
  value: number;
  /** True on note-on with velocity > 0; false on note-off */
  pressed: boolean;
}

const MIDI_STORAGE_KEY = 'vjexa_midi_mappings_v1';

export const MIDI_TARGETS: Array<{ target: MidiActionTarget; label: string; kind: 'button' | 'fader' }> = [
  { target: 'blackout', label: 'Toggle Blackout', kind: 'button' },
  { target: 'flash', label: 'Flash / Strobe (hold)', kind: 'button' },
  { target: 'stopAll', label: 'Stop All Layers', kind: 'button' },
  { target: 'pauseAll', label: 'Pause All', kind: 'button' },
  { target: 'resumeAll', label: 'Resume All', kind: 'button' },
  { target: 'masterOpacity', label: 'Master Opacity', kind: 'fader' },
  { target: 'masterVolume', label: 'Master Volume', kind: 'fader' },
  { target: 'layerOpacity', label: 'Selected Layer Opacity', kind: 'fader' },
  { target: 'layerSpeed', label: 'Selected Layer Speed', kind: 'fader' },
  { target: 'clip:1', label: 'Trigger Clip 1', kind: 'button' },
  { target: 'clip:2', label: 'Trigger Clip 2', kind: 'button' },
  { target: 'clip:3', label: 'Trigger Clip 3', kind: 'button' },
  { target: 'clip:4', label: 'Trigger Clip 4', kind: 'button' },
  { target: 'clip:5', label: 'Trigger Clip 5', kind: 'button' },
  { target: 'clip:6', label: 'Trigger Clip 6', kind: 'button' },
  { target: 'clip:7', label: 'Trigger Clip 7', kind: 'button' },
  { target: 'clip:8', label: 'Trigger Clip 8', kind: 'button' },
  { target: 'clip:9', label: 'Trigger Clip 9', kind: 'button' },
];

function isValidMidiMapping(item: unknown): item is MidiMapping {
  if (!item || typeof item !== 'object') return false;
  const m = item as Record<string, unknown>;
  if (typeof m.id !== 'string' || !m.id.trim()) return false;
  if (typeof m.label !== 'string' || !m.label.trim()) return false;
  if (m.type !== 'note' && m.type !== 'cc') return false;
  if (typeof m.channel !== 'number' || !Number.isInteger(m.channel) || m.channel < 1 || m.channel > 16) {
    return false;
  }
  if (typeof m.number !== 'number' || !Number.isInteger(m.number) || m.number < 0 || m.number > 127) {
    return false;
  }
  if (typeof m.target !== 'string') return false;
  return (
    m.target === 'blackout' ||
    m.target === 'flash' ||
    m.target === 'stopAll' ||
    m.target === 'pauseAll' ||
    m.target === 'resumeAll' ||
    m.target === 'masterOpacity' ||
    m.target === 'masterVolume' ||
    m.target === 'layerOpacity' ||
    m.target === 'layerSpeed' ||
    /^clip:[1-9]\d*$/.test(m.target)
  );
}

export function loadMidiMappings(): MidiMapping[] {
  try {
    const raw = localStorage.getItem(MIDI_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isValidMidiMapping) : [];
  } catch {
    return [];
  }
}

export function saveMidiMappings(mappings: MidiMapping[]): void {
  try {
    localStorage.setItem(MIDI_STORAGE_KEY, JSON.stringify(mappings));
  } catch {
    // ignore storage quota errors
  }
}

export function isWebMidiSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof (navigator as Navigator & { requestMIDIAccess?: unknown }).requestMIDIAccess === 'function';
}

export class MidiController {
  private access: MIDIAccess | null = null;
  private connectSeq = 0;
  private onMessageCb?: (ev: MidiEventPayload) => void;
  private onDevicesCb?: (inputs: MidiInputInfo[]) => void;

  public setHandlers(
    onMessage: (ev: MidiEventPayload) => void,
    onDevices: (inputs: MidiInputInfo[]) => void
  ): void {
    this.onMessageCb = onMessage;
    this.onDevicesCb = onDevices;
  }

  public getInputs(): MidiInputInfo[] {
    if (!this.access) return [];
    const list: MidiInputInfo[] = [];
    this.access.inputs.forEach((inp) => {
      list.push({
        id: inp.id,
        name: inp.name || 'MIDI Device',
        manufacturer: inp.manufacturer || '',
      });
    });
    return list;
  }

  public async connect(): Promise<MidiInputInfo[]> {
    if (!isWebMidiSupported()) {
      throw new Error('Web MIDI API is not supported in this browser or WebView.');
    }
    const seq = ++this.connectSeq;
    this.unbindAccess();
    // Keep sysex strictly false; on Windows WebView2, Rust intercepts
    // PermissionRequested and routes MIDI consent through VJexa's dark PermissionDialog.
    const access = await navigator.requestMIDIAccess({ sysex: false });
    if (seq !== this.connectSeq) {
      return [];
    }
    this.access = access;
    this.bindAllInputs();
    access.onstatechange = () => {
      if (this.access !== access) return;
      this.bindAllInputs();
      this.onDevicesCb?.(this.getInputs());
    };
    const inputs = this.getInputs();
    this.onDevicesCb?.(inputs);
    return inputs;
  }

  private unbindAccess(): void {
    if (!this.access) return;
    this.access.inputs.forEach((inp) => {
      inp.onmidimessage = null;
    });
    this.access.onstatechange = null;
    this.access = null;
  }

  private bindAllInputs(): void {
    if (!this.access) return;
    this.access.inputs.forEach((input) => {
      input.onmidimessage = (ev: MIDIMessageEvent) => {
        const data = ev.data;
        if (!data || data.length < 3) return;
        const status = data[0] & 0xf0;
        const channel = (data[0] & 0x0f) + 1;
        const number = data[1] & 0x7f;
        const val = data[2] & 0x7f;

        if (status === 0x90) {
          this.onMessageCb?.({
            type: 'note',
            channel,
            number,
            value: val / 127,
            pressed: val > 0,
          });
        } else if (status === 0x80) {
          this.onMessageCb?.({
            type: 'note',
            channel,
            number,
            value: 0,
            pressed: false,
          });
        } else if (status === 0xb0) {
          this.onMessageCb?.({
            type: 'cc',
            channel,
            number,
            value: val / 127,
            pressed: val > 63,
          });
        }
      };
    });
  }

  public disconnect(): void {
    this.connectSeq += 1;
    if (!this.access) return;
    this.unbindAccess();
    this.onDevicesCb?.([]);
  }
}
