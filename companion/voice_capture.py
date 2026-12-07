"""Capture one local voice session and emit finalized speech segments as JSON lines."""
import json
import queue
import sys
import time
import numpy as np
import sounddevice as sd
from faster_whisper import WhisperModel

def emit(kind, **values):
    print(json.dumps({"type": kind, **values}), flush=True)

def main():
    model = WhisperModel('base.en', device='cpu', compute_type='int8', local_files_only=True)
    frames = queue.Queue()
    rate, block = 16000, 800
    def receive(indata, _frames, _time, _status):
        frames.put(indata[:, 0].copy())
    last_voice = time.monotonic()
    started = None
    chunks = []
    emit('ready')
    with sd.InputStream(samplerate=rate, channels=1, dtype='float32', blocksize=block, callback=receive):
        while time.monotonic() - last_voice < 20:
            try:
                frame = frames.get(timeout=0.5)
            except queue.Empty:
                continue
            now = time.monotonic()
            active = float(np.sqrt(np.mean(frame * frame))) > 0.012
            if active:
                last_voice = now
                if started is None:
                    started = now
            if started is not None:
                chunks.append(frame)
                if now - last_voice > 2.7 or now - started > 45:
                    audio = np.concatenate(chunks)
                    chunks = []
                    started = None
                    segments, _ = model.transcribe(audio, language='en', beam_size=1, vad_filter=False, condition_on_previous_text=False)
                    text = ' '.join(segment.text.strip() for segment in segments).strip()
                    if text:
                        emit('transcript', text=text)
    emit('idle')

try:
    main()
except Exception as exc:
    emit('error', message=str(exc))
    sys.exit(1)
