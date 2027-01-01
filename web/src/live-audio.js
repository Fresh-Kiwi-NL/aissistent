/** Runs on the audio thread. Everything outside the phone or computer is 16-bit sound at 24 kHz. */
const RATE = 24000;

/** Turns the microphone into small pieces for the server. Muted, it sends silence, so the service keeps its rhythm. */
class Microphone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / RATE;
    this.out = new Int16Array(960);
    this.filled = 0;
    this.sum = 0;
    this.count = 0;
    this.position = 0;
    this.muted = false;
    this.power = 0;
    this.port.onmessage = (e) => { this.muted = e.data.muted; };
  }
  put(value) {
    const x = this.muted ? 0 : Math.max(-1, Math.min(1, value));
    this.out[this.filled++] = x * 32767;
    this.power += x * x;
    if (this.filled < this.out.length) return;
    this.port.postMessage({ sound: this.out.slice().buffer, level: Math.sqrt(this.power / this.filled) });
    this.filled = 0;
    this.power = 0;
  }
  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    for (const x of samples) {
      // Averaging what falls in one step keeps high tones from turning into noise.
      this.sum += x;
      this.count++;
      this.position++;
      while (this.position >= this.step) {
        this.position -= this.step;
        if (this.count) this.last = this.sum / this.count;
        this.sum = 0;
        this.count = 0;
        this.put(this.last);
      }
    }
    return true;
  }
}

/** Plays what the server sends, and knows exactly how much of each answer was heard. */
class Speaker extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = RATE / sampleRate;
    this.queue = [];
    this.at = 0;
    this.wait = 0;
    this.id = undefined;
    this.playing = false;
    this.quiet = 0;
    this.heard = undefined;
    this.power = 0;
    this.frames = 0;
    this.port.onmessage = ({ data }) => {
      if (data.id !== undefined) this.id = data.id;
      else if (data.sound) {
        // A short wait at the start covers for pieces that arrive unevenly.
        if (!this.queue.length) this.wait = sampleRate * 0.08;
        this.queue.push({ id: this.id, samples: new Int16Array(data.sound) });
      } else if (data.clear) {
        const next = this.queue[0];
        if (next) this.port.postMessage({ cut: { id: next.id, ms: Math.floor((this.heard?.id === next.id ? this.heard.samples : 0) / RATE * 1000) } });
        this.queue = [];
        this.at = 0;
      }
    };
  }
  sample() {
    let first = this.queue[0];
    while (first && this.at >= first.samples.length) {
      this.at -= first.samples.length;
      this.queue.shift();
      first = this.queue[0];
    }
    if (!first) { this.at = 0; return 0; }
    const i = Math.floor(this.at);
    const a = first.samples[i];
    const b = i + 1 < first.samples.length ? first.samples[i + 1] : this.queue[1]?.samples[0] ?? a;
    if (!this.heard || this.heard.id !== first.id) this.heard = { id: first.id, samples: 0 };
    this.heard.samples += this.step;
    const x = (a + (b - a) * (this.at - i)) / 32768;
    this.at += this.step;
    return x;
  }
  process(_inputs, [output]) {
    const frames = output[0].length;
    for (let i = 0; i < frames; i++) {
      const x = this.wait > 0 ? (this.wait--, 0) : this.sample();
      this.power += x * x;
      for (const channel of output) channel[i] = x;
    }
    this.frames += frames;
    const over = !this.queue.length;
    if (this.frames >= sampleRate / 20 || (over && this.playing)) {
      const level = Math.sqrt(this.power / this.frames);
      this.quiet = level > 0.005 ? 0 : this.quiet + this.frames;
      // Some services send silence all the time. That is not talking, but a breath between two sentences still belongs to it.
      const playing = !over && this.quiet < sampleRate * (this.playing ? 0.7 : 0.05);
      if (playing || this.playing) this.port.postMessage({ playing, level });
      this.playing = playing;
      this.power = 0;
      this.frames = 0;
    }
    return true;
  }
}

registerProcessor('microphone', Microphone);
registerProcessor('speaker', Speaker);
