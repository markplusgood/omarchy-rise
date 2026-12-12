#!/usr/bin/env python3
"""Builds the bundled alarm sounds in sounds/ from scratch.

Every sound is synthesized here, so the files are original and ship under the
plugin's MIT license. Needs numpy and ffmpeg (with libvorbis); only the
maintainer runs this, the plugin just plays the .oga files.

    python3 tools/make-sounds.py
"""

import os
import subprocess
import tempfile
import wave

import numpy as np

RATE = 48000
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "sounds")
rng = np.random.default_rng(7)


def t_of(seconds):
    return np.arange(int(seconds * RATE)) / RATE


def silence(seconds):
    return np.zeros(int(seconds * RATE))


def place(track, sound, at):
    i = int(at * RATE)
    end = min(len(track), i + len(sound))
    track[i:end] += sound[: end - i]


def fade_edges(x, ms=4):
    n = int(RATE * ms / 1000)
    ramp = np.linspace(0, 1, n)
    x[:n] *= ramp
    x[-n:] *= ramp[::-1]
    return x


def lowpass(x, cutoff):
    # One-pole, run twice: soft and cheap.
    a = np.exp(-2 * np.pi * cutoff / RATE)
    for _ in range(2):
        y = np.empty_like(x)
        acc = 0.0
        for i, v in enumerate(x):
            acc = (1 - a) * v + a * acc
            y[i] = acc
        x = y
    return x


def highpass(x, cutoff):
    return x - lowpass(x, cutoff)


def normalize(x, peak=0.89):
    return x * (peak / max(1e-9, np.max(np.abs(x))))


# ------------------------------------------------------------------ sounds


def digital():
    """The bedside digital clock: four quick beeps, a pause, again."""
    beep_t = t_of(0.09)
    f = 2730.0
    # A softened square: odd harmonics, rolled off.
    tone = sum(np.sin(2 * np.pi * f * k * beep_t) / k ** 1.6 for k in (1, 3, 5))
    beep = fade_edges(tone, 3)
    track = silence(1.6)
    for i in range(4):
        place(track, beep, i * 0.16)
    return normalize(track, 0.6)


def bell():
    """A wind-up twin-bell clock: a hammer rattling between two bells."""
    def strike(f0, length=0.35):
        t = t_of(length)
        # Bell partials are inharmonic; the high ones die first.
        partials = [(1.0, 1.0, 9), (2.76, 0.55, 14), (5.4, 0.3, 22), (8.93, 0.18, 30)]
        x = sum(a * np.sin(2 * np.pi * f0 * r * t) * np.exp(-d * t) for r, a, d in partials)
        click = rng.normal(0, 1, len(t)) * np.exp(-t * 400) * 0.4
        return x + click

    left, right = strike(1480), strike(1630)
    track = silence(2.6)
    rate = 1 / 26.0
    n = int(1.9 / rate)
    for i in range(n):
        wobble = 0.85 + 0.15 * np.sin(i * 0.7)
        place(track, (left if i % 2 == 0 else right) * wobble, i * rate)
    return normalize(track, 0.75)


def chimes():
    """A gentle rising arpeggio on a soft mallet instrument."""
    notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1174.66, 1318.51]
    track = silence(3.6)
    for i, f in enumerate(notes):
        t = t_of(1.6)
        x = (np.sin(2 * np.pi * f * t) + 0.25 * np.sin(2 * np.pi * f * 4 * t) * np.exp(-t * 8)
             + 0.1 * np.sin(2 * np.pi * f * 10 * t) * np.exp(-t * 30))
        x *= np.exp(-t * 2.6) * (1 - np.exp(-t * 400))
        place(track, x, i * 0.28)
    return normalize(track, 0.7)


def clock_radio():
    """6:00 on a flip-clock radio: the card drops, the dial finds a station,
    and a cheerful tune (an original one) comes through a small speaker."""
    track = silence(10.4)

    # The flip card: a plastic clack and a low thud.
    t = t_of(0.12)
    clack = highpass(rng.normal(0, 1, len(t)), 1800) * np.exp(-t * 90)
    thud = np.sin(2 * np.pi * 95 * t) * np.exp(-t * 45)
    place(track, clack * 0.9 + thud * 0.8, 0.05)

    # Tuning in: static with a whistle that slides down into place.
    t = t_of(1.1)
    static = highpass(rng.normal(0, 1, len(t)), 900) * 0.35 * np.linspace(1, 0.2, len(t))
    sweep = np.sin(2 * np.pi * np.cumsum(np.linspace(2400, 600, len(t))) / RATE) * 0.12
    place(track, static + sweep * np.linspace(1, 0, len(t)), 0.3)

    # The tune: a bouncy ukulele-and-bass jingle in G, 116 bpm.
    beat = 60 / 116
    start = 1.35
    G, C, D, Em = 196.0, 261.63, 293.66, 164.81
    melody = [  # (beat, semitones above G4, length in beats)
        (0, 4, .5), (.5, 7, .5), (1, 9, 1), (2, 7, .5), (2.5, 4, .5), (3, 2, 1),
        (4, 4, .5), (4.5, 5, .5), (5, 7, .5), (5.5, 9, .5), (6, 12, 1.5), (7.5, 11, .5),
        (8, 9, .5), (8.5, 7, .5), (9, 5, 1), (10, 4, .5), (10.5, 2, .5), (11, 4, 1),
        (12, 7, .5), (12.5, 9, .5), (13, 7, .5), (13.5, 4, .5), (14, 2, 1), (15, 0, 1),
    ]
    chords = [G, C, D, G, Em, C, D, G]

    def pluck(f, length):
        t = t_of(length)
        x = sum(np.sin(2 * np.pi * f * k * t) / k ** 1.3 for k in (1, 2, 3, 4))
        return x * np.exp(-t * 5) * (1 - np.exp(-t * 600))

    for b, semi, length in melody:
        place(track, pluck(392.0 * 2 ** (semi / 12), length * beat + 0.2) * 0.55, start + b * beat)
    for bar, root in enumerate(chords):
        for k in range(2):
            at = start + (bar * 2 + k) * beat
            place(track, pluck(root / 2, beat * 0.9) * 0.5, at)
            for interval in (0, 4, 7):
                place(track, pluck(root * 2 ** (interval / 12), 0.25) * 0.12, at + beat / 2)

    # A small speaker: band-limited, a little crunchy, with faint hiss.
    radio = track.copy()
    radio[int(1.3 * RATE):] = highpass(lowpass(radio[int(1.3 * RATE):], 3200), 280)
    radio = np.tanh(radio * 1.6) / 1.6
    radio += rng.normal(0, 0.004, len(radio))
    return normalize(fade_edges(radio, 30), 0.7)


SOUNDS = {"digital": digital, "bell": bell, "chimes": chimes, "clock-radio": clock_radio}


def write_oga(name, samples):
    os.makedirs(OUT, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        wav = os.path.join(tmp, name + ".wav")
        with wave.open(wav, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
        dest = os.path.join(OUT, name + ".oga")
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", wav, "-c:a", "libvorbis", "-q:a", "4",
                        "-metadata", "title=Rise: " + name, "-metadata", "copyright=MIT, Rise contributors", dest],
                       check=True)
        print("%-12s %5.1fs  %6d bytes" % (name, len(samples) / RATE, os.path.getsize(dest)))


if __name__ == "__main__":
    for name, make in SOUNDS.items():
        write_oga(name, make())
