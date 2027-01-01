/**
 * Browser audio utilities:
 * 1. Downsample Float32 PCM to 16 kHz mono 16-bit PCM WAV (compatible with Whisper, Vosk, Sherpa-ONNX)
 * 2. Real-time RMS Voice Activity Detection (VAD) for hands-free voice chat
 * 3. AudioContext WAV playback unlocked on user click (avoids autoplay blocking)
 */

export function encodeWav16k(samples: Float32Array, inputSampleRate: number): Uint8Array {
  const targetRate = 16000;
  let mono = samples;
  if (inputSampleRate !== targetRate) {
    const ratio = inputSampleRate / targetRate;
    const outLen = Math.max(1, Math.floor(samples.length / ratio));
    mono = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      mono[i] = samples[Math.min(samples.length - 1, Math.floor(i * ratio))];
    }
  }

  const buffer = new ArrayBuffer(44 + mono.length * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + mono.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, mono.length * 2, true);

  let offset = 44;
  for (let i = 0; i < mono.length; i++) {
    const s = Math.max(-1, Math.min(1, mono[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export interface VadController {
  stop: () => void;
  setMuted: (muted: boolean) => void;
}

export function startRealtimeVad(
  stream: MediaStream,
  audioCtx: AudioContext,
  opts: {
    onSpeechStart?: () => void;
    onSpeechEnd: (wavBase64: string) => void;
  }
): VadController {
  const source = audioCtx.createMediaStreamSource(stream);
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);

  let muted = false;
  let speaking = false;
  let silenceFrames = 0;
  let buffers: Float32Array[] = [];

  const RMS_THRESHOLD = 0.008;
  const SILENCE_LIMIT_MS = 900;
  const MIN_SPEECH_SAMPLES = Math.floor(audioCtx.sampleRate * 0.25);
  const msPerBuffer = (4096 / audioCtx.sampleRate) * 1000;

  processor.onaudioprocess = (event) => {
    if (muted) return;
    const input = event.inputBuffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < input.length; i++) {
      sum += input[i] * input[i];
    }
    const rms = Math.sqrt(sum / input.length);

    if (rms > RMS_THRESHOLD) {
      if (!speaking) {
        speaking = true;
        opts.onSpeechStart?.();
      }
      silenceFrames = 0;
      buffers.push(new Float32Array(input));
    } else if (speaking) {
      buffers.push(new Float32Array(input));
      silenceFrames += msPerBuffer;
      if (silenceFrames >= SILENCE_LIMIT_MS) {
        speaking = false;
        silenceFrames = 0;
        const totalLen = buffers.reduce((acc, b) => acc + b.length, 0);
        const merged = new Float32Array(totalLen);
        let pos = 0;
        for (const b of buffers) {
          merged.set(b, pos);
          pos += b.length;
        }
        buffers = [];
        if (totalLen >= MIN_SPEECH_SAMPLES) {
          const wavBytes = encodeWav16k(merged, audioCtx.sampleRate);
          opts.onSpeechEnd(uint8ToBase64(wavBytes));
        }
      }
    }
  };

  source.connect(processor);
  processor.connect(audioCtx.destination);

  return {
    stop: () => {
      processor.disconnect();
      source.disconnect();
    },
    setMuted: (m: boolean) => {
      muted = m;
      if (m) {
        speaking = false;
        buffers = [];
      }
    },
  };
}
