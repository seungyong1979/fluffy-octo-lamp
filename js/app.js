/**
 * WAV → MP3 변환기 v4
 * - MP3 인코더: lamejs (순수 JS)
 * - 파형 구간 드래그 선택
 * - 실시간 미리듣기 (슬라이더 → 즉시 소리 반영)
 * - 자동 최적화 (오디오 분석)
 * - ★ 페이드 인/아웃 (곡선 선택 + 미리듣기 + 시각화)
 * - 파일 변경 시 슬라이더 초기값 리셋
 */
'use strict';

/* ══════════════════════════════════════════════
   기본값
══════════════════════════════════════════════ */
const DEFAULTS = {
  noiseThreshold:-45, highpassFreq:80, lowpassFreq:16000,
  compThreshold:-24,  compRatio:4,     compKnee:10,
  eqLow:2,            eqMid:0,         eqHigh:3,
  enableNoiseGate:true, enableHighpass:true, enableLowpass:true,
  enableCompressor:true, enableEQ:true,
  enableFadeIn:false,  fadeInDur:1.0,  fadeInCurve:'logarithmic',
  enableFadeOut:false, fadeOutDur:2.0, fadeOutCurve:'exponential',
};

/* ══════════════════════════════════════════════
   전역 상태
══════════════════════════════════════════════ */
let lameLoaded    = false;
let currentFile   = null;
let decodedBuffer = null;
let totalDuration = 0;
let selStart=0, selEnd=0;

// 실시간 재생
let rtAudioCtx=null, rtSource=null, rtNodes={}, rtPlaying=false;
let rtStartTime=0,   rtOffsetTime=0,  rtRafId=null;

// 구간 미리듣기
let prevSource=null, prevPlaying=false, prevRafId=null;

// 페이드 미리듣기
let fadeSource=null, fadeCtx=null, fadePlaying=false, fadeRafId=null;

// 드래그
let dragMode=null, dragStartX=0;

/* ══════════════════════════════════════════════
   DOM
══════════════════════════════════════════════ */
const $=id=>document.getElementById(id);

const fileInput=$('fileInput'), dropZone=$('dropZone'), btnSelectFile=$('btnSelectFile');
const fileInfoEl=$('fileInfo'), fileNameEl=$('fileName'), fileMetaEl=$('fileMeta');
const btnRemoveFile=$('btnRemoveFile');

const waveformWrap=$('waveformWrap'), waveformCanvas=$('waveformCanvas');
const selectionOverlay=$('selectionOverlay'), selHandleL=$('selHandleL'), selHandleR=$('selHandleR');
const playhead=$('playhead'), timelineRuler=$('timelineRuler');
const fadeCanvas=$('fadeCanvas');

const rangeStartEl=$('rangeStart'), rangeEndEl=$('rangeEnd'), rangeDurationEl=$('rangeDuration');
const btnPreviewSel=$('btnPreviewSel'), btnStopPreview=$('btnStopPreview'), previewTimeEl=$('previewTime');
const btnSelectAll=$('btnSelectAll');

const btnRtPlay=$('btnRtPlay'), btnRtStop=$('btnRtStop'), rpStatus=$('rpStatus');
const btnAutoOpt=$('btnAutoOpt'), autoOptStatus=$('autoOptStatus');

// 페이드
const enableFadeIn=$('enableFadeIn'),   enableFadeOut=$('enableFadeOut');
const fadeInOptions=$('fadeInOptions'), fadeOutOptions=$('fadeOutOptions');
const fadeInDurEl=$('fadeInDur'),       fadeOutDurEl=$('fadeOutDur');
const fadeInCurveEl=$('fadeInCurve'),   fadeOutCurveEl=$('fadeOutCurve');
const fadeInDurValEl=$('fadeInDurVal'), fadeOutDurValEl=$('fadeOutDurVal');
const fadeInCurveValEl=$('fadeInCurveVal'), fadeOutCurveValEl=$('fadeOutCurveVal');
const btnFadePreview=$('btnFadePreview'), btnFadeStop=$('btnFadeStop');
const fadePreviewCanvas=$('fadePreviewCanvas');

const engineStatusIcon=$('engineStatusIcon'), engineStatusText=$('engineStatusText');
const engineProgressBar=$('engineProgressBar');
const btnConvert=$('btnConvert'), btnConvertText=$('btnConvertText');
const convertRangeInfo=$('convertRangeInfo'), convertRangeText=$('convertRangeText');
const processStatus=$('processStatus');
const convertProgressBar=$('convertProgressBar'), convertProgressText=$('convertProgressText');

const stepResult=$('step-result');
const origSizeEl=$('origSize'), convSizeEl=$('convSize');
const convDurationEl=$('convDuration'), compRatioResultEl=$('compRatioResult');
const resultAudio=$('resultAudio'), btnDownload=$('btnDownload'), btnReset=$('btnReset');
const toast=$('toast'), toastMsg=$('toastMsg');

/* ══════════════════════════════════════════════
   슬라이더 바인딩
══════════════════════════════════════════════ */
function bindSlider(id, valId, fmt, rtCb) {
  const s=$(id), v=$(valId);
  s.addEventListener('input', ()=>{
    v.textContent = fmt(parseFloat(s.value));
    if (rtCb) rtCb(parseFloat(s.value));
  });
}
bindSlider('noiseThreshold','noiseThresholdVal',v=>`${v} dB`,      v=>updateRtNode('gate','threshold',v));
bindSlider('highpassFreq',  'highpassFreqVal',  v=>`${v} Hz`,      v=>updateRtNode('hp','frequency',v));
bindSlider('lowpassFreq',   'lowpassFreqVal',   v=>`${Number(v).toLocaleString()} Hz`, v=>updateRtNode('lp','frequency',v));
bindSlider('compThreshold', 'compThresholdVal', v=>`${v} dB`,      v=>updateRtNode('comp','threshold',v));
bindSlider('compRatio',     'compRatioVal',     v=>`${v} : 1`,     v=>updateRtNode('comp','ratio',v));
bindSlider('compKnee',      'compKneeVal',      v=>`${v} dB`,      v=>updateRtNode('comp','knee',v));
bindSlider('eqLow',         'eqLowVal',         v=>`${v>=0?'+':''}${v} dB`, v=>updateRtNode('eqLow','gain',v));
bindSlider('eqMid',         'eqMidVal',         v=>`${v>=0?'+':''}${v} dB`, v=>updateRtNode('eqMid','gain',v));
bindSlider('eqHigh',        'eqHighVal',        v=>`${v>=0?'+':''}${v} dB`, v=>updateRtNode('eqHigh','gain',v));

// 페이드 슬라이더
fadeInDurEl.addEventListener('input',  ()=>{ fadeInDurValEl.textContent  = `${parseFloat(fadeInDurEl.value).toFixed(1)} 초`; drawFadePreview(); });
fadeOutDurEl.addEventListener('input', ()=>{ fadeOutDurValEl.textContent = `${parseFloat(fadeOutDurEl.value).toFixed(1)} 초`; drawFadePreview(); });

const CURVE_NAMES = { linear:'선형 (Linear)', exponential:'지수 (Exponential)', logarithmic:'로그 (Logarithmic)' };
fadeInCurveEl.addEventListener('change',  ()=>{ fadeInCurveValEl.textContent  = CURVE_NAMES[fadeInCurveEl.value];  drawFadePreview(); });
fadeOutCurveEl.addEventListener('change', ()=>{ fadeOutCurveValEl.textContent = CURVE_NAMES[fadeOutCurveEl.value]; drawFadePreview(); });

// 토글
function bindToggle(checkId, optionId, rtRestart) {
  const chk=$(checkId), opt=$(optionId);
  const update=()=>{
    if(opt){ opt.style.opacity=chk.checked?'1':'0.35'; opt.style.pointerEvents=chk.checked?'':'none'; }
    if(rtRestart && rtPlaying) restartRtPlayback();
  };
  chk.addEventListener('change', update); update();
}
bindToggle('enableNoiseGate',  'noiseGateOptions',  true);
bindToggle('enableHighpass',   'highpassOptions',   true);
bindToggle('enableLowpass',    'lowpassOptions',    true);
bindToggle('enableCompressor', 'compressorOptions', true);
bindToggle('enableEQ',         'eqOptions',         true);

// 페이드 토글
enableFadeIn.addEventListener('change', ()=>{
  fadeInOptions.style.opacity      = enableFadeIn.checked?'1':'0.35';
  fadeInOptions.style.pointerEvents= enableFadeIn.checked?'':'none';
  btnFadePreview.disabled = !decodedBuffer;
  drawFadePreview();
});
enableFadeOut.addEventListener('change', ()=>{
  fadeOutOptions.style.opacity      = enableFadeOut.checked?'1':'0.35';
  fadeOutOptions.style.pointerEvents= enableFadeOut.checked?'':'none';
  btnFadePreview.disabled = !decodedBuffer;
  drawFadePreview();
});

/* ══════════════════════════════════════════════
   슬라이더 값 강제 세팅
══════════════════════════════════════════════ */
function setSlider(id, valId, value, fmt) {
  $(id).value = value;
  $(valId).textContent = fmt(value);
}
function resetSliders() {
  setSlider('noiseThreshold','noiseThresholdVal', DEFAULTS.noiseThreshold, v=>`${v} dB`);
  setSlider('highpassFreq',  'highpassFreqVal',   DEFAULTS.highpassFreq,   v=>`${v} Hz`);
  setSlider('lowpassFreq',   'lowpassFreqVal',    DEFAULTS.lowpassFreq,    v=>`${Number(v).toLocaleString()} Hz`);
  setSlider('compThreshold', 'compThresholdVal',  DEFAULTS.compThreshold,  v=>`${v} dB`);
  setSlider('compRatio',     'compRatioVal',      DEFAULTS.compRatio,      v=>`${v} : 1`);
  setSlider('compKnee',      'compKneeVal',       DEFAULTS.compKnee,       v=>`${v} dB`);
  setSlider('eqLow',         'eqLowVal',          DEFAULTS.eqLow,          v=>`${v>=0?'+':''}${v} dB`);
  setSlider('eqMid',         'eqMidVal',          DEFAULTS.eqMid,          v=>`${v>=0?'+':''}${v} dB`);
  setSlider('eqHigh',        'eqHighVal',         DEFAULTS.eqHigh,         v=>`${v>=0?'+':''}${v} dB`);
  // 페이드
  fadeInDurEl.value    = DEFAULTS.fadeInDur;
  fadeInDurValEl.textContent = `${DEFAULTS.fadeInDur.toFixed(1)} 초`;
  fadeOutDurEl.value   = DEFAULTS.fadeOutDur;
  fadeOutDurValEl.textContent = `${DEFAULTS.fadeOutDur.toFixed(1)} 초`;
  fadeInCurveEl.value  = DEFAULTS.fadeInCurve;
  fadeInCurveValEl.textContent = CURVE_NAMES[DEFAULTS.fadeInCurve];
  fadeOutCurveEl.value = DEFAULTS.fadeOutCurve;
  fadeOutCurveValEl.textContent = CURVE_NAMES[DEFAULTS.fadeOutCurve];
  enableFadeIn.checked  = DEFAULTS.enableFadeIn;
  enableFadeOut.checked = DEFAULTS.enableFadeOut;
  // 토글 UI 동기화
  ['enableNoiseGate','enableHighpass','enableLowpass','enableCompressor','enableEQ'].forEach(id=>{
    $(id).checked = DEFAULTS[id]; $(id).dispatchEvent(new Event('change'));
  });
  enableFadeIn.dispatchEvent(new Event('change'));
  enableFadeOut.dispatchEvent(new Event('change'));
}

/* ══════════════════════════════════════════════
   실시간 노드 업데이트
══════════════════════════════════════════════ */
function updateRtNode(key,param,value){
  if(!rtPlaying||!rtNodes[key]) return;
  const ap=rtNodes[key][param];
  if(ap&&ap.setTargetAtTime) ap.setTargetAtTime(value, rtAudioCtx.currentTime, 0.015);
}

/* ══════════════════════════════════════════════
   파일 선택
══════════════════════════════════════════════ */
btnSelectFile.addEventListener('click', ()=>fileInput.click());
dropZone.addEventListener('click', e=>{ if(!e.target.closest('button')) fileInput.click(); });
fileInput.addEventListener('change', ()=>{ if(fileInput.files[0]) handleFile(fileInput.files[0]); });
dropZone.addEventListener('dragover',  e=>{ e.preventDefault(); dropZone.classList.add('dragover'); });
dropZone.addEventListener('dragleave', ()=>dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', e=>{
  e.preventDefault(); dropZone.classList.remove('dragover');
  const f=e.dataTransfer.files[0];
  if(f&&(f.name.toLowerCase().endsWith('.wav')||f.type.includes('wav'))) handleFile(f);
  else showToast('WAV 파일만 지원합니다.');
});

async function handleFile(file){
  stopRtPlayback(); stopPreview(); stopFadePreview();
  currentFile=file; decodedBuffer=null;
  resetSliders();
  fileNameEl.textContent=file.name;
  fileMetaEl.textContent=`크기: ${formatSize(file.size)} — 분석 중...`;
  fileInfoEl.classList.remove('hidden');
  stepResult.classList.add('hidden');
  updateConvertBtn();

  // 대용량 파일 경고 (웹 환경에서 메모리 제한 안내)
  const MB = file.size / 1048576;
  if(MB > 200) {
    showToast(`파일 크기가 ${MB.toFixed(0)}MB입니다. 처리에 시간이 걸릴 수 있습니다.`, 'info', 5000);
  }

  try {
    fileMetaEl.textContent=`크기: ${formatSize(file.size)} — 디코딩 중...`;
    const ab=await file.arrayBuffer();
    // iOS Safari 등 모바일 브라우저 호환: AudioContext 생성 전 사용자 제스처 불필요 구간에서 처리
    const ac=new (window.AudioContext||window.webkitAudioContext)();
    decodedBuffer=await ac.decodeAudioData(ab); totalDuration=decodedBuffer.duration; ac.close();
    fileMetaEl.textContent=`크기: ${formatSize(file.size)} | 길이: ${fmtSec(totalDuration)} | ${decodedBuffer.numberOfChannels}채널 | ${decodedBuffer.sampleRate.toLocaleString()} Hz`;
    selStart=0; selEnd=totalDuration;
    // 파형 그리기는 레이아웃 완료 후 실행 (모바일 레이아웃 안정화)
    requestAnimationFrame(()=>{
      drawWaveform(); drawTimeline(); updateSelectionUI(); drawFadePreview();
    });
    updateConvertBtn();
    btnPreviewSel.disabled=false; btnRtPlay.disabled=false; btnAutoOpt.disabled=false;
    btnFadePreview.disabled=false;
    rpStatus.textContent='슬라이더를 조정하면 실시간으로 소리가 바뀝니다';
    autoOptStatus.textContent='';
  } catch(e){
    let msg = 'WAV 파일 읽기 오류: '+e.message;
    if(e.name==='EncodingError'||e.message.includes('decode')){
      msg = '지원하지 않는 WAV 형식입니다. 표준 PCM WAV 파일을 사용해주세요.';
    } else if(e.message.includes('memory')||e.message.includes('ArrayBuffer')){
      msg = '파일이 너무 커서 메모리가 부족합니다. 더 작은 파일을 사용해주세요.';
    }
    fileMetaEl.textContent='파일 읽기 실패';
    showToast(msg);
  }
}

btnRemoveFile.addEventListener('click', ()=>{
  stopRtPlayback(); stopPreview(); stopFadePreview();
  currentFile=null; decodedBuffer=null;
  fileInfoEl.classList.add('hidden'); fileInput.value='';
  stepResult.classList.add('hidden'); processStatus.classList.add('hidden');
  btnPreviewSel.disabled=true; btnRtPlay.disabled=true;
  btnAutoOpt.disabled=true; btnFadePreview.disabled=true;
  rpStatus.textContent='파일을 선택하면 활성화됩니다'; autoOptStatus.textContent='';
  updateConvertBtn();
});

/* ══════════════════════════════════════════════
   파형 그리기
══════════════════════════════════════════════ */
function drawWaveform(){
  if(!decodedBuffer) return;
  const dpr=window.devicePixelRatio||1, rect=waveformWrap.getBoundingClientRect();
  waveformCanvas.width=rect.width*dpr; waveformCanvas.height=rect.height*dpr;
  const ctx=waveformCanvas.getContext('2d'); ctx.scale(dpr,dpr);
  const W=rect.width, H=rect.height, data=decodedBuffer.getChannelData(0);
  const step=Math.ceil(data.length/W), amp=H/2;
  ctx.clearRect(0,0,W,H);
  const grad=ctx.createLinearGradient(0,0,W,0);
  grad.addColorStop(0,'#6c63ff'); grad.addColorStop(0.5,'#06b6d4'); grad.addColorStop(1,'#6c63ff');
  ctx.strokeStyle=grad; ctx.lineWidth=1.5; ctx.beginPath();
  for(let i=0;i<W;i++){
    let mn=1,mx=-1;
    for(let j=0;j<step;j++){const d=data[i*step+j]||0;if(d<mn)mn=d;if(d>mx)mx=d;}
    ctx.moveTo(i,(1+mn)*amp); ctx.lineTo(i,(1+mx)*amp);
  }
  ctx.stroke();
}

function drawTimeline(){
  if(!decodedBuffer) return;
  const W=waveformWrap.getBoundingClientRect().width;
  timelineRuler.innerHTML='';
  const steps=[0.5,1,2,5,10,15,20,30,60];
  let interval=steps.find(s=>W/(totalDuration/s)>=50)||60;
  for(let t=0;t<=totalDuration+0.001;t+=interval){
    const pct=(Math.min(t,totalDuration)/totalDuration)*100;
    const tick=document.createElement('div'); tick.className='ruler-tick'; tick.style.left=`${pct}%`;
    tick.innerHTML=`<div class="ruler-tick-line"></div><div class="ruler-tick-label">${fmtSec(Math.min(t,totalDuration))}</div>`;
    timelineRuler.appendChild(tick);
  }
}

/* ══════════════════════════════════════════════
   선택 오버레이
══════════════════════════════════════════════ */
function updateSelectionUI(){
  if(!decodedBuffer) return;
  const W=waveformWrap.getBoundingClientRect().width;
  const pS=(selStart/totalDuration)*W, pE=(selEnd/totalDuration)*W;
  selectionOverlay.style.cssText=`display:block;left:${pS}px;width:${pE-pS}px;`;
  selHandleL.style.cssText=`display:block;left:${pS}px;`;
  selHandleR.style.cssText=`display:block;left:${pE}px;`;
  rangeStartEl.value=selStart.toFixed(2); rangeEndEl.value=selEnd.toFixed(2);
  rangeDurationEl.textContent=`${fmtSec(selEnd-selStart)} 선택됨`;
  updateConvertRangeInfo();
  drawFadePreview();
}

function updateConvertRangeInfo(){
  if(!decodedBuffer) return;
  const isAll=selStart<=0.01&&Math.abs(selEnd-totalDuration)<0.01;
  convertRangeInfo.classList.toggle('hidden',isAll);
  if(!isAll){ convertRangeText.textContent=`선택 구간: ${fmtSec(selStart)} ~ ${fmtSec(selEnd)}  (${fmtSec(selEnd-selStart)})`; btnConvertText.textContent='선택 구간만 MP3 변환'; }
  else btnConvertText.textContent='노이즈 제거 & MP3 변환 시작';
}

/* ══════════════════════════════════════════════
   파형 드래그
══════════════════════════════════════════════ */
/* ── 마우스 드래그 ── */
waveformWrap.addEventListener('mousedown', e=>{
  if(!decodedBuffer) return; e.preventDefault();
  const rect=waveformWrap.getBoundingClientRect(), x=e.clientX-rect.left, W=rect.width;
  const pS=(selStart/totalDuration)*W, pE=(selEnd/totalDuration)*W, HZ=16;
  if(Math.abs(x-pS)<HZ) dragMode='left';
  else if(Math.abs(x-pE)<HZ) dragMode='right';
  else{ dragMode='new'; dragStartX=x; selStart=selEnd=clamp((x/W)*totalDuration,0,totalDuration); }
  updateSelectionUI();
});
document.addEventListener('mousemove', e=>{
  if(!dragMode||!decodedBuffer) return;
  const rect=waveformWrap.getBoundingClientRect(), x=clamp(e.clientX-rect.left,0,rect.width), W=rect.width;
  const t=clamp((x/W)*totalDuration,0,totalDuration);
  if(dragMode==='new'){ const a=clamp((dragStartX/W)*totalDuration,0,totalDuration); selStart=Math.min(a,t); selEnd=Math.max(a,t); }
  else if(dragMode==='left')  selStart=clamp(t,0,selEnd-0.05);
  else if(dragMode==='right') selEnd  =clamp(t,selStart+0.05,totalDuration);
  updateSelectionUI();
});
document.addEventListener('mouseup', ()=>{ dragMode=null; });

/* ── 터치 드래그 (모바일 최적화) ── */
// 터치 핸들 영역을 더 넓게 (모바일 손가락 고려)
const TOUCH_HZ = 28; // 터치 허용 오차 픽셀

waveformWrap.addEventListener('touchstart', e=>{
  if(!decodedBuffer) return;
  // 멀티터치 무시 (구간 선택은 단일 터치)
  if(e.touches.length > 1) return;
  const touch=e.touches[0], rect=waveformWrap.getBoundingClientRect();
  const x=touch.clientX-rect.left, W=rect.width;
  const pS=(selStart/totalDuration)*W, pE=(selEnd/totalDuration)*W;
  if(Math.abs(x-pS)<TOUCH_HZ)      { dragMode='left';  e.preventDefault(); }
  else if(Math.abs(x-pE)<TOUCH_HZ) { dragMode='right'; e.preventDefault(); }
  else {
    dragMode='new'; dragStartX=x;
    selStart=selEnd=clamp((x/W)*totalDuration,0,totalDuration);
  }
  updateSelectionUI();
},{ passive: false });

waveformWrap.addEventListener('touchmove', e=>{
  if(!dragMode||!decodedBuffer) return;
  if(e.touches.length > 1) return;
  e.preventDefault(); // 스크롤 방지 (드래그 중)
  const touch=e.touches[0], rect=waveformWrap.getBoundingClientRect();
  const x=clamp(touch.clientX-rect.left,0,rect.width), W=rect.width;
  const t=clamp((x/W)*totalDuration,0,totalDuration);
  if(dragMode==='new'){
    const a=clamp((dragStartX/W)*totalDuration,0,totalDuration);
    selStart=Math.min(a,t); selEnd=Math.max(a,t);
  } else if(dragMode==='left')  selStart=clamp(t,0,selEnd-0.05);
    else if(dragMode==='right') selEnd  =clamp(t,selStart+0.05,totalDuration);
  updateSelectionUI();
},{ passive: false });

waveformWrap.addEventListener('touchend', e=>{ dragMode=null; });
waveformWrap.addEventListener('touchcancel', e=>{ dragMode=null; });

btnSelectAll.addEventListener('click', ()=>{ if(!decodedBuffer) return; selStart=0; selEnd=totalDuration; updateSelectionUI(); });
rangeStartEl.addEventListener('change', ()=>{ if(!decodedBuffer) return; selStart=clamp(parseFloat(rangeStartEl.value)||0,0,selEnd-0.05); updateSelectionUI(); });
rangeEndEl.addEventListener('change',   ()=>{ if(!decodedBuffer) return; selEnd  =clamp(parseFloat(rangeEndEl.value)  ||0,selStart+0.05,totalDuration); updateSelectionUI(); });

/* ══════════════════════════════════════════════
   ★ 페이드 시각화 (선택 구간 기준)
══════════════════════════════════════════════ */
function drawFadePreview(){
  const canvas=fadePreviewCanvas;
  const W=canvas.parentElement.offsetWidth||600, H=70;
  const dpr=window.devicePixelRatio||1;
  canvas.width=W*dpr; canvas.height=H*dpr;
  const ctx=canvas.getContext('2d'); ctx.scale(dpr,dpr);
  ctx.clearRect(0,0,W,H);

  const dur=decodedBuffer ? selEnd-selStart : 10;
  const fiOn=enableFadeIn.checked,  fiDur=Math.min(parseFloat(fadeInDurEl.value),dur*0.9);
  const foOn=enableFadeOut.checked, foDur=Math.min(parseFloat(fadeOutDurEl.value),dur*0.9);
  const fiCurve=fadeInCurveEl.value, foCurve=fadeOutCurveEl.value;

  // 볼륨 곡선 계산
  const pts=[];
  for(let i=0;i<=W;i++){
    const t=(i/W)*dur;
    let v=1;
    if(fiOn && t<fiDur)      v=Math.min(v, fadeCurveVal(t/fiDur, fiCurve));
    if(foOn && t>dur-foDur)  v=Math.min(v, fadeCurveVal((dur-t)/foDur, foCurve));
    pts.push(v);
  }

  // 배경 영역
  ctx.fillStyle='rgba(108,99,255,0.06)'; ctx.fillRect(0,0,W,H);

  // 페이드 인 영역
  if(fiOn){
    const fiW=(fiDur/dur)*W;
    const g=ctx.createLinearGradient(0,0,fiW,0);
    g.addColorStop(0,'rgba(34,197,94,0.15)'); g.addColorStop(1,'rgba(34,197,94,0.0)');
    ctx.fillStyle=g; ctx.fillRect(0,0,fiW,H);
    ctx.strokeStyle='rgba(34,197,94,0.5)'; ctx.lineWidth=1; ctx.setLineDash([4,3]);
    ctx.beginPath(); ctx.moveTo(fiW,0); ctx.lineTo(fiW,H); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle='rgba(34,197,94,0.7)'; ctx.font=`bold ${11*dpr/dpr}px Inter,sans-serif`;
    ctx.fillText(`↑ 페이드 인 ${fiDur.toFixed(1)}s`, 6, 14);
  }
  // 페이드 아웃 영역
  if(foOn){
    const foX=W-(foDur/dur)*W;
    const g=ctx.createLinearGradient(foX,0,W,0);
    g.addColorStop(0,'rgba(108,99,255,0.0)'); g.addColorStop(1,'rgba(108,99,255,0.2)');
    ctx.fillStyle=g; ctx.fillRect(foX,0,W-foX,H);
    ctx.strokeStyle='rgba(108,99,255,0.5)'; ctx.lineWidth=1; ctx.setLineDash([4,3]);
    ctx.beginPath(); ctx.moveTo(foX,0); ctx.lineTo(foX,H); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle='rgba(108,99,255,0.8)'; ctx.font=`bold ${11*dpr/dpr}px Inter,sans-serif`;
    const label=`페이드 아웃 ${foDur.toFixed(1)}s ↓`;
    ctx.fillText(label, W - ctx.measureText(label).width - 6, 14);
  }

  // 볼륨 곡선 라인
  const grad=ctx.createLinearGradient(0,0,W,0);
  grad.addColorStop(0,'#22c55e'); grad.addColorStop(0.5,'#06b6d4'); grad.addColorStop(1,'#6c63ff');
  ctx.strokeStyle=grad; ctx.lineWidth=2.5; ctx.setLineDash([]);
  ctx.beginPath();
  for(let i=0;i<=W;i++){
    const y=H-(pts[i]*(H-10))-4;
    i===0 ? ctx.moveTo(i,y) : ctx.lineTo(i,y);
  }
  ctx.stroke();

  // 채우기
  ctx.beginPath();
  for(let i=0;i<=W;i++){ const y=H-(pts[i]*(H-10))-4; i===0?ctx.moveTo(i,y):ctx.lineTo(i,y); }
  ctx.lineTo(W,H); ctx.lineTo(0,H); ctx.closePath();
  ctx.fillStyle='rgba(6,182,212,0.1)'; ctx.fill();

  // 가이드 텍스트
  if(!fiOn&&!foOn){
    ctx.fillStyle='rgba(100,116,139,0.6)'; ctx.font=`13px Inter,sans-serif`; ctx.textAlign='center';
    ctx.fillText('페이드 인 또는 페이드 아웃을 켜면 여기에 곡선이 표시됩니다',W/2,H/2+4);
    ctx.textAlign='left';
  }
}

function fadeCurveVal(t, curve){
  // t: 0~1 (0=시작, 1=끝)
  t=clamp(t,0,1);
  if(curve==='linear')      return t;
  if(curve==='exponential') return t*t;
  if(curve==='logarithmic') return Math.sqrt(t);
  return t;
}

/* ══════════════════════════════════════════════
   ★ 페이드 미리듣기
══════════════════════════════════════════════ */
btnFadePreview.addEventListener('click', ()=>{
  if(!decodedBuffer) return;
  if(fadePlaying){ stopFadePreview(); return; }
  stopPreview(); stopRtPlayback();

  const fiOn=enableFadeIn.checked,   fiDur=parseFloat(fadeInDurEl.value),   fiCurve=fadeInCurveEl.value;
  const foOn=enableFadeOut.checked,  foDur=parseFloat(fadeOutDurEl.value),  foCurve=fadeOutCurveEl.value;
  if(!fiOn&&!foOn){ showToast('페이드 인 또는 페이드 아웃을 먼저 켜주세요.','info'); return; }

  fadeCtx=new AudioContext();
  const dur=selEnd-selStart;
  const src=fadeCtx.createBufferSource();
  src.buffer=decodedBuffer;

  // GainNode로 페이드 적용
  const gain=fadeCtx.createGain();
  gain.gain.setValueAtTime(fiOn?0:1, fadeCtx.currentTime);

  const now=fadeCtx.currentTime;
  if(fiOn){
    const fd=Math.min(fiDur,dur*0.9);
    applyFadeCurveToGain(gain.gain, now, now+fd, fiCurve, 0, 1, fadeCtx);
  }
  if(foOn){
    const fd=Math.min(foDur,dur*0.9);
    const foStart=now+dur-fd;
    applyFadeCurveToGain(gain.gain, foStart, now+dur, foCurve, 1, 0, fadeCtx);
  }

  src.connect(gain); gain.connect(fadeCtx.destination);
  src.start(0, selStart, dur);
  fadeSource=src; fadePlaying=true;

  btnFadePreview.classList.add('hidden'); btnFadeStop.classList.remove('hidden');
  const startAt=fadeCtx.currentTime;

  const tick=()=>{
    if(!fadePlaying) return;
    const el=fadeCtx.currentTime-startAt;
    playhead.style.left=`${((selStart+el)/totalDuration)*100}%`;
    playhead.classList.add('visible');
    if(el<dur) fadeRafId=requestAnimationFrame(tick);
    else stopFadePreview();
  };
  fadeRafId=requestAnimationFrame(tick);
  src.onended=()=>{ if(fadePlaying) stopFadePreview(); };
});

btnFadeStop.addEventListener('click', stopFadePreview);

function stopFadePreview(){
  fadePlaying=false;
  if(fadeSource){ try{ fadeSource.stop(); }catch(e){} fadeSource=null; }
  if(fadeCtx)   { fadeCtx.close(); fadeCtx=null; }
  if(fadeRafId) { cancelAnimationFrame(fadeRafId); fadeRafId=null; }
  playhead.classList.remove('visible');
  btnFadePreview.classList.remove('hidden'); btnFadeStop.classList.add('hidden');
}

/**
 * Web Audio API GainNode에 페이드 곡선 적용
 */
function applyFadeCurveToGain(gainParam, startTime, endTime, curve, fromVal, toVal, ctx){
  const dur=endTime-startTime;
  const STEPS=100;
  const times=[], values=[];
  for(let i=0;i<=STEPS;i++){
    const t=i/STEPS;
    const cv=fadeCurveVal(t, curve);
    times.push(startTime + t*dur);
    values.push(fromVal + (toVal-fromVal)*cv);
  }
  gainParam.setValueAtTime(fromVal, startTime);
  gainParam.setValueCurveAtTime(new Float32Array(values), startTime, dur);
}

/* ══════════════════════════════════════════════
   구간 미리듣기
══════════════════════════════════════════════ */
btnPreviewSel.addEventListener('click', async ()=>{
  if(!decodedBuffer) return;
  if(prevPlaying){ stopPreview(); return; }
  stopRtPlayback(); stopFadePreview();
  const ac=new AudioContext(), src=ac.createBufferSource();
  src.buffer=decodedBuffer; src.connect(ac.destination);
  const dur=selEnd-selStart;
  prevSource=src; prevPlaying=true;
  btnPreviewSel.classList.add('hidden'); btnStopPreview.classList.remove('hidden');
  previewTimeEl.textContent=`0.0s / ${fmtSec(dur)}`;
  const startAt=ac.currentTime;
  src.start(0, selStart, dur);
  const tick=()=>{
    if(!prevPlaying) return;
    const el=ac.currentTime-startAt;
    playhead.style.left=`${((selStart+el)/totalDuration)*100}%`;
    playhead.classList.add('visible');
    previewTimeEl.textContent=`${fmtSec(Math.min(el,dur))} / ${fmtSec(dur)}`;
    if(el<dur) prevRafId=requestAnimationFrame(tick); else{ stopPreview(); ac.close(); }
  };
  prevRafId=requestAnimationFrame(tick);
  src.onended=()=>{ if(prevPlaying){ stopPreview(); ac.close(); } };
});
btnStopPreview.addEventListener('click', stopPreview);
function stopPreview(){
  prevPlaying=false;
  if(prevSource){ try{ prevSource.stop(); }catch(e){} prevSource=null; }
  if(prevRafId) { cancelAnimationFrame(prevRafId); prevRafId=null; }
  playhead.classList.remove('visible');
  btnPreviewSel.classList.remove('hidden'); btnStopPreview.classList.add('hidden');
  previewTimeEl.textContent='';
}

/* ══════════════════════════════════════════════
   실시간 재생
══════════════════════════════════════════════ */
btnRtPlay.addEventListener('click', ()=>{
  if(!decodedBuffer) return;
  if(rtPlaying) stopRtPlayback(); else{ stopPreview(); stopFadePreview(); startRtPlayback(); }
});
btnRtStop.addEventListener('click', stopRtPlayback);

function buildRtGraph(ctx, buffer, offset, dur){
  const src=ctx.createBufferSource(); src.buffer=buffer;
  let node=src; const nodes={};
  if($('enableNoiseGate').checked){
    const g=ctx.createDynamicsCompressor(); g.threshold.value=parseFloat($('noiseThreshold').value);
    g.knee.value=3; g.ratio.value=20; g.attack.value=0.001; g.release.value=0.1;
    node.connect(g); node=g; nodes.gate=g;
  }
  if($('enableHighpass').checked){
    const hp=ctx.createBiquadFilter(); hp.type='highpass';
    hp.frequency.value=parseFloat($('highpassFreq').value); hp.Q.value=0.7;
    node.connect(hp); node=hp; nodes.hp=hp;
  }
  if($('enableLowpass').checked){
    const lp=ctx.createBiquadFilter(); lp.type='lowpass';
    lp.frequency.value=parseFloat($('lowpassFreq').value); lp.Q.value=0.7;
    node.connect(lp); node=lp; nodes.lp=lp;
  }
  if($('enableEQ').checked){
    const eL=ctx.createBiquadFilter(); eL.type='lowshelf'; eL.frequency.value=200; eL.gain.value=parseFloat($('eqLow').value);
    node.connect(eL); node=eL; nodes.eqLow=eL;
    const eM=ctx.createBiquadFilter(); eM.type='peaking'; eM.frequency.value=1000; eM.Q.value=1; eM.gain.value=parseFloat($('eqMid').value);
    node.connect(eM); node=eM; nodes.eqMid=eM;
    const eH=ctx.createBiquadFilter(); eH.type='highshelf'; eH.frequency.value=8000; eH.gain.value=parseFloat($('eqHigh').value);
    node.connect(eH); node=eH; nodes.eqHigh=eH;
  }
  if($('enableCompressor').checked){
    const c=ctx.createDynamicsCompressor();
    c.threshold.value=parseFloat($('compThreshold').value); c.ratio.value=parseFloat($('compRatio').value);
    c.knee.value=parseFloat($('compKnee').value); c.attack.value=0.003; c.release.value=0.25;
    node.connect(c); node=c; nodes.comp=c;
  }
  // 페이드 gain
  const gain=ctx.createGain(); gain.gain.setValueAtTime(enableFadeIn.checked?0:1, ctx.currentTime);
  const now=ctx.currentTime;
  if(enableFadeIn.checked){
    const fd=Math.min(parseFloat(fadeInDurEl.value),dur*0.9);
    applyFadeCurveToGain(gain.gain, now, now+fd, fadeInCurveEl.value, 0, 1, ctx);
  }
  if(enableFadeOut.checked){
    const fd=Math.min(parseFloat(fadeOutDurEl.value),dur*0.9);
    applyFadeCurveToGain(gain.gain, now+dur-fd, now+dur, fadeOutCurveEl.value, 1, 0, ctx);
  }
  node.connect(gain); gain.connect(ctx.destination);
  src.start(0, offset, dur);
  return { src, nodes };
}

function startRtPlayback(resumeOffset){
  stopRtPlayback();
  if(!decodedBuffer) return;
  rtAudioCtx=new AudioContext();
  const offset=(resumeOffset!==undefined)?resumeOffset:selStart, dur=selEnd-offset;
  if(dur<=0) return;
  const {src,nodes}=buildRtGraph(rtAudioCtx, decodedBuffer, offset, dur);
  rtSource=src; rtNodes=nodes; rtPlaying=true;
  rtOffsetTime=offset; rtStartTime=rtAudioCtx.currentTime;
  btnRtPlay.classList.add('hidden'); btnRtStop.classList.remove('hidden');
  rpStatus.textContent='🎧 실시간 재생 중 — 슬라이더를 움직여보세요!';
  const tick=()=>{
    if(!rtPlaying) return;
    const el=rtAudioCtx.currentTime-rtStartTime, t=rtOffsetTime+el;
    if(t>=selEnd||el>=dur){ stopRtPlayback(); return; }
    playhead.style.left=`${(t/totalDuration)*100}%`;
    playhead.classList.add('visible');
    rtRafId=requestAnimationFrame(tick);
  };
  rtRafId=requestAnimationFrame(tick);
  src.onended=()=>{ if(rtPlaying) stopRtPlayback(); };
}
function stopRtPlayback(){
  rtPlaying=false;
  if(rtSource)  { try{ rtSource.stop(); }catch(e){} rtSource=null; }
  if(rtAudioCtx){ rtAudioCtx.close(); rtAudioCtx=null; }
  if(rtRafId)   { cancelAnimationFrame(rtRafId); rtRafId=null; }
  rtNodes={}; playhead.classList.remove('visible');
  btnRtPlay.classList.remove('hidden'); btnRtStop.classList.add('hidden');
  rpStatus.textContent=decodedBuffer?'슬라이더를 조정하면 실시간으로 소리가 바뀝니다':'파일을 선택하면 활성화됩니다';
}
function restartRtPlayback(){
  if(!rtPlaying||!decodedBuffer) return;
  const el=rtAudioCtx?(rtAudioCtx.currentTime-rtStartTime):0;
  const newOff=Math.min(rtOffsetTime+el, selEnd-0.1);
  stopRtPlayback(); startRtPlayback(newOff);
}

/* ══════════════════════════════════════════════
   자동 최적화
══════════════════════════════════════════════ */
btnAutoOpt.addEventListener('click', async ()=>{
  if(!decodedBuffer) return;
  btnAutoOpt.disabled=true; autoOptStatus.textContent='🔍 분석 중...';
  await sleep(50);
  try{
    const r=analyzeAudio(decodedBuffer,selStart,selEnd);
    applyAutoSettings(r);
    autoOptStatus.textContent=`✅ 완료! (${r.type})`;
    showToast('자동 최적화 설정이 적용되었습니다!','info',3000);
    if(rtPlaying) restartRtPlayback();
  }catch(e){ autoOptStatus.textContent='❌ 분석 실패'; }
  finally{ btnAutoOpt.disabled=false; }
});

function analyzeAudio(buffer,start,end){
  const sr=buffer.sampleRate, sIdx=Math.floor(start*sr), eIdx=Math.min(Math.ceil(end*sr),buffer.length);
  const data=buffer.getChannelData(0).subarray(sIdx,eIdx), len=data.length;
  let sumSq=0; for(let i=0;i<len;i++) sumSq+=data[i]*data[i];
  const rms=Math.sqrt(sumSq/len), rmsDb=20*Math.log10(Math.max(rms,1e-9));
  let peak=0; for(let i=0;i<len;i++) if(Math.abs(data[i])>peak) peak=Math.abs(data[i]);
  const peakDb=20*Math.log10(Math.max(peak,1e-9)), dynamicRange=peakDb-rmsDb;
  let lowEnergy=0,totalEnergy=0,prev=0;
  const hpA=0.95;
  for(let i=0;i<len;i++){
    const hp=hpA*(prev+(data[i]-(i>0?data[i-1]:0))); prev=hp;
    lowEnergy+=(data[i]-hp)**2; totalEnergy+=data[i]**2;
  }
  const lowRatio=totalEnergy>0?lowEnergy/totalEnergy:0;
  let highEnergy=0,lpPrev=0; const lpA=0.85;
  for(let i=0;i<len;i++){ const lp=lpA*lpPrev+(1-lpA)*data[i]; highEnergy+=(data[i]-lp)**2; lpPrev=lp; }
  const highRatio=totalEnergy>0?highEnergy/totalEnergy:0;
  const silThr=rms*0.1; let silCount=0;
  for(let i=0;i<len;i++) if(Math.abs(data[i])<silThr) silCount++;
  const silenceRatio=silCount/len;
  let type='일반';
  if(rmsDb<-30) type='조용한 녹음';
  else if(dynamicRange<6) type='방송/음성';
  else if(lowRatio>0.4)   type='저음 중심';
  else if(highRatio>0.15) type='고음 중심';
  else if(silenceRatio>0.3) type='잡음이 많은 녹음';
  return {rmsDb,peakDb,dynamicRange,lowRatio,highRatio,silenceRatio,type};
}

function applyAutoSettings(r){
  const {rmsDb,dynamicRange,lowRatio,highRatio,silenceRatio,type}=r;
  const r1=v=>Math.round(v*10)/10;
  let gateThresh=clamp(rmsDb-15,-70,-25); if(silenceRatio>0.4) gateThresh=clamp(rmsDb-10,-60,-20);
  let hpFreq=lowRatio>0.5?40:lowRatio>0.3?60:80; if(type==='방송/음성') hpFreq=100;
  let lpFreq=highRatio>0.2?12000:highRatio>0.1?14000:16000;
  let compThresh=clamp(rmsDb-6,-40,-10);
  let compRatio=dynamicRange>20?6:dynamicRange>12?4:2.5;
  let compKnee=dynamicRange>15?6:10;
  let eqLow=lowRatio>0.4?-2:lowRatio<0.1?4:2;
  let eqMid=type==='방송/음성'?1:0;
  let eqHigh=highRatio>0.2?-2:highRatio<0.05?5:3;
  if(rmsDb<-40){ eqLow+=2; eqHigh+=2; }
  setSlider('noiseThreshold','noiseThresholdVal',r1(gateThresh),v=>`${v} dB`);
  setSlider('highpassFreq',  'highpassFreqVal',  Math.round(hpFreq), v=>`${v} Hz`);
  setSlider('lowpassFreq',   'lowpassFreqVal',   Math.round(lpFreq/500)*500, v=>`${Number(v).toLocaleString()} Hz`);
  setSlider('compThreshold', 'compThresholdVal', r1(compThresh), v=>`${v} dB`);
  setSlider('compRatio',     'compRatioVal',     r1(compRatio),  v=>`${v} : 1`);
  setSlider('compKnee',      'compKneeVal',      r1(compKnee),   v=>`${v} dB`);
  setSlider('eqLow',         'eqLowVal',         r1(eqLow),  v=>`${v>=0?'+':''}${v} dB`);
  setSlider('eqMid',         'eqMidVal',         r1(eqMid),  v=>`${v>=0?'+':''}${v} dB`);
  setSlider('eqHigh',        'eqHighVal',        r1(eqHigh), v=>`${v>=0?'+':''}${v} dB`);
  ['enableNoiseGate','enableHighpass','enableLowpass','enableCompressor','enableEQ'].forEach(id=>{
    $(id).checked=true; $(id).dispatchEvent(new Event('change'));
  });
}

/* ══════════════════════════════════════════════
   lamejs 로드 (로컬 번들 우선, CDN 폴백)
══════════════════════════════════════════════ */
async function loadLame(){
  // 이미 로컬 script 태그로 로드된 경우 즉시 완료
  if(typeof lamejs !== 'undefined'){
    lameLoaded = true;
    engineProgressBar.style.width='100%';
    engineStatusIcon.className='fas fa-check-circle';
    engineStatusText.textContent='MP3 인코더 준비 완료 ✓';
    updateConvertBtn(); return;
  }
  return new Promise((resolve,reject)=>{
    if(lameLoaded){ resolve(); return; }
    engineStatusText.textContent='MP3 인코더(lamejs) 로딩 중...';
    engineProgressBar.style.width='20%';

    // 로컬 파일 시도 → 실패 시 CDN 폴백
    function tryLoad(src, onFail){
      const s=document.createElement('script');
      s.src=src;
      s.onload=()=>{
        if(typeof lamejs!=='undefined'){
          lameLoaded=true;
          engineProgressBar.style.width='100%';
          engineStatusIcon.className='fas fa-check-circle';
          engineStatusText.textContent='MP3 인코더 준비 완료 ✓';
          updateConvertBtn(); resolve();
        } else { if(onFail) onFail(); else reject(new Error('lamejs 객체 없음')); }
      };
      s.onerror=()=>{ if(onFail) onFail(); else reject(new Error('lamejs 로드 실패')); };
      document.head.appendChild(s);
    }
    tryLoad('js/lame.min.js', ()=>{
      engineStatusText.textContent='CDN에서 MP3 인코더 로딩 중...';
      tryLoad('https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js', null);
    });
  });
}

/* ══════════════════════════════════════════════
   메인 변환
══════════════════════════════════════════════ */
btnConvert.addEventListener('click', async ()=>{
  if(!currentFile||!decodedBuffer||!lameLoaded) return;
  stopRtPlayback(); stopPreview(); stopFadePreview();
  btnConvert.disabled=true;
  stepResult.classList.add('hidden'); processStatus.classList.remove('hidden');
  [1,2,3,4,5].forEach(n=>setStep(n,''));
  setProgress(0);
  try{
    const bitrate=parseInt($('mp3Bitrate').value);
    const sampleRate=parseInt($('mp3SampleRate').value);
    const baseName=currentFile.name.replace(/\.[^.]+$/,'');

    // Step1: 디코딩
    setStep(1,'active'); setProgress(5,'WAV 디코딩 중...');
    const ab=await currentFile.arrayBuffer();
    const tmpCtx=new AudioContext({sampleRate});
    const fullBuf=await tmpCtx.decodeAudioData(ab.slice(0)); tmpCtx.close();
    setStep(1,'done'); setProgress(18); await sleep(80);

    // Step2: 구간 추출
    setStep(2,'active'); setProgress(22,'구간 추출 중...');
    const clipBuf=extractRegion(fullBuf,selStart,selEnd);
    setStep(2,'done'); setProgress(35); await sleep(80);

    // Step3: 노이즈 제거 & 음질 향상
    setStep(3,'active'); setProgress(38,'노이즈 제거 & 음질 향상 중...');
    const processed=await processAudio(clipBuf);
    setStep(3,'done'); setProgress(60); await sleep(80);

    // Step4: 페이드 처리
    setStep(4,'active'); setProgress(63,'페이드 효과 적용 중...');
    const faded=applyFadeToBuffer(processed);
    setStep(4,'done'); setProgress(75); await sleep(80);

    // Step5: MP3 인코딩
    setStep(5,'active'); setProgress(78,'MP3 인코딩 중...');
    const blob=await new Promise(res=>{ setTimeout(()=>res(encodeMP3(faded,bitrate)),30); });
    setStep(5,'done'); setProgress(100,'변환 완료!'); await sleep(300);
    showResult(baseName,blob,selEnd-selStart);
  }catch(err){
    console.error(err); showToast('변환 오류: '+err.message);
    [1,2,3,4,5].forEach(n=>setStep(n,'')); setProgress(0);
  }finally{ updateConvertBtn(); }
});

/* ══════════════════════════════════════════════
   ★ 페이드 AudioBuffer 직접 처리
══════════════════════════════════════════════ */
function applyFadeToBuffer(buffer){
  const sr=buffer.sampleRate, len=buffer.length, nch=buffer.numberOfChannels;
  const dur=len/sr;
  const fiOn=enableFadeIn.checked,  fiDur=Math.min(parseFloat(fadeInDurEl.value),dur*0.9);
  const foOn=enableFadeOut.checked, foDur=Math.min(parseFloat(fadeOutDurEl.value),dur*0.9);
  if(!fiOn&&!foOn) return buffer;

  // 출력 버퍼 생성
  const out=new OfflineAudioContext(nch,len,sr).createBuffer(nch,len,sr);
  for(let ch=0;ch<nch;ch++){
    const src=buffer.getChannelData(ch);
    const dst=out.getChannelData(ch);
    for(let i=0;i<len;i++){
      const t=i/sr;
      let gain=1;
      if(fiOn && t<fiDur)      gain=Math.min(gain, fadeCurveVal(t/fiDur, fadeInCurveEl.value));
      if(foOn && t>dur-foDur)  gain=Math.min(gain, fadeCurveVal((dur-t)/foDur, fadeOutCurveEl.value));
      dst[i]=src[i]*gain;
    }
  }
  return out;
}

/* ══════════════════════════════════════════════
   구간 추출
══════════════════════════════════════════════ */
function extractRegion(buffer,start,end){
  const sr=buffer.sampleRate, s=Math.floor(start*sr), e=Math.min(Math.ceil(end*sr),buffer.length);
  const len=e-s, nch=buffer.numberOfChannels;
  const out=new OfflineAudioContext(nch,len,sr).createBuffer(nch,len,sr);
  for(let ch=0;ch<nch;ch++) out.copyToChannel(buffer.getChannelData(ch).subarray(s,e),ch);
  return out;
}

/* ══════════════════════════════════════════════
   OfflineAudioContext 처리
══════════════════════════════════════════════ */
function processAudio(buf){
  return new Promise((resolve,reject)=>{
    try{
      const nch=buf.numberOfChannels,len=buf.length,sr=buf.sampleRate;
      const offline=new OfflineAudioContext(nch,len,sr);
      const src=offline.createBufferSource(); src.buffer=buf; let node=src;
      if($('enableNoiseGate').checked){
        const g=offline.createDynamicsCompressor(); g.threshold.value=parseFloat($('noiseThreshold').value);
        g.knee.value=3; g.ratio.value=20; g.attack.value=0.001; g.release.value=0.1;
        node.connect(g); node=g;
      }
      if($('enableHighpass').checked){
        const hp=offline.createBiquadFilter(); hp.type='highpass';
        hp.frequency.value=parseFloat($('highpassFreq').value); hp.Q.value=0.7;
        node.connect(hp); node=hp;
      }
      if($('enableLowpass').checked){
        const lp=offline.createBiquadFilter(); lp.type='lowpass';
        lp.frequency.value=parseFloat($('lowpassFreq').value); lp.Q.value=0.7;
        node.connect(lp); node=lp;
      }
      if($('enableEQ').checked){
        const eL=offline.createBiquadFilter(); eL.type='lowshelf'; eL.frequency.value=200; eL.gain.value=parseFloat($('eqLow').value);
        node.connect(eL); node=eL;
        const eM=offline.createBiquadFilter(); eM.type='peaking'; eM.frequency.value=1000; eM.Q.value=1; eM.gain.value=parseFloat($('eqMid').value);
        node.connect(eM); node=eM;
        const eH=offline.createBiquadFilter(); eH.type='highshelf'; eH.frequency.value=8000; eH.gain.value=parseFloat($('eqHigh').value);
        node.connect(eH); node=eH;
      }
      if($('enableCompressor').checked){
        const c=offline.createDynamicsCompressor();
        c.threshold.value=parseFloat($('compThreshold').value); c.ratio.value=parseFloat($('compRatio').value);
        c.knee.value=parseFloat($('compKnee').value); c.attack.value=0.003; c.release.value=0.25;
        node.connect(c); node=c;
      }
      node.connect(offline.destination); src.start(0);
      offline.startRendering().then(resolve).catch(reject);
    }catch(e){ reject(e); }
  });
}

/* ══════════════════════════════════════════════
   MP3 인코딩 (lamejs)
══════════════════════════════════════════════ */
function encodeMP3(audioBuffer, bitrate){
  const nch=audioBuffer.numberOfChannels, sr=audioBuffer.sampleRate, len=audioBuffer.length;
  const ch0=float32ToInt16(audioBuffer.getChannelData(0));
  const ch1=nch>1?float32ToInt16(audioBuffer.getChannelData(1)):ch0;
  const encoder=new lamejs.Mp3Encoder(nch>1?2:1, sr, bitrate);
  const CHUNK=1152, parts=[];
  let off=0;
  while(off<len){
    const end=Math.min(off+CHUNK,len);
    const l=ch0.subarray(off,end), r=ch1.subarray(off,end);
    const buf=nch>1?encoder.encodeBuffer(l,r):encoder.encodeBuffer(l);
    if(buf.length>0) parts.push(new Int8Array(buf));
    off+=CHUNK;
  }
  const tail=encoder.flush(); if(tail.length>0) parts.push(new Int8Array(tail));
  const total=parts.reduce((s,a)=>s+a.length,0);
  const merged=new Uint8Array(total); let pos=0;
  for(const p of parts){ merged.set(p,pos); pos+=p.length; }
  return new Blob([merged],{type:'audio/mpeg'});
}

function float32ToInt16(f32){
  const i16=new Int16Array(f32.length);
  for(let i=0;i<f32.length;i++){ const s=Math.max(-1,Math.min(1,f32[i])); i16[i]=s<0?s*0x8000:s*0x7FFF; }
  return i16;
}

/* ══════════════════════════════════════════════
   결과 표시
══════════════════════════════════════════════ */
function showResult(baseName,blob,duration){
  const url=URL.createObjectURL(blob);
  origSizeEl.textContent=formatSize(currentFile.size);
  convSizeEl.textContent=formatSize(blob.size);
  convDurationEl.textContent=fmtSec(duration);
  const ratio=((1-blob.size/currentFile.size)*100).toFixed(1);
  compRatioResultEl.textContent=ratio>0?`${ratio}% 감소`:`${Math.abs(ratio)}% 증가`;
  resultAudio.src=url; btnDownload.href=url;
  btnDownload.download=`${baseName}_enhanced.mp3`;
  stepResult.classList.remove('hidden'); stepResult.scrollIntoView({behavior:'smooth',block:'start'});
}

/* ══════════════════════════════════════════════
   리셋
══════════════════════════════════════════════ */
btnReset.addEventListener('click', ()=>{
  stopRtPlayback(); stopPreview(); stopFadePreview();
  currentFile=null; decodedBuffer=null;
  fileInfoEl.classList.add('hidden'); fileInput.value='';
  stepResult.classList.add('hidden'); processStatus.classList.add('hidden');
  [1,2,3,4,5].forEach(n=>setStep(n,'')); setProgress(0);
  btnPreviewSel.disabled=true; btnRtPlay.disabled=true; btnAutoOpt.disabled=true; btnFadePreview.disabled=true;
  rpStatus.textContent='파일을 선택하면 활성화됩니다'; autoOptStatus.textContent='';
  updateConvertBtn(); window.scrollTo({top:0,behavior:'smooth'});
});

/* ══════════════════════════════════════════════
   단계 / 진행률
══════════════════════════════════════════════ */
function setStep(n,state){
  const el=$(`ps${n}`); if(!el) return;
  el.classList.remove('active','done');
  if(state==='active') el.classList.add('active');
  if(state==='done')   el.classList.add('done');
}
function setProgress(pct,text){
  convertProgressBar.style.width=`${pct}%`;
  convertProgressText.textContent=text||`${Math.round(pct)}%`;
}
function updateConvertBtn(){ btnConvert.disabled=!(lameLoaded&&currentFile&&decodedBuffer); }

/* ══════════════════════════════════════════════
   유틸
══════════════════════════════════════════════ */
function clamp(v,mn,mx){ return Math.max(mn,Math.min(mx,v)); }
function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }
function formatSize(b){ if(b<1024) return`${b} B`; if(b<1048576) return`${(b/1024).toFixed(1)} KB`; return`${(b/1048576).toFixed(2)} MB`; }
function fmtSec(s){ s=Math.max(0,s); const m=Math.floor(s/60),sec=(s%60).toFixed(1); return m>0?`${m}:${sec.padStart(4,'0')}`:`${sec}s`; }
let _tt=null;
function showToast(msg,type='error',dur=4000){
  toastMsg.textContent=msg; toast.className=`toast${type==='info'?' info':''}`;
  clearTimeout(_tt); _tt=setTimeout(()=>toast.classList.add('hidden'),dur);
}

/* ══════════════════════════════════════════════
   창 리사이즈 시 파형 재그리기 (반응형)
══════════════════════════════════════════════ */
let _resizeTimer=null;
window.addEventListener('resize', ()=>{
  clearTimeout(_resizeTimer);
  _resizeTimer=setTimeout(()=>{
    if(decodedBuffer){
      drawWaveform(); drawTimeline(); updateSelectionUI(); drawFadePreview();
    } else {
      drawFadePreview();
    }
  }, 200);
});

/* ══════════════════════════════════════════════
   iOS Safari AudioContext 자동 재개 (사용자 제스처 후)
══════════════════════════════════════════════ */
document.addEventListener('touchstart', ()=>{
  // iOS에서 AudioContext가 suspended 상태일 때 resume
  if(rtAudioCtx && rtAudioCtx.state === 'suspended') rtAudioCtx.resume();
}, { once: false, passive: true });

/* ══════════════════════════════════════════════
   초기화
══════════════════════════════════════════════ */
(async function init(){
  drawFadePreview(); // 초기 캔버스
  try{ await loadLame(); }
  catch(e){
    engineStatusIcon.className='fas fa-exclamation-circle';
    engineStatusText.textContent=`인코더 로드 실패: ${e.message}`;
    showToast(`인코더 로드 오류: ${e.message}`);
  }
})();
