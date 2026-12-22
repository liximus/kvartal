"""Original 120 BPM score and location sound for Kvartal, in 4/4 at 48 kHz."""
import argparse
import json
import wave
from pathlib import Path

import numpy as np
from scipy import signal

RATE = 48000
TAU = np.pi * 2
rng = np.random.default_rng(907)
sin, exp = np.sin, np.exp


def grid(seconds):
    return np.arange(round(seconds * RATE)) / RATE


def hz(note):
    return 440 * 2 ** ((note - 69) / 12)


def filtered(x, low, high):
    filt = signal.butter(2, (low, high), btype='bandpass', fs=RATE, output='sos')
    return signal.sosfilt(filt, x, axis=0)


def air(t, low, high):
    x = filtered(rng.standard_normal(len(t)), low, high)
    return x / (x.std() + 1e-8)


def edge(t, attack=.005, release=.04):
    return np.minimum(1, t / attack) * np.minimum(1, (t[-1] - t) / release)


def mix(track, at, x, pan=0):
    i = round(at * RATE)
    a, b = max(0, -i), min(len(x), len(track) - i)
    if a >= b:
        return
    track[i+a:i+b, 0] += x[a:b] * np.sqrt(1 - pan)
    track[i+a:i+b, 1] += x[a:b] * np.sqrt(1 + pan)


def keys(track, at, note, level, pan=0, length=2.1, felt=False):
    """Detuned tines with a softer, progressively darker second string."""
    t = grid(length)
    phase = TAU * hz(note) * t
    mod = sin(phase * 2.003) * exp(-12*t) * (.22 if felt else .79)
    x = (.60*sin(phase + mod) + .4*sin(phase*1.00175 + .08)
         + .32*sin(phase*2.0008)*exp(-3*t) + .15*sin(phase*3.008)*exp(-7*t)
         + .055*sin(phase*5.014)*exp(-9*t))
    x += .04 * air(t, 900, 4600) * exp(-100*t)
    mix(track, at, level*x*edge(t, .003, .13)*exp((-1.8 if felt else -2.95)*t), pan)


def strings(track, at, chord, level, length=2.8):
    t = grid(length)
    env = edge(t, .42, length - 1.98)
    for i, note in enumerate(chord):
        for side in (-1, 1):
            phase = (TAU * hz(note) * (1 + side*.0024) * t
                     + .21*sin(TAU*1.03*t + i) + rng.random()*TAU)
            x = sin(phase) + .42*sin(2*phase) + .24*sin(3*phase) + .14*sin(4*phase)
            mix(track, at - .26 + i*.027, level*env*x, side*.81)


def bass(track, at, note, length, level):
    t = grid(length)
    a = TAU*hz(note)*(t-.0018*exp(-57*t))
    x = np.tanh(1.34*sin(a)+.43*sin(2*a)+.24*sin(3*a)*exp(-4*t))
    mix(track, at, level*x*edge(t, .016, .074))


def kick(track, at, level=1):
    t = grid(.49)
    a = TAU*(46.25*t-2.95*exp(-33*t)-.47*exp(-265*t))
    x = .62*np.tanh(1.6*sin(a))*exp(-8*t) + .12*air(t, 1200, 6200)*exp(-270*t)
    mix(track, at, level*x*edge(t,.0009))


def clap(track, at, level):
    t = grid(.42)
    body = .27*sin(TAU*(183*t-.72*exp(-58*t)))*exp(-21*t)
    mix(track, at, level*body*edge(t,.001))
    for side in [-1, 1]:
        claps = sum(np.where(t>p,exp(-(t-p)*150),0) for p in (0,.009,.019))
        x = .076*air(t, 970, 9200)*(claps+exp(-16*t))
        mix(track, at + side*.0025, level*x*edge(t, .0005), side*.62)


def hat(track, at, level, pan, open_hat=False):
    t = grid(.25 if open_hat else .105)
    x = air(t, 6250, 15100)*exp((-16 if open_hat else -53)*t)
    mix(track, at, x*edge(t,.002)*level, pan)


def sweep(track, at, level, length=.86):
    t = grid(length)
    for side in (-1, 1):
        p = t/length
        x = air(t, 110, 620)*(1.2-p)+.35*air(t, 1800, 8200)*p
        env = sin(np.pi*p)**3
        mix(track, at - length*(.54-.1*side), level*env*x, side*.87)


def bloom(track, at, level):
    t = grid(2.9)
    # Sub impact, bending into F sharp, and the long diffuse high end of a crash.
    mix(track, at, level*.32*sin(TAU*(46.25*t-1.6*exp(-10*t)))*exp(-2.2*t)*edge(t,.005))
    for side in (-1, 1):
        x = .037*air(t, 4400, 14900) + .02*air(t,320,2600)
        mix(track, at, level*x*exp(-2.1*t)*edge(t,.017), side*.82)


# Root bass and close upper voicings. The ninth is the common tone in the opening.
CHORDS = {
    'f': (30, (54, 57, 61, 64, 68)),   # F#m9
    'd': (38, (50, 57, 61, 64, 66)),   # Dmaj9
    'a': (33, (52, 57, 59, 61, 64)),   # Aadd9
    'e': (40, (52, 56, 59, 64, 66)),   # Eadd9
    'b': (35, (54, 57, 59, 62, 66)),   # Bm7
}
# 0 Moika, 6 map, 14 London, 21 train, 24 PA, 29 search, 33 Kostroma,
# 40 Volga, 46.5 courtyard, 49.5 car, 53 road, 56 skyline, 62 title.
BARS = 'fdae' 'fdae' 'dbfe' 'dbfe' 'fda' 'ebde' 'fdaef' 'dbe' 'a'
DURATION = len(BARS)*2 + 4
HOOK = [
    [(0, 73), (.375, 76), (.75, 80), (1.5, 76)],
    [(.0, 73), (.75, 69), (1.25, 71), (1.5, 73)],
    [(0, 76), (.5, 73), (.875, 71), (1.25, 69)],
    [(.0, 68), (.75, 71), (1.5, 64)],
]


def compose(duration):
    t = grid(duration)
    bed, motif, kit, fx = [np.zeros((len(t), 2)) for _ in range(4)]
    duck = np.ones(len(t))
    for bar, name in enumerate(BARS):
        start = 2*bar
        root, chord = CHORDS[name]
        end = bar == len(BARS)-1
        drive = 4 <= bar < 8 or 16 <= bar < 19 or 23 <= bar < 30
        strings(bed, start, chord, .023 if drive else .019, 5.85 if end else 2.82)
        for i, note in enumerate(chord):
            keys(motif, start+.012*i, note, .042 if drive else .058, (i-2)*.24,
                 4.7 if end else 2.15, True)
        if end:
            bass(bed, start, root, 3.05, .135)
            for s,n in [(0,76),(.375,73),(.75,69),(1.5,81)]:
                keys(motif, start+s, n, .103, -.16, 3.5, True)
            break
        if drive:
            for offset, gate, trans in [(0,.68,0),(.75,.38,0),(1.25,.21,12),(1.5,.43,0)]:
                bass(bed, start+offset, root+trans, gate, .211)
            for j in range(8):
                idx = [1,3,2,4,0,2,1,3][j]
                keys(motif,start+j*.25+.012,chord[idx]+12,.028+(j%2)*.014,
                     (-1)**j*.67,.61)
        else:
            bass(bed, start, root, 1.86 if bar!=30 else 1.23, .102 if bar<2 else .143)

        if bar in (0,1,4,5,6,7,16,17,18,19,23,24,25,26,27,28):
            for offset,note in HOOK[(bar+(bar>=23))%4]:
                keys(motif, start+offset, note, .093 if drive else .086, -.09, 1.86, not drive)
                if bar>=16:
                    keys(motif, start+offset+.014, note-12, .062, .20, 1.19)
        elif bar in (8,9,10,11):
            # Leave room between the offbeats for the passing traffic.
            for j,k in enumerate([0,2,1,3,2]):
                at=start+[0,.375,.75,1.25,1.5][j]
                keys(motif,at,chord[k]+12,.087,(-1)**j*.32,1.1)
                bass(bed,at,root+12,.21,.076)
        elif bar in (2,3,14,15,20,21,22,29,30):
            for j in range(8 if bar not in (20,30) else 4):
                note = chord[[1,2,4,3,1,2,4,2][j]] + 12
                keys(motif, start+j*.25, note, .048+.019*(j%3==0), sin(j*2.3)*.51, 1.43)

        beats = ([0,.5,1,1.5] if drive else
                 [0,.75,1.5] if bar in (2,3,8,9,10,11,14,15,21,22) else [0] if bar==30 else [])
        for s in beats:
            when = start+s
            kick(kit, when, .89 if drive else .69)
            i = round(when*RATE)
            pump = grid(.32)
            duck[i:i+len(pump)] *= 1-.64*exp(-11*pump)
        if drive or bar in (3,8,9,10,11,15,21,22):
            for s in [.5,1.5]:
                clap(kit, start+s+.009, .92 if drive else .60)
            for j in range(16):
                if not drive and j%4!=2:
                    continue
                hat(kit,start+j*.125+(j%2)*.011,[.013,.009,.033,.014][j%4],
                    .38*(-1)**j,j%4==2)
        if bar in (3,7,15,22,26,29):
            for j in range(3):
                clap(kit,start+1.625+.125*j,.19+j*.11)

    # A longer upper line joins the street-level cuts through to the skyline.
    for beat,note,beats in [(0,69,3),(3,73,3),(6,76,2),(8,76,5),(13,71,3),
                            (16,73,3),(19,76,3),(22,78,2),(24,81,4),(28,78,2),(30,76,2)]:
        u=grid(.5*beats+.22)
        for side in [-1,1]:
            phase=TAU*hz(note)*(1+.0035*side)*u+.17*sin(TAU*4.8*u)
            bow=sin(phase)+.43*sin(2*phase)+.25*sin(3*phase)+.1*sin(4*phase)
            mix(bed,46+.5*beat-.06,.032*bow*edge(u,.24,.31),.65*side)

    for s, amp in [(0,.41),(2.5,.57),(6,.69),(10,.87),(14,.68),(18,.45),
                   (21,.53),(29,.62),(33,.94),(37,.56),(40,.38),(43,.62),
                   (46.5,.57),(49.5,.77),(53,.71),(56,.89),(62,1.09)]:
        bloom(fx,s,amp)
    for at,amp,length in [(2.46,.056,1.35),(6,.081,1.6),(9.81,.091,2.4),(14,.054,1.23),
                          (18,.052,1.05),(21,.049,.65),(24,.039,.41),(29,.081,1.54),
                          (33,.101,1.15),(37,.045,.51),(40,.058,1.24),(43,.064,1.12),
                          (46.5,.045,.96),(49.5,.065,.86),(53,.052,1.2),(56,.069,1.54),
                          (62,.084,2.21)]:
        sweep(fx,at,amp,length)

    # Stereo dotted eighth delays into a diffuse, filtered tail.
    for delay, gain in [(.375,.235),(.75,.103),(1.125,.056)]:
        n = round(delay*RATE)
        motif[n:] += filtered(motif[:-n,::-1],390,5050)*gain
    tail = grid(2.6)
    for i in [0,1]:
        impulse = air(tail,270,5300)*exp(-2.6*tail)*edge(tail,.037)
        impulse /= np.linalg.norm(impulse)
        fx[:,i] += .28*signal.oaconvolve(motif[:,i]+.21*kit[:,i],impulse)[:len(t)]

    locations(fx)
    transit(fx)
    music = (bed+.75*motif)*duck[:,None]+kit*.83
    lift = np.interp(t,
        [0,2.2,2.5,5.6,6,9.79,10,14,18,21,23.64,24,28.2,29,30,32.7,33,39.8,40,42.6,43,49.34,49.5,53,56,60.9,61.76,62,67],
        [.5,.63,.94,.87,.94,.46,1,.97,.78,.9,.87,.23,.23,.85,.66,.42,1,.82,.59,.78,1,.52,1,1,.92,.79,.28,1,.62])
    x = music*lift[:,None]+fx
    x = filtered(x, 28, 18600)
    return .89*np.tanh(x*1.56)*edge(t,.025,1.54)[:,None]


def transit(fx):
    # Tyres spread from one side to the other, motor pitch falls at the pass.
    for at,side,speed in [(11.94,1,10),(43.76,-1,11),(52.5,-1,21),(53.72,1,22),(54.68,-1,17)]:
        t=grid(2.1)
        along=(t-1.05)*speed
        distance=np.hypot(3.2,along)
        motor=sin(TAU*109*(t-distance/343))+.45*sin(TAU*218*(t-distance/343))
        hiss=air(t,300,3300)+.38*air(t,2100,7000)
        mix(fx,at,(.046*motor+.028*hiss)*edge(t,.22,.33)*3.2/distance,side*.88*along/distance)

    # Bus motor, air line, then a soft two-note chime cut into the cabin.
    t=grid(5.23)
    phase=TAU*(67*t+1.23*t*t)+.43*sin(19*t)
    level=np.interp(t,[0,.2,.3,5.23],[.5,.5,.32,.32])
    motor=.058*sin(phase)+.028*sin(2*phase)+.012*sin(4*phase)+.014*air(t,100,810)
    mix(fx,23.72,motor*level*edge(t,.18,.3),-.17)
    t=grid(.48)
    mix(fx,23.56,.027*air(t,1450,6500)*edge(t,.06,.36),-.38)
    for at,note in [(23.96,76),(24.17,73)]:
        t=grid(.62)
        phase=TAU*hz(note)*t
        mix(fx,at,.114*(sin(phase)+.2*sin(2*phase))*edge(t,.011)*exp(-6*t))

    # A baked line from data_core.announcer. Exports need no TTS runtime.
    with wave.open(str(Path(__file__).with_name('seligerskaya.wav')),'rb') as clip:
        samples=np.frombuffer(clip.readframes(clip.getnframes()),'<i2')/32768.
        voice=signal.resample_poly(samples,RATE,clip.getframerate())
    voice=filtered(voice,165,5600)
    voice=.72*np.tanh(voice*2.7)
    for delay,level,pan in [(0,1,0),(.026,.12,-.64),(.049,.1,.76),(.083,.053,-.32)]:
        mix(fx,24.53+delay,voice*level,pan)

    # Single exterior pass on the Moscow Central Circle.
    t=grid(3.35)
    env=edge(t,.48,.42)
    phase=TAU*(161*t+4*t*t)
    whine=.014*sin(phase)+.012*sin(phase*2)+.006*sin(phase*4)
    for side in [-1,1]:
        wheels=.032*air(t,67,392)+.014*air(t,790,4610)
        mix(fx,20.8,env*(whine+wheels),side*.72)
    for i in range(6):
        for j in [0,.117]:
            t=grid(.17)
            thump=.091*air(t,70,260)+.026*air(t,1600,7900)
            mix(fx,21.06+i*.487+j,thump*edge(t,.005)*exp(-20*t),(-1)**i*.42)


    # Third-person engine, shift, then the passing cars take over.
    t = grid(3.91)
    freq = np.interp(t,[0,1.33,1.47,3.8],[81,126,91,143])
    phase = TAU*np.cumsum(freq)/RATE
    engine = sum(a*sin(i*phase+.20*sin(23*t)) for i,a in
                 [(1,.052),(2,.024),(3,.012),(4,.011),(6,.007),(8,.003)])
    mix(fx,49.35,(engine+.015*air(t,160,2300))*edge(t,.24,.46))


def locations(fx):
    for side in (-1,1):
        # City air, distant tyres and the uneven wash of the canal.
        t = grid(66)
        mix(fx, 0, .006*air(t,100,850)*edge(t,.8,2), side*.88)
        for start, duration in [(0,4.1),(17.92,2.99),(39.58,3.84)]:
            t = grid(duration)
            ripples = .65+.21*sin(TAU*1.35*t)+.18*sin(TAU*.47*t+side)
            wash = .012*air(t,320,960)+.0065*air(t,1670,6600)
            mix(fx,start,ripples*wash*edge(t,.4,.48),side*.72)
    # Bird calls answer each other across the canal and the courtyard.
    for s, base in [(.42,2610),(.62,2150),(15.26,2480),(15.48,3020),
                    (40.21,2720),(40.395,2210),(41.91,3060),(42.105,2590),
                    (47.63,2600),(47.86,2900),(37.8,2380),(37.97,2170)]:
        t = grid(.156)
        f = base+665*sin(31*t)
        mix(fx,s,.021*sin(TAU*np.cumsum(f)/RATE)*edge(t,.055,.098),.64*sin(s))
    for start,count in [(40,6),(46.5,6)]:
        for i in range(count):
            t = grid(.30)
            step = .105*air(t,65,191)*exp(-23*t)+.031*air(t,900,5700)*exp(-13*t)
            mix(fx,start+.1+i*.485,step*edge(t,.012),(-1)**i*.26)

    # Typing in the city search, followed by a short resolving interval.
    for i,at in enumerate([30.02,30.21,30.39,30.58,30.74,30.91,31.03,31.21,32.21]):
        t = grid(.115)
        tap = .125*sin(TAU*(468+38*(i%3))*t)+.085*air(t,1400,6000)
        mix(fx,at,tap*exp(-58*t)*edge(t,.001),.19*sin(i))
    keys(fx,32.24,73,.137,-.21,.66)
    keys(fx,32.44,80,.12,.23,1.34)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--timeline', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    # Partial renders use the corresponding sections from the full arrangement.
    master = compose(DURATION)
    u = np.linspace(0, 1, round(1.6*RATE), endpoint=False)[:, None]
    master[:len(u)] *= u*u*(3-2*u)
    if args.timeline:
        meta = json.loads(args.timeline.read_text())
        # Treat adjacent shots as one excerpt. Only non-contiguous cuts
        # need a fade, otherwise the music dips in the middle of a phrase.
        spans = []
        for scene in meta['scenes']:
            start = round(scene.get('scoreStart', scene['start'])*RATE)
            end = start + round(scene['duration']*RATE)
            if start < 0 or end > len(master) or end <= start:
                raise ValueError(f"Outside the score: {scene['id']}")
            if spans and spans[-1][1] == start:
                spans[-1] = (spans[-1][0], end)
            else:
                spans.append((start, end))
        parts = []
        for start, end in spans:
            part = master[start:end].copy()
            fade = np.linspace(0, 1, min(len(part)//2, 1200))[:, None]
            if start > 0:
                part[:len(fade)] *= fade
            if end < len(master):
                part[-len(fade):] *= fade[::-1]
            parts.append(part)
        master = np.concatenate(parts)
    args.out.parent.mkdir(parents=True,exist_ok=True)
    with wave.open(str(args.out), 'wb') as out:
        out.setparams((2,2,RATE,len(master),'NONE','not compressed'))
        out.writeframes(np.round(master*32767).astype('<i2').tobytes())


if __name__ == '__main__':
    main()
