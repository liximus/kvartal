// The same master as the film, compressed for the interactive preview.
// A decoded buffer allows precise seeks even on a server with no Range support.
export class TrailerMusic {
  constructor() {
    this.muted = false;
    this.wanted = false;
    this.offset = 0;
  }
  async start() {
    if (this.muted) return;
    this.wanted = true;
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
      this.loading = fetch(new URL('./score.mp3', import.meta.url))
        .then(response => response.arrayBuffer())
        .then(bytes => this.ctx.decodeAudioData(bytes));
    }
    try {
      await this.ctx.resume();
      this.buffer = await this.loading;
      if (this.wanted && !this.source) this.playFromOffset();
    } catch (error) {
      console.warn('Не удалось запустить музыку трейлера', error);
    }
  }
  playFromOffset() {
    this.source?.stop();
    this.source = this.ctx.createBufferSource();
    this.source.buffer = this.buffer;
    this.source.connect(this.gain);
    this.origin = this.ctx.currentTime - this.offset;
    this.source.start(0, this.offset);
  }
  sync(seconds) {
    this.offset = seconds;
    if (this.source && Math.abs(this.ctx.currentTime - this.origin - seconds) > .21) {
      this.playFromOffset();
    }
  }
  stop() {
    this.wanted = false;
    this.source?.stop();
    this.source = null;
  }
  setMuted(muted) {
    this.muted = muted;
    if (muted) this.stop();
  }
  duck(seconds) {
    if (!this.gain) return;
    const gain = this.gain.gain, t = this.ctx.currentTime;
    gain.setTargetAtTime(.32, t, .04);
    gain.setTargetAtTime(1, t + seconds, .19);
  }
}
