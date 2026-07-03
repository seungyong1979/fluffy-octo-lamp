/**
 * RNNoise AI 노이즈 제거 프로세서
 * jitsi/rnnoise-wasm 기반
 * RNNoise 프레임 크기 = 480 samples @ 48kHz
 */
'use strict';

const RNNOISE_FRAME = 480;   // 고정 프레임 크기
const RNNOISE_SR   = 48000;  // RNNoise 요구 샘플레이트

let _module = null;
let _moduleReady = false;

/** WASM 모듈 초기화 (최초 1회) */
async function initRNNoise() {
  if (_moduleReady) return _module;
  if (!window.createRNNWasmModule) throw new Error('rnnoise.js 로드되지 않음');

  _module = await createRNNWasmModule({
    locateFile: (path) => `js/wasm/${path}`
  });
  await _module.ready;
  _moduleReady = true;
  return _module;
}

/**
 * AudioBuffer에 RNNoise 적용 → 새 AudioBuffer 반환
 * @param {AudioBuffer} buffer  입력 버퍼 (임의 SR)
 * @param {number} strength     0.0~1.0  (1=최대 억제)
 * @param {Function} onProgress (pct:number)=>void
 * @returns {Promise<AudioBuffer>}
 */
async function applyRNNoise(buffer, strength = 1.0, onProgress = null) {
  const m = await initRNNoise();

  const nch = buffer.numberOfChannels;
  const srcSR = buffer.sampleRate;

  // ── 1. 리샘플 → 48kHz (OfflineAudioContext 활용) ──
  onProgress && onProgress(5);
  let buf48;
  if (srcSR !== RNNOISE_SR) {
    const dur = buffer.duration;
    const offline = new OfflineAudioContext(nch, Math.ceil(dur * RNNOISE_SR), RNNOISE_SR);
    const src = offline.createBufferSource();
    src.buffer = buffer;
    src.connect(offline.destination);
    src.start(0);
    buf48 = await offline.startRendering();
  } else {
    buf48 = buffer;
  }

  onProgress && onProgress(20);

  const len48  = buf48.length;
  const frames = Math.ceil(len48 / RNNOISE_FRAME);

  // ── 2. WASM 메모리 할당 ──
  const bytesPerFrame = RNNOISE_FRAME * 4; // float32
  const inPtr  = m._malloc(bytesPerFrame);
  const outPtr = m._malloc(bytesPerFrame);
  const statePtr = m._rnnoise_create(null);

  // ── 3. 채널별 처리 ──
  const outArrays = [];
  for (let ch = 0; ch < nch; ch++) {
    const inData  = buf48.getChannelData(ch);
    const outData = new Float32Array(len48);

    for (let f = 0; f < frames; f++) {
      const start = f * RNNOISE_FRAME;
      const end   = Math.min(start + RNNOISE_FRAME, len48);
      const count = end - start;

      // int16 스케일로 복사 (RNNoise는 [-32768,32767] float 사용)
      const frame = new Float32Array(RNNOISE_FRAME);
      for (let i = 0; i < count; i++) frame[i] = inData[start + i] * 32768;

      m.HEAPF32.set(frame, inPtr >> 2);
      m._rnnoise_process_frame(statePtr, outPtr, inPtr);

      // 결과를 float32 [-1,1] 로 되돌리고 strength 믹싱
      const result = new Float32Array(m.HEAPF32.buffer, outPtr, RNNOISE_FRAME);
      for (let i = 0; i < count; i++) {
        const cleaned = result[i] / 32768;
        // strength=1 → 100% 클린, strength=0 → 원본
        outData[start + i] = inData[start + i] * (1 - strength) + cleaned * strength;
      }

      // 진행률 (20~80%)
      if (onProgress && f % 50 === 0) {
        onProgress(20 + ((ch * frames + f) / (nch * frames)) * 60);
      }
    }
    outArrays.push(outData);
  }

  // ── 4. 메모리 해제 ──
  m._rnnoise_destroy(statePtr);
  m._free(inPtr);
  m._free(outPtr);

  onProgress && onProgress(85);

  // ── 5. 원본 SR로 리샘플링 복구 ──
  let outBuf48;
  const tmpCtx = new OfflineAudioContext(nch, len48, RNNOISE_SR);
  outBuf48 = tmpCtx.createBuffer(nch, len48, RNNOISE_SR);
  for (let ch = 0; ch < nch; ch++) outBuf48.copyToChannel(outArrays[ch], ch);

  let finalBuf;
  if (srcSR !== RNNOISE_SR) {
    const dur48 = len48 / RNNOISE_SR;
    const finalLen = Math.ceil(dur48 * srcSR);
    const resample = new OfflineAudioContext(nch, finalLen, srcSR);
    const src2 = resample.createBufferSource();
    src2.buffer = outBuf48;
    src2.connect(resample.destination);
    src2.start(0);
    finalBuf = await resample.startRendering();
  } else {
    finalBuf = outBuf48;
  }

  onProgress && onProgress(100);
  return finalBuf;
}

window.RNNoiseProcessor = { initRNNoise, applyRNNoise };
