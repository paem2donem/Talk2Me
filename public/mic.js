// Mikrofon sesini 16 kHz, tek kanal, 16 bit parçalara çevirir (40 ms). Durdurulunca kalanı, sonra null gönderir.
const RATE = 16000, SIZE = 640;
registerProcessor('mic', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.out = new Int16Array(SIZE);
    this.n = this.sum = this.filled = 0;
    this.on = true;
    this.port.onmessage = () => { this.send(); this.port.postMessage(null); this.on = false; };
  }
  send() {
    if (this.n) this.port.postMessage(this.out.slice(0, this.n));
    this.n = 0;
  }
  // Her çıkış örneği, kapladığı süredeki girişlerin süreyle ağırlıklı ortalamasıdır; 44,1 kHz gibi tam bölünmeyen hızlarda da kaymaz.
  process([input]) {
    for (const v of input[0] ?? []) {
      for (let left = RATE; left > 0;) {
        const part = Math.min(left, sampleRate - this.filled);
        this.sum += v * part; this.filled += part; left -= part;
        if (this.filled < sampleRate) break;
        this.out[this.n++] = Math.max(-1, Math.min(1, this.sum / sampleRate)) * 32767;
        this.sum = this.filled = 0;
        if (this.n === SIZE) this.send();
      }
    }
    return this.on;
  }
});
