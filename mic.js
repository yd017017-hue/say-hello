// mic.js · 마이크, 음성 인식, 카메라(미소), 화면 흐름 (손대지 않는 파일)
import { APP, GREETINGS } from "./greetings.js";
import { GreetJudge } from "./judge.js";
import { similarity } from "./match.js";

// 얼굴 인식 모델 (얼굴 앱과 같은 모델)
const MP_VERSION = "0.10.21";
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const COUNTDOWN_MS = 3000;      // 연습 시작 전 준비 시간
const BETWEEN_MS = 3000;        // 다음 인사로 넘어가기 전 쉬는 시간
const MSG_MS = 1500;            // 성공·다시 문구를 보여 주는 시간
const LOCK_MS = 1200;           // 판정 후 이 시간 동안은 다음 말을 세지 않음 (메아리 방지)
const WINDOW_MS = 3000;         // 말을 마친 시점에서 이만큼 앞까지의 가장 큰 미소·목소리를 봄
const FACE_GRACE_MS = 500;      // 얼굴이 0.5초 넘게 안 보이면 안내 문구

const $ = (id) => document.getElementById(id);
const showError = (msg) => window.__showError(msg);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

// ---------------- 설정 확인 ----------------
function checkSettings() {
  if (!Array.isArray(GREETINGS) || GREETINGS.length === 0) {
    throw new Error("greetings.js에 인사말이 하나도 없어요.");
  }
  GREETINGS.forEach((g, i) => {
    const n = `${i + 1}번째 인사`;
    for (const f of ["name", "phrase", "match", "reps"]) {
      if (g[f] === undefined || g[f] === null || g[f] === "") throw new Error(`${n}에 ${f} 값이 없어요.`);
    }
    if (!(g.match > 0 && g.match <= 1)) throw new Error(`${n}의 match는 0보다 크고 1 이하인 숫자여야 해요.`);
    if (g.volume != null && !(g.volume >= 0 && g.volume <= 1)) throw new Error(`${n}의 volume은 0~1 사이 숫자여야 해요.`);
    if (g.smile != null && !(g.smile >= 0 && g.smile <= 1)) throw new Error(`${n}의 smile은 0~1 사이 숫자여야 해요.`);
    if (!(Number.isInteger(g.reps) && g.reps >= 1)) throw new Error(`${n}의 reps는 1 이상의 정수여야 해요.`);
  });
}

function applyApp() {
  document.title = APP.title || "인사 잘하기 코치";
  $("appTitle").textContent = APP.title || "인사 잘하기 코치";
  $("cheer").textContent = APP.encourage || "오늘도 해내셨어요";
  const root = document.documentElement.style;
  if (APP.fontSize) root.setProperty("--base", `${Number(APP.fontSize)}px`);
  if (APP.successColor) root.setProperty("--success", APP.successColor);
  if (APP.retryColor) root.setProperty("--retry", APP.retryColor);
}

// ---------------- 상태 ----------------
let rec = null;                 // 음성 인식기
let wantListen = false;         // 인식이 멈추면 다시 켤지
let audioCtx = null;
let micStream = null;
let analyser = null;
let buf = null;
let volOK = false;              // 목소리 크기를 잴 수 있는지
let video = null;
let camStream = null;
let landmarker = null;
let faceOK = false;             // 웃는 표정을 잴 수 있는지
let lastVideoTime = -1;
let lastFaceT = -1e9;
const volHist = [];             // 최근 목소리 크기 기록 {t, v}
const smileHist = [];           // 최근 미소 기록 {t, v}
let idx = 0;
let cfg = null;
let judge = null;
let phase = "idle";             // idle | countdown | active | between | finished
let phaseUntil = 0;
let msgUntil = 0;
let lockUntil = 0;
const results = [];
let interimTimer = null;
let lastInterim = null;
let skipNextFinal = false;
const FINALIZE_MS = 1300;   // 중간 결과가 이 시간 동안 안 바뀌면 말을 마친 것으로 봄
// ---------------- 시작 ----------------
async function start() {
  $("startBtn").disabled = true;
  $("loading").hidden = false;
  try {
    if (!window.isSecureContext) throw new Error("마이크와 카메라는 https 주소에서만 켜집니다. Netlify 주소(https://…)로 여세요.");
    if (!SR) throw new Error("이 브라우저는 음성 인식을 지원하지 않아요. 크롬이나 사파리로 여세요.");
    checkSettings();
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) { /* 소리 없이 진행 */ }
    if (GREETINGS.some((g) => g.smile > 0)) {
      await openCamera();
      await loadModel();
      faceOK = true;
    }
    if (GREETINGS.some((g) => g.volume > 0)) await openMic();
    setupRecognition();
    try { await navigator.wakeLock?.request("screen"); } catch (_) { /* 화면 꺼짐 방지는 선택 */ }
    $("loading").hidden = true;
    show("practice");
    $("meter").hidden = !volOK;
    $("smileMeter").hidden = !faceOK;
    $("video").hidden = !faceOK;
    $("micIcon").hidden = faceOK;
    startGreeting(0);
    wantListen = true;
    startListening();
    requestAnimationFrame(loop);
  } catch (err) {
    $("loading").hidden = true;
    $("startBtn").disabled = false;
    showError(explain(err));
  }
}

function explain(err) {
  const name = err && err.name;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return "이 브라우저에서는 마이크·카메라를 쓸 수 없어요. 크롬이나 사파리로 여세요.";
  if (name === "NotAllowedError") return "마이크 또는 카메라 권한이 거부됐어요. 주소창 옆 자물쇠 아이콘에서 허용한 뒤 새로고침하세요.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "카메라나 마이크를 찾을 수 없어요. 실습 PC에는 없을 수 있으니 폰에서 테스트하세요.";
  if (name === "NotReadableError") return "다른 앱이 카메라나 마이크를 쓰고 있어요. 다른 앱을 닫고 새로고침하세요.";
  if (err && err.isModelError) return "얼굴 인식 모델을 불러오지 못했어요. 와이파이 연결을 확인하고 새로고침하세요.";
  return (err && err.message) || String(err);
}

// ---------------- 카메라 (미소) ----------------
async function openCamera() {
  video = $("video");
  camStream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
    audio: false,
  });
  video.srcObject = camStream;
  await video.play();
}

async function loadModel() {
  try {
    const { FaceLandmarker, FilesetResolver } = await import(`${MP_BASE}/vision_bundle.mjs`);
    const vision = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
    const options = (delegate) => ({
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numFaces: 1,
      outputFaceBlendshapes: true,
    });
    try {
      landmarker = await FaceLandmarker.createFromOptions(vision, options("GPU"));
    } catch (_) {
      landmarker = await FaceLandmarker.createFromOptions(vision, options("CPU"));
    }
  } catch (err) {
    err.isModelError = true;
    throw err;
  }
}

// 웃는 표정 0~1 (양쪽 입꼬리 올림의 평균). 얼굴이 없으면 null
function readSmile(t) {
  if (!landmarker || video.readyState < 2 || video.currentTime === lastVideoTime) return undefined;
  lastVideoTime = video.currentTime;
  const res = landmarker.detectForVideo(video, t);
  const shapes = res.faceBlendshapes && res.faceBlendshapes[0] && res.faceBlendshapes[0].categories;
  if (!shapes) return null;
  lastFaceT = t;
  const s = {};
  shapes.forEach((c) => { s[c.categoryName] = c.score; });
  return ((s.mouthSmileLeft ?? 0) + (s.mouthSmileRight ?? 0)) / 2;
}

function stopCamera() {
  if (camStream) camStream.getTracks().forEach((tr) => tr.stop());
  camStream = null;
}

// ---------------- 마이크 (목소리 크기) ----------------
// 권한 거부만 멈추고, 다른 문제는 크기 판정 없이 진행
async function openMic() {
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    if (!audioCtx) throw new Error("no audio");
    if (audioCtx.state === "suspended") await audioCtx.resume();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    buf = new Float32Array(analyser.fftSize);
    audioCtx.createMediaStreamSource(micStream).connect(analyser);
    volOK = true;
  } catch (err) {
    if (err && err.name === "NotAllowedError") throw err;
    closeMic();
  }
}

function closeMic() {
  if (micStream) micStream.getTracks().forEach((tr) => tr.stop());
  micStream = null;
  analyser = null;
  volOK = false;
  $("meter").hidden = true;
}

// 목소리 크기 0~1 (-55dB 이하 = 0, -10dB 이상 = 1)
function readVolume() {
  analyser.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  const rms = Math.sqrt(sum / buf.length);
  const db = 20 * Math.log10(rms || 1e-8);
  return Math.min(1, Math.max(0, (db + 55) / 45));
}

// 최근 기록 관리: 넣기, 오래된 것 지우기, 최근 WINDOW_MS 안의 가장 큰 값
function record(hist, t, v) {
  hist.push({ t, v });
  while (hist.length && hist[0].t < t - WINDOW_MS - 1000) hist.shift();
}
function peak(hist, t) {
  let m = 0;
  for (const h of hist) if (h.t >= t - WINDOW_MS && h.v > m) m = h.v;
  return m;
}

// ---------------- 음성 인식 ----------------
function setupRecognition() {
const dbg = (m) => { const p = document.getElementById("statusText"); p.textContent = m; };
rec.onstart = () => dbg("① 인식 시작됨");
rec.onaudiostart = () => dbg("② 마이크 오디오 수신");
rec.onspeechstart = () => dbg("③ 말소리 감지");
rec.onspeechend = () => dbg("④ 말소리 끝");
  rec = new SR();
  rec.lang = "ko-KR";
  function setupRecognition() {
  rec = new SR();
  rec.lang = "ko-KR";
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 3;

  // ↓ 디버그 코드는 여기 (rec가 만들어진 다음)
  const dbg = (m) => { document.getElementById("statusText").textContent = m; };
  rec.onstart = () => dbg("① 인식 시작됨");
  rec.onaudiostart = () => dbg("② 마이크 오디오 수신");
  rec.onspeechstart = () => dbg("③ 말소리 감지");
  rec.onspeechend = () => dbg("④ 말소리 끝");

  rec.onresult = (e) => {
   document.getElementById("statusText").textContent = "⑤ 결과 도착 (phase=" + phase + ")";
    for (let i = e.resultIndex; i < e.results.length; i++) {
function setupRecognition() {
  rec = new SR();
  rec.lang = "ko-KR";
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 3;

  const dbg = (m) => { document.getElementById("statusText").textContent = m; };
  rec.onstart = () => dbg("① 인식 시작됨");
  rec.onaudiostart = () => dbg("② 마이크 오디오 수신");
  rec.onspeechstart = () => dbg("③ 말소리 감지");
  rec.onspeechend = () => dbg("④ 말소리 끝");

  rec.onresult = (e) => {
    document.getElementById("statusText").textContent = "⑤ 결과 도착 (phase=" + phase + ")";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      const alts = Array.from({ length: r.length }, (_, k) => r[k].transcript);
      if (r.isFinal) {
        clearTimeout(interimTimer);
        lastInterim = null;
        if (skipNextFinal) { skipNextFinal = false; continue; }
        onHeard(alts);
      } else if (phase === "active") {
        skipNextFinal = false;
        showHeard(alts[0], similarity(alts[0], cfg.phrase), null, null, true);
        lastInterim = alts;
        clearTimeout(interimTimer);
        interimTimer = setTimeout(() => {
          if (!lastInterim) return;
          const a = lastInterim;
          lastInterim = null;
          skipNextFinal = true;
          onHeard(a);
        }, FINALIZE_MS);
      }
    }
  };

  rec.onerror = (e) => {
    if (e.error === "no-speech" || e.error === "aborted") return;
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      wantListen = false;
      showError("음성 인식 권한이 거부됐어요. 주소창 옆 자물쇠 아이콘에서 마이크를 허용한 뒤 새로고침하세요.");
    } else if (e.error === "audio-capture" && volOK) {
      closeMic();
      showError("이 기기에서는 목소리 크기를 함께 잴 수 없어 크기 판정을 껐어요.");
    } else if (e.error === "network") {
      showError("음성 인식에 인터넷이 필요해요. 와이파이를 확인하세요.");
    } else {
      showError(`음성 인식 오류: ${e.error}`);
    }
  };

  rec.onend = () => {
    if (wantListen) setTimeout(startListening, 250);
  };
}
    }
  };

  rec.onerror = (e) => {
    if (e.error === "no-speech" || e.error === "aborted") return;
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      wantListen = false;
      showError("음성 인식 권한이 거부됐어요. 주소창 옆 자물쇠 아이콘에서 마이크를 허용한 뒤 새로고침하세요.");
    } else if (e.error === "audio-capture" && volOK) {
      // 일부 폰은 마이크를 두 곳에서 함께 못 씁니다 → 크기 재기를 끄고 인식만 계속
      closeMic();
      showError("이 기기에서는 목소리 크기를 함께 잴 수 없어 크기 판정을 껐어요.");
    } else if (e.error === "network") {
      showError("음성 인식에 인터넷이 필요해요. 와이파이를 확인하세요.");
    } else {
      showError(`음성 인식 오류: ${e.error}`);
    }
  };

  // 조용하면 인식이 저절로 멈추므로 다시 켭니다
  rec.onend = () => {
    if (wantListen) setTimeout(startListening, 250);
  };
}

function startListening() {
  if (!wantListen) return;
  try { rec.start(); } catch (_) { /* 이미 켜져 있음 */ }
}

function stopListening() {
  wantListen = false;
  try { rec && rec.stop(); } catch (_) { /* 무시 */ }
}

// 한 번 말을 마쳤을 때
function onHeard(alts) {
  const t = performance.now();
  if (phase !== "active" || t < lockUntil) return;

  let best = 0;
  let heard = alts[0] || "";
  for (const a of alts) {
    const s = similarity(a, cfg.phrase);
    if (s > best) { best = s; heard = a; }
  }
  const vol = volOK && cfg.volume > 0 ? peak(volHist, t) : null;
  const smile = faceOK && cfg.smile > 0 ? peak(smileHist, t) : null;
  showHeard(heard, best, smile, vol, false);

  const events = judge.update(best, vol, smile);
  lockUntil = t + LOCK_MS;
  for (const e of events) {
    if (e === "success") onSuccess(t);
    if (e === "retry") onRetry(APP.retryText || "다시 한번 해봐요", t);
    if (e === "nosmile") onRetry(APP.smileText || "웃으면서 말해 봐요", t);
    if (e === "quiet") onRetry(APP.quietText || "조금 더 크게 말해 봐요", t);
    if (e === "done") finishGreeting(t);
  }
  updateTunerStats();
}

// ---------------- 연습 진행 ----------------
function startGreeting(i) {
  clearTimeout(interimTimer); lastInterim = null; skipNextFinal = false;
  idx = i;
  const g = GREETINGS[i];
  cfg = { ...g, volume: Number(g.volume) || 0, smile: Number(g.smile) || 0 };
  judge = new GreetJudge(cfg);
  $("step").textContent = `인사 ${i + 1} / ${GREETINGS.length}`;
  $("gName").textContent = g.name;
  $("gGuide").textContent = g.guide || "";
  $("matchSlider").value = cfg.match;
  $("volumeSlider").value = cfg.volume;
  $("smileSlider").value = cfg.smile;
  updateTunerText();
  updateTunerStats();
  updateCount();
  $("panel").innerHTML = "준비 중…";
  setStatus(cfg.smile > 0 ? `웃으면서 '${cfg.phrase}' 하고 말해 보세요` : `'${cfg.phrase}' 하고 말해 보세요`);
  phase = "countdown";
  phaseUntil = performance.now() + COUNTDOWN_MS;
}

function finishGreeting(t) {
  results.push({ name: cfg.name, phrase: cfg.phrase, reps: cfg.reps, ...judge.summary() });
  const next = GREETINGS[idx + 1];
  bigMsg(next ? `다음 인사: ${next.name}` : "모두 끝났어요!", BETWEEN_MS, t);
  phase = "between";
  phaseUntil = t + BETWEEN_MS;
}

function tickPhase(t) {
  if (phase === "countdown") {
    const left = Math.ceil((phaseUntil - t) / 1000);
    if (left > 0) {
      $("bigMsg").textContent = `준비 ${left}`;
      $("bigMsg").hidden = false;
    } else {
      $("bigMsg").hidden = true;
      phase = "active";
      volHist.length = 0;
      smileHist.length = 0;
      $("panel").innerHTML = "듣는 중…";
    }
  } else if (phase === "between" && t >= phaseUntil) {
    if (idx + 1 < GREETINGS.length) startGreeting(idx + 1);
    else showResult();
  }
  if (phase === "active" && msgUntil && t >= msgUntil) {
    $("bigMsg").hidden = true;
    msgUntil = 0;
  }
}

function loop() {
  if (phase === "finished") return;
  requestAnimationFrame(loop);
  const t = performance.now();
  if (volOK) {
    const v = readVolume();
    record(volHist, t, v);
    updateBar("meterFill", "targetLine", v, cfg.volume);
  }
  if (faceOK) {
    let s;
    try { s = readSmile(t); } catch (err) { showError(`인식 중 오류: ${err.message || err}`); }
    if (s !== undefined) {
      record(smileHist, t, s ?? 0);
      updateBar("smileFill", "smileLine", s ?? 0, cfg.smile);
    }
    $("facePrompt").hidden = phase !== "active" || t - lastFaceT < FACE_GRACE_MS;
  }
  tickPhase(t);
}

// ---------------- 피드백 ----------------
function onSuccess(t) {
  updateCount();
  bigMsg(APP.successText || "성공", MSG_MS, t);
  flash("success");
  if (APP.successSound !== false) clap();
  setStatus("좋아요! 한 번 더 말해 보세요");
}

function onRetry(text, t) {
  bigMsg(text, MSG_MS, t);
  flash("retry");
  if (APP.retrySound !== false) chime();
  setStatus(cfg.smile > 0 ? `웃으면서 '${cfg.phrase}' 하고 다시 말해 보세요` : `'${cfg.phrase}' 하고 다시 말해 보세요`);
}

function flash(kind) {
  const stage = $("stage");
  stage.classList.remove("success", "retry");
  void stage.offsetWidth;
  stage.classList.add(kind);
  setTimeout(() => stage.classList.remove(kind), MSG_MS);
}

// 박수 소리: 짧은 잡음을 여러 번 겹쳐 만듭니다
function clap() {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  const len = Math.floor(audioCtx.sampleRate * 0.06);
  for (let n = 0; n < 10; n++) {
    const noise = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const src = audioCtx.createBufferSource();
    src.buffer = noise;
    const band = audioCtx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = 1200 + Math.random() * 1200;
    const gain = audioCtx.createGain();
    gain.gain.value = 0.6;
    src.connect(band).connect(gain).connect(audioCtx.destination);
    src.start(now + n * 0.11 + Math.random() * 0.04);
  }
}

// 부드러운 응원 차임: "띠리링~" 하고 낮아지는 세 음
function chime() {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  [784, 659, 523].forEach((f, i) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.value = f;
    const s = now + i * 0.14;
    gain.gain.setValueAtTime(0.0001, s);
    gain.gain.exponentialRampToValueAtTime(0.15, s + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, s + 0.4);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(s);
    osc.stop(s + 0.45);
  });
}

// ---------------- 화면 표시 ----------------
function show(id) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
  window.scrollTo(0, 0);
}

function bigMsg(text, ms, t) {
  $("bigMsg").textContent = text;
  $("bigMsg").hidden = false;
  msgUntil = (t || performance.now()) + ms;
}

function setStatus(text) { $("statusText").textContent = text; }

function updateCount() { $("countText").textContent = `성공 ${judge.count} / ${cfg.reps}`; }

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function showHeard(text, sim, smile, vol, interim) {
  let html = `들은 말 <b>"${esc(text)}"</b>${interim ? " …" : ""}<br>닮은 정도 <b>${sim.toFixed(2)}</b> / 기준 ${cfg.match.toFixed(2)}`;
  if (smile != null) html += `<br>미소 <b>${smile.toFixed(2)}</b> / 기준 ${cfg.smile.toFixed(2)}`;
  if (vol != null) html += `<br>목소리 <b>${vol.toFixed(2)}</b> / 기준 ${cfg.volume.toFixed(2)}`;
  $("panel").innerHTML = html;
}

function updateBar(fillId, lineId, v, target) {
  const fill = $(fillId);
  fill.style.width = `${Math.min(v, 1) * 100}%`;
  fill.classList.toggle("reached", v >= target);
  $(lineId).style.left = `calc(${target * 100}% - 2px)`;
}

// ---------------- 목표치 조절 (값 찾기용) ----------------
function updateTunerText() {
  $("matchVal").textContent = Number(cfg.match).toFixed(2);
  $("smileVal").textContent = Number(cfg.smile).toFixed(2);
  $("volumeVal").textContent = Number(cfg.volume).toFixed(2);
  $("fileLine").textContent = `match: ${round2(cfg.match)}, volume: ${round2(cfg.volume)}, smile: ${round2(cfg.smile)}`;
  $("targetLine").style.left = `calc(${cfg.volume * 100}% - 2px)`;
  $("smileLine").style.left = `calc(${cfg.smile * 100}% - 2px)`;
}

function updateTunerStats() {
  $("bestMatch").textContent = judge.bestMatch.toFixed(2);
  $("maxSmile").textContent = faceOK ? judge.maxSmile.toFixed(2) : "잴 수 없음";
  $("maxVolume").textContent = volOK ? judge.maxVolume.toFixed(2) : "잴 수 없음";
}

function onTune() {
  cfg.match = Number($("matchSlider").value);
  cfg.volume = Number($("volumeSlider").value);
  cfg.smile = Number($("smileSlider").value);
  judge.setConfig(cfg);
  updateTunerText();
}

// ---------------- 결과 ----------------
function showResult() {
  phase = "finished";
  stopListening();
  closeMic();
  stopCamera();
  $("bigMsg").hidden = true;
  const list = $("resultList");
  list.innerHTML = "";
  results.forEach((r) => {
    const li = document.createElement("li");
    li.innerHTML = `<span></span><b></b>`;
    li.querySelector("span").textContent = r.name;
    li.querySelector("b").textContent = `${r.success}회`;
    list.appendChild(li);
  });
  show("result");
}

const round2 = (v) => Math.round(Number(v) * 100) / 100;

// ---------------- 연결 ----------------
try {
  checkSettings();
} catch (err) {
  showError(err.message);
}
applyApp();
$("startBtn").addEventListener("click", start);
$("matchSlider").addEventListener("input", onTune);
$("volumeSlider").addEventListener("input", onTune);
$("smileSlider").addEventListener("input", onTune);
$("skipBtn").addEventListener("click", () => { if (phase === "active" || phase === "countdown") finishGreeting(performance.now()); });
$("againBtn").addEventListener("click", () => location.reload());
