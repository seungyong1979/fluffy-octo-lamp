/**
 * 실시간 스펙트럼 분석기
 * Web Audio AnalyserNode → Canvas 렌더링
 * 바 그래프(주파수) + 오실로스코프(파형) 모드 지원
 */
'use strict';

class SpectrumAnalyzer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {'bar'|'scope'|'combined'} mode
   */
  constructor(canvas, mode = 'combined') {
    this.canvas  = canvas;
    this.ctx2d   = canvas.getContext('2d');
    this.mode    = mode;
    this.rafId   = null;
    this.analyser = null;
    this.active  = false;
    this._peakDecay = [];   // 피크 홀드
    this._peakHold  = [];
  }

  /** AudioNode에 연결 */
  connect(audioCtx, sourceNode) {
    this.disconnect();
    this.analyser = audioCtx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.8;
    this.analyser.minDecibels = -100;
    this.analyser.maxDecibels = -10;
    sourceNode.connect(this.analyser);
    // 피크 배열 초기화
    const bins = this.analyser.frequencyBinCount;
    this._peakDecay = new Array(bins).fill(0);
    this._peakHold  = new Array(bins).fill(0);
    return this.analyser; // 체인 연결용
  }

  /** 분석기 출력 → 오디오 목적지에 연결 */
  connectToDestination(dest) {
    if (this.analyser) this.analyser.connect(dest);
  }

  /** 렌더링 시작 */
  start() {
    this.active = true;
    this._render();
  }

  /** 렌더링 정지 */
  stop() {
    this.active = false;
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    this._clearCanvas();
  }

  /** 연결 해제 */
  disconnect() {
    this.stop();
    if (this.analyser) {
      try { this.analyser.disconnect(); } catch(e) {}
      this.analyser = null;
    }
  }

  _clearCanvas() {
    const { canvas, ctx2d } = this;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth  || canvas.width  / dpr;
    const H = canvas.clientHeight || canvas.height / dpr;
    ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    // 빈 상태 메시지
    ctx2d.save();
    ctx2d.scale(dpr, dpr);
    ctx2d.fillStyle = 'rgba(100,116,139,0.35)';
    ctx2d.font = '13px Inter,sans-serif';
    ctx2d.textAlign = 'center';
    ctx2d.fillText('재생 시 스펙트럼이 표시됩니다', W / 2, H / 2 + 4);
    ctx2d.restore();
  }

  _render() {
    if (!this.active || !this.analyser) return;
    this.rafId = requestAnimationFrame(() => this._render());

    const { canvas, ctx2d, analyser, mode } = this;
    const dpr = window.devicePixelRatio || 1;
    // 캔버스 해상도 맞추기
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
      canvas.width  = W * dpr;
      canvas.height = H * dpr;
    }

    ctx2d.save();
    ctx2d.scale(dpr, dpr);

    if (mode === 'combined') {
      this._drawBars(ctx2d, W, H * 0.68, 0);
      this._drawScope(ctx2d, W, H * 0.32, H * 0.68);
    } else if (mode === 'bar') {
      this._drawBars(ctx2d, W, H, 0);
    } else {
      this._drawScope(ctx2d, W, H, 0);
    }

    ctx2d.restore();
  }

  _drawBars(ctx, W, H, offsetY) {
    const { analyser } = this;
    const bufLen = analyser.frequencyBinCount;
    const freqData = new Uint8Array(bufLen);
    analyser.getByteFrequencyData(freqData);

    // 배경
    ctx.fillStyle = '#0f1117';
    ctx.fillRect(0, offsetY, W, H);

    // 로그 스케일 주파수 매핑 (20Hz ~ 20kHz)
    const sampleRate = analyser.context.sampleRate;
    const nyquist    = sampleRate / 2;
    const BAR_COUNT  = Math.min(128, Math.floor(W / 3));
    const barW       = W / BAR_COUNT - 1;

    for (let i = 0; i < BAR_COUNT; i++) {
      // 로그 스케일 주파수 인덱스
      const freqLow  = 20 * Math.pow(nyquist / 20, i       / BAR_COUNT);
      const freqHigh = 20 * Math.pow(nyquist / 20, (i + 1) / BAR_COUNT);
      const idxLow   = Math.floor(freqLow  / nyquist * bufLen);
      const idxHigh  = Math.min(Math.ceil(freqHigh / nyquist * bufLen), bufLen - 1);

      // 구간 내 최대값
      let max = 0;
      for (let j = idxLow; j <= idxHigh; j++) if (freqData[j] > max) max = freqData[j];

      const barH = (max / 255) * H * 0.9;
      const x    = i * (barW + 1);

      // 피크 홀드
      if (barH > this._peakDecay[i]) {
        this._peakDecay[i] = barH;
        this._peakHold[i]  = 40; // 프레임 수
      } else {
        if (this._peakHold[i] > 0) this._peakHold[i]--;
        else this._peakDecay[i] = Math.max(0, this._peakDecay[i] - 1.5);
      }

      // 그라데이션 바
      const grad = ctx.createLinearGradient(0, offsetY + H - barH, 0, offsetY + H);
      const ratio = barH / H;
      grad.addColorStop(0,   ratio > 0.8 ? '#ef4444' : ratio > 0.5 ? '#f59e0b' : '#6c63ff');
      grad.addColorStop(0.5, ratio > 0.8 ? '#f87171' : ratio > 0.5 ? '#fbbf24' : '#06b6d4');
      grad.addColorStop(1,   '#06b6d4');
      ctx.fillStyle = grad;
      ctx.fillRect(x, offsetY + H - barH, barW, barH);

      // 피크 라인
      if (this._peakDecay[i] > 2) {
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.fillRect(x, offsetY + H - this._peakDecay[i], barW, 2);
      }
    }

    // 주파수 눈금 라벨
    const labels = [
      {freq: 100, label: '100'},
      {freq: 500, label: '500'},
      {freq: 1000, label: '1k'},
      {freq: 2000, label: '2k'},
      {freq: 5000, label: '5k'},
      {freq: 10000, label: '10k'},
      {freq: 20000, label: '20k'},
    ];
    ctx.fillStyle = 'rgba(100,116,139,0.6)';
    ctx.font = '9px Inter,sans-serif';
    ctx.textAlign = 'center';
    for (const {freq, label} of labels) {
      if (freq > nyquist) continue;
      const pos = Math.log(freq / 20) / Math.log(nyquist / 20);
      const x = pos * W;
      ctx.fillRect(x, offsetY + H - 4, 1, 4);
      ctx.fillText(label, x, offsetY + H + 10);
    }
  }

  _drawScope(ctx, W, H, offsetY) {
    const { analyser } = this;
    const bufLen = analyser.fftSize;
    const timeData = new Uint8Array(bufLen);
    analyser.getByteTimeDomainData(timeData);

    ctx.fillStyle = '#0f1117';
    ctx.fillRect(0, offsetY, W, H);

    // 중앙선
    ctx.strokeStyle = 'rgba(45,50,84,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, offsetY + H / 2);
    ctx.lineTo(W, offsetY + H / 2);
    ctx.stroke();

    // 파형 라인
    const grad = ctx.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0,   '#6c63ff');
    grad.addColorStop(0.5, '#06b6d4');
    grad.addColorStop(1,   '#6c63ff');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const sliceW = W / bufLen;
    for (let i = 0; i < bufLen; i++) {
      const v = timeData[i] / 128 - 1;
      const x = i * sliceW;
      const y = offsetY + (v * H * 0.45) + H / 2;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

window.SpectrumAnalyzer = SpectrumAnalyzer;
