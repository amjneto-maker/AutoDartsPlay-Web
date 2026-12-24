const video = document.getElementById('videoInput');
const canvasCam = document.getElementById('canvasCam');
const ctxCam = canvasCam.getContext('2d');
const canvasWarp = document.getElementById('canvasWarp');
const ctxWarp = canvasWarp.getContext('2d');

const camStatusEl = document.getElementById('camStatus');
const statusEl = document.getElementById('status');
const btnReset = document.getElementById('btnReset');
const btnBase = document.getElementById('btnBase');
const btnDetect = document.getElementById('btnDetect');
const btnUndo = document.getElementById('btnUndo');
const btnNewGame = document.getElementById('btnNewGame');
const gameModeEl = document.getElementById('gameMode');
const playerCountEl = document.getElementById('playerCount');
const autoDetectToggle = document.getElementById('autoDetectToggle');

let cvReady = false;
let cameraReady = false;
let cameraErrorMsg = '';
let loopStarted = false;
let points = [];
let perspectiveMatrix = null;
let cameraZoom = 1.0;

// Variáveis da IA (YOLOv8n-pose / Detection 416x416)
let yoloSession = null;
let yoloRunning = false;
let yoloStableCount = 0;
let lastCandidateTip = null;
let emptyBoardFrames = 0;
let autoCalibStableFrames = 0;
let lastCalibCenter = null;
let lastAiDiagnostic = 'IA Pronta! Aponte para o alvo...';

// Canvas reduzido (320px) exclusivo para auto-calibração rápida (não trava RAM no mobile)
const calibCanvas = document.createElement('canvas');
const calibCtx = calibCanvas.getContext('2d', { willReadFrequently: true });

// Canvas reduzido (360px) para warpPerspective sem estourar memória
const warpSrcCanvas = document.createElement('canvas');
const warpSrcCtx = warpSrcCanvas.getContext('2d', { willReadFrequently: true });

const CALIB_STORAGE_KEY = 'darts_calibration_points_v4';

function saveCalibrationToStorage() {
  if (points.length === 4) {
    try {
      localStorage.setItem(CALIB_STORAGE_KEY, JSON.stringify({
        points,
        zoom: cameraZoom,
        w: canvasCam.width,
        h: canvasCam.height
      }));
    } catch (e) {}
  }
}

function loadCalibrationFromStorage() {
  try {
    const raw = localStorage.getItem(CALIB_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved && Array.isArray(saved.points) && saved.points.length === 4) {
      points = saved.points;
      if (btnBase) btnBase.disabled = false;
      needsHomographyUpdate = true;
      updateCameraStatus();
    }
  } catch (e) {}
}

async function setCameraZoom(val) {
  cameraZoom = parseFloat(val);
  const label = document.getElementById('zoomLabel');
  if (label) label.textContent = cameraZoom.toFixed(1) + 'x';

  // Reinicia contagem de auto-calibração ao mudar zoom
  autoCalibStableFrames = 0;
  lastCalibCenter = null;

  if (video && video.srcObject) {
    const track = video.srcObject.getVideoTracks()[0];
    if (track && track.getCapabilities) {
      const caps = track.getCapabilities();
      if (caps.zoom) {
        const clamped = Math.min(caps.zoom.max, Math.max(caps.zoom.min, cameraZoom));
        try {
          await track.applyConstraints({ advanced: [{ zoom: clamped }] });
          cameraZoom = 1.0;
          return;
        } catch (e) {}
      }
    }
  }
}

// Matrizes de visão computacional
let latestCleanWarp = null;
let cleanBoardMat = null;
let baseGrayMat = null;
let prevFrameGray = null;

// Controle de estado automático
let autoState = 'IDLE';
let stableFrames = 0;
let cooldownFrames = 0;
let detectedTips = [];
let registeredCamTips = [];

// Detector leve de movimento
const motionCanvas = document.createElement('canvas');
motionCanvas.width = 48;
motionCanvas.height = 48;
const motionCtx = motionCanvas.getContext('2d', { willReadFrequently: true });
let prevMotionFrame = null;

// Estado do Jogo
let gameMode = '501';
let numPlayers = 1;
let currentPlayer = 0;
let scores = [501, 501];
let turnStartScore = 501;
let currentTurnDarts = [];
let historyStack = [];

const WARP_SIZE = 500;
const CENTER = WARP_SIZE / 2;
const BOARD_RADIUS = 178;

const SECTORS = [
  20, 1, 18, 4, 13, 6, 10, 15, 2, 17,
  3, 19, 7, 16, 8, 11, 14, 9, 12, 5
];

function setMobileCanvasView(view) {
  const camCard = document.getElementById('camCard');
  const warpCard = document.getElementById('warpCard');
  const tabCamBtn = document.getElementById('tabCamBtn');
  const tabWarpBtn = document.getElementById('tabWarpBtn');
  if (!camCard || !warpCard) return;

  if (view === 'warp') {
    camCard.classList.add('mobile-hidden-view');
    warpCard.classList.remove('mobile-hidden-view');
    tabCamBtn?.classList.remove('active');
    tabWarpBtn?.classList.add('active');
  } else {
    warpCard.classList.add('mobile-hidden-view');
    camCard.classList.remove('mobile-hidden-view');
    tabWarpBtn?.classList.remove('active');
    tabCamBtn?.classList.add('active');
  }
}

window.addEventListener('DOMContentLoaded', () => {
  // Limpa chaves antigas que causavam calibração errada
  try {
    localStorage.removeItem('darts_calibration_points_v1');
    localStorage.removeItem('darts_calibration_points_v2');
    localStorage.removeItem('darts_calibration_points_v3');
  } catch (e) {}

  startCamera();
  initGame();
  buildKeypad();
  updatePlayerAppearance();
  loadCalibrationFromStorage();
  initYoloModel();
});

function onOpenCvReady() {
  cvReady = true;
  if (points.length === 4) {
    needsHomographyUpdate = true;
    if (btnBase) btnBase.disabled = false;
  }
  updateCameraStatus();
  updateStatus();
}

function updateCameraStatus() {
  if (!camStatusEl) return;
  if (cameraErrorMsg) {
    camStatusEl.textContent = cameraErrorMsg;
    camStatusEl.className = 'status-badge busy';
    return;
  }
  if (!cameraReady) {
    camStatusEl.textContent = 'Iniciando câmera...';
    camStatusEl.className = 'status-badge';
    return;
  }
  if (points.length < 4) {
    camStatusEl.textContent = 'Buscando alvo (ou toque nos 4 cantos: 20, 6, 3, 11)...';
    camStatusEl.className = 'status-badge busy';
    return;
  }
  if (yoloSession) {
    camStatusEl.textContent = lastAiDiagnostic;
    camStatusEl.className = 'status-badge ready';
    return;
  }
  if (!baseGrayMat) {
    camStatusEl.textContent = 'Calibrado! Clique em "Salvar Fundo Limpo"';
    camStatusEl.className = 'status-badge ready';
  } else {
    camStatusEl.textContent = 'Câmera calibrada e pronta';
    camStatusEl.className = 'status-badge ready';
  }
}

function updateStatus(customText = null, type = 'ready') {
  updateCameraStatus();
  if (!statusEl) return;
  if (customText) {
    statusEl.textContent = customText;
    statusEl.className = `status-badge game-status-bar ${type}`;
    return;
  }
  const pName = document.getElementById(currentPlayer === 0 ? 'p1NameInput' : 'p2NameInput')?.value || `Jogador ${currentPlayer + 1}`;
  statusEl.textContent = `Vez de ${pName} • Lance o ${currentTurnDarts.length + 1}º dardo`;
  statusEl.className = 'status-badge game-status-bar ready';
}

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    cameraErrorMsg = 'Navegador sem acesso à câmera (use HTTPS)';
    updateCameraStatus();
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 960 }, height: { ideal: 540 } },
      audio: false
    });
    attachStream(stream);
  } catch (err) {
    try {
      const fallback = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      attachStream(fallback);
    } catch (e) {
      cameraErrorMsg = 'Permissão negada ou câmera indisponível';
      updateCameraStatus();
    }
  }
}

function attachStream(stream) {
  video.setAttribute('playsinline', '');
  video.muted = true;
  video.srcObject = stream;

  const onVideoReady = () => {
    cameraReady = true;
    cameraErrorMsg = '';
    video.play().catch(() => {});
    updateCameraStatus();
  };

  video.onloadedmetadata = onVideoReady;
  video.onplaying = onVideoReady;

  video.play().then(onVideoReady).catch(() => {});

  if (!loopStarted) {
    loopStarted = true;
    requestAnimationFrame(processLoop);
  }
}

let draggingPointIndex = -1;
let needsHomographyUpdate = false;

function getCanvasCoordinates(e) {
  const rect = canvasCam.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };

  const videoRatio = canvasCam.width / canvasCam.height;
  const boxRatio = rect.width / rect.height;

  let renderWidth = rect.width;
  let renderHeight = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (videoRatio > boxRatio) {
    renderWidth = rect.height * videoRatio;
    offsetX = (renderWidth - rect.width) / 2;
  } else {
    renderHeight = rect.width / videoRatio;
    offsetY = (renderHeight - rect.height) / 2;
  }

  return {
    x: (e.clientX - rect.left + offsetX) * (canvasCam.width / renderWidth),
    y: (e.clientY - rect.top + offsetY) * (canvasCam.height / renderHeight)
  };
}

// Suporte total a touch/mouse sem setPointerCapture (evita crash no Chrome Android)
canvasCam.style.touchAction = 'none';

canvasCam.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const pos = getCanvasCoordinates(e);

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (Math.hypot(pos.x - pt.x, pos.y - pt.y) < 55) {
      draggingPointIndex = i;
      return;
    }
  }

  if (points.length < 4) {
    points.push(pos);
    if (points.length === 4) {
      needsHomographyUpdate = true;
      if (btnBase) btnBase.disabled = false;
      saveCalibrationToStorage();
      lastAiDiagnostic = 'IA Pose Ativa! Pode lançar os dardos.';
    }
    updateCameraStatus();
  }
});

canvasCam.addEventListener('pointermove', (e) => {
  if (draggingPointIndex === -1) return;
  e.preventDefault();
  const pos = getCanvasCoordinates(e);
  points[draggingPointIndex] = pos;
});

function finishDraggingPoint() {
  if (draggingPointIndex !== -1) {
    draggingPointIndex = -1;
    needsHomographyUpdate = true;
    saveCalibrationToStorage();
  }
}

window.addEventListener('pointerup', finishDraggingPoint);
window.addEventListener('pointercancel', finishDraggingPoint);

// Auto-calibração leve em canvas reduzido (320px) para funcionar rápido e com zoom
function tryAutoCalibrateBoard() {
  if (!cvReady || points.length === 4 || canvasCam.width === 0 || canvasCam.height === 0) return;

  const targetW = 320;
  const scaleFactor = canvasCam.width / targetW;
  const targetH = Math.round(canvasCam.height / scaleFactor);

  if (calibCanvas.width !== targetW || calibCanvas.height !== targetH) {
    calibCanvas.width = targetW;
    calibCanvas.height = targetH;
  }
  calibCtx.drawImage(canvasCam, 0, 0, targetW, targetH);

  let src = null;
  let gray = null;
  let blurred = null;
  let edges = null;
  let contours = null;
  let hierarchy = null;

  try {
    src = cv.imread(calibCanvas);
    gray = new cv.Mat();
    blurred = new cv.Mat();
    edges = new cv.Mat();

    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 1.2);
    cv.Canny(blurred, edges, 35, 110);

    let kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3));
    cv.dilate(edges, edges, kernel);
    kernel.delete();

    contours = new cv.MatVector();
    hierarchy = new cv.Mat();
    cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    const minDim = Math.min(targetW, targetH);
    // Aceita desde alvo distante (22% da tela) até alvo bem próximo com zoom (98% da tela)
    const minArea = (minDim * 0.22) * (minDim * 0.22) * Math.PI * 0.35;
    const maxArea = (minDim * 0.99) * (minDim * 0.99) * Math.PI * 0.95;

    let bestEllipse = null;
    let bestScore = 0;

    for (let i = 0; i < contours.size(); i++) {
      let cnt = contours.get(i);
      let area = cv.contourArea(cnt);
      if (area >= minArea && area <= maxArea && cnt.rows >= 20) {
        let rect = cv.fitEllipse(cnt);
        let rx = rect.size.width / 2;
        let ry = rect.size.height / 2;
        let aspect = Math.min(rx, ry) / Math.max(rx, ry);

        if (aspect >= 0.50 && rx > 20 && ry > 20) {
          let ellipseArea = Math.PI * rx * ry;
          let fillRatio = Math.min(area, ellipseArea) / Math.max(area, ellipseArea);
          let score = ellipseArea * aspect * fillRatio;

          if (score > bestScore) {
            bestScore = score;
            bestEllipse = rect;
          }
        }
      }
      cnt.delete();
    }

    if (bestEllipse) {
      const cx = bestEllipse.center.x * scaleFactor;
      const cy = bestEllipse.center.y * scaleFactor;

      if (lastCalibCenter && Math.hypot(lastCalibCenter.x - cx, lastCalibCenter.y - cy) < 16) {
        autoCalibStableFrames++;
      } else {
        lastCalibCenter = { x: cx, y: cy };
        autoCalibStableFrames = 1;
      }

      if (autoCalibStableFrames >= 3) {
        const doubleRingScale = 0.78;
        const a = (bestEllipse.size.width / 2) * scaleFactor * doubleRingScale;
        const b = (bestEllipse.size.height / 2) * scaleFactor * doubleRingScale;
        const theta = (bestEllipse.angle * Math.PI) / 180;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        const localDirs = [
          { lx: 0, ly: -b },
          { lx: a, ly: 0 },
          { lx: 0, ly: b },
          { lx: -a, ly: 0 }
        ];

        const rawCorners = localDirs.map(d => ({
          x: cx + d.lx * cosT - d.ly * sinT,
          y: cy + d.lx * sinT + d.ly * cosT
        }));

        const sorted = rawCorners
          .map(p => ({ ...p, ang: Math.atan2(p.y - cy, p.x - cx) }))
          .sort((p1, p2) => p1.ang - p2.ang);

        let topIdx = 0;
        let minTopY = Infinity;
        sorted.forEach((p, idx) => {
          if (p.y < minTopY) {
            minTopY = p.y;
            topIdx = idx;
          }
        });

        points = [
          { x: sorted[topIdx].x, y: sorted[topIdx].y },
          { x: sorted[(topIdx + 1) % 4].x, y: sorted[(topIdx + 1) % 4].y },
          { x: sorted[(topIdx + 2) % 4].x, y: sorted[(topIdx + 2) % 4].y },
          { x: sorted[(topIdx + 3) % 4].x, y: sorted[(topIdx + 3) % 4].y }
        ];

        autoCalibStableFrames = 0;
        lastCalibCenter = null;
        needsHomographyUpdate = true;
        if (btnBase) btnBase.disabled = false;
        saveCalibrationToStorage();
        lastAiDiagnostic = 'Alvo calibrado automaticamente! IA Pose ativa.';
        updateCameraStatus();
      }
    } else {
      autoCalibStableFrames = 0;
      lastCalibCenter = null;
    }
  } catch (e) {
  } finally {
    if (src) src.delete();
    if (gray) gray.delete();
    if (blurred) blurred.delete();
    if (edges) edges.delete();
    if (contours) contours.delete();
    if (hierarchy) hierarchy.delete();
  }
}

function computeHomography() {
  if (!cvReady || points.length !== 4) return;
  let srcCoords = null;
  let dstCoords = null;
  try {
    srcCoords = cv.matFromArray(4, 1, cv.CV_32FC2, [
      points[0].x, points[0].y,
      points[1].x, points[1].y,
      points[2].x, points[2].y,
      points[3].x, points[3].y
    ]);
    dstCoords = cv.matFromArray(4, 1, cv.CV_32FC2, [
      CENTER, CENTER - BOARD_RADIUS,
      CENTER + BOARD_RADIUS, CENTER,
      CENTER, CENTER + BOARD_RADIUS,
      CENTER - BOARD_RADIUS, CENTER
    ]);
    const newMat = cv.getPerspectiveTransform(srcCoords, dstCoords);
    if (perspectiveMatrix) perspectiveMatrix.delete();
    perspectiveMatrix = newMat;
    needsHomographyUpdate = false;
  } catch (e) {
  } finally {
    if (srcCoords) srcCoords.delete();
    if (dstCoords) dstCoords.delete();
  }
}

let frameSkip = 0;

function processLoop() {
  if (video.videoWidth && video.videoHeight) {
    if (!cameraReady) {
      cameraReady = true;
      updateCameraStatus();
    }
    if (canvasCam.width !== video.videoWidth || canvasCam.height !== video.videoHeight) {
      canvasCam.width = video.videoWidth;
      canvasCam.height = video.videoHeight;
    }
  }

  if (canvasCam.width > 0 && canvasCam.height > 0) {
    ctxCam.clearRect(0, 0, canvasCam.width, canvasCam.height);
    if (video.readyState >= 2) {
      const sw = video.videoWidth / cameraZoom;
      const sh = video.videoHeight / cameraZoom;
      const sx = (video.videoWidth - sw) / 2;
      const sy = (video.videoHeight - sh) / 2;
      ctxCam.drawImage(video, sx, sy, sw, sh, 0, 0, canvasCam.width, canvasCam.height);
    }

    if (points.length === 4) {
      ctxCam.beginPath();
      ctxCam.moveTo(points[0].x, points[0].y);
      ctxCam.lineTo(points[1].x, points[1].y);
      ctxCam.lineTo(points[2].x, points[2].y);
      ctxCam.lineTo(points[3].x, points[3].y);
      ctxCam.closePath();
      ctxCam.strokeStyle = 'rgba(34, 197, 94, 0.8)';
      ctxCam.lineWidth = 2;
      ctxCam.stroke();
    }

    points.forEach((pt, idx) => {
      ctxCam.beginPath();
      ctxCam.arc(pt.x, pt.y, 16, 0, Math.PI * 2);
      ctxCam.fillStyle = draggingPointIndex === idx ? '#facc15' : '#ef4444';
      ctxCam.fill();
      ctxCam.lineWidth = 2.5;
      ctxCam.strokeStyle = '#ffffff';
      ctxCam.stroke();

      ctxCam.fillStyle = '#ffffff';
      ctxCam.font = 'bold 13px sans-serif';
      ctxCam.textAlign = 'center';
      ctxCam.textBaseline = 'middle';
      ctxCam.fillText(idx + 1, pt.x, pt.y + 1);
    });
  }

  // Enquanto arrasta o dedo na bolinha, pausa OpenCV/IA para não travar nem fechar o navegador
  if (draggingPointIndex !== -1) {
    requestAnimationFrame(processLoop);
    return;
  }

  if (cvReady && points.length === 4 && (!perspectiveMatrix || needsHomographyUpdate)) {
    computeHomography();
  }

  frameSkip++;

  if (cvReady && points.length < 4 && video.readyState >= 2 && frameSkip % 10 === 0) {
    tryAutoCalibrateBoard();
  }

  // Atualiza a visualização do Alvo Calibrado a cada 12 frames (leve na RAM mobile)
  if (cvReady && perspectiveMatrix && video.readyState >= 2 && frameSkip % 12 === 0) {
    let src = null;
    let dst = null;
    try {
      src = cv.imread(canvasCam);
      dst = new cv.Mat();
      cv.warpPerspective(src, dst, perspectiveMatrix, new cv.Size(WARP_SIZE, WARP_SIZE));

      if (latestCleanWarp) latestCleanWarp.delete();
      latestCleanWarp = dst.clone();

      cv.imshow('canvasWarp', dst);
      drawOverlayGrid();

      if (!yoloSession && baseGrayMat && autoDetectToggle && autoDetectToggle.checked) {
        runAutoDetection(latestCleanWarp);
      }
    } catch (e) {
    } finally {
      if (src) src.delete();
      if (dst) dst.delete();
    }
  }

  requestAnimationFrame(processLoop);
}

function drawOverlayGrid() {
  ctxWarp.strokeStyle = 'rgba(56, 189, 248, 0.65)';
  ctxWarp.lineWidth = 1.4;
  const ratios = [0.037, 0.094, 0.582, 0.629, 0.953, 1.0];
  ratios.forEach(r => {
    ctxWarp.beginPath();
    ctxWarp.arc(CENTER, CENTER, BOARD_RADIUS * r, 0, Math.PI * 2);
    ctxWarp.stroke();
  });

  for (let i = 0; i < 20; i++) {
    const deg = i * 18 - 99;
    const rad = deg * (Math.PI / 180);
    ctxWarp.beginPath();
    ctxWarp.moveTo(CENTER + Math.cos(rad) * (BOARD_RADIUS * 0.094), CENTER + Math.sin(rad) * (BOARD_RADIUS * 0.094));
    ctxWarp.lineTo(CENTER + Math.cos(rad) * BOARD_RADIUS, CENTER + Math.sin(rad) * BOARD_RADIUS);
    ctxWarp.stroke();
  }

  detectedTips.forEach((tip, i) => {
    ctxWarp.beginPath();
    ctxWarp.arc(tip.x, tip.y, 7, 0, Math.PI * 2);
    ctxWarp.fillStyle = '#22c55e';
    ctxWarp.fill();
    ctxWarp.lineWidth = 2;
    ctxWarp.strokeStyle = '#ffffff';
    ctxWarp.stroke();
    ctxWarp.fillStyle = '#ffffff';
    ctxWarp.font = 'bold 14px sans-serif';
    ctxWarp.fillText(`D${i + 1}`, tip.x + 10, tip.y - 6);
  });
}

function getProcessedGray(rgbaMat) {
  let gray = new cv.Mat();
  cv.cvtColor(rgbaMat, gray, cv.COLOR_RGBA2GRAY);
  cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
  return gray;
}

function applyBoardMask(binaryMat) {
  let mask = cv.Mat.zeros(WARP_SIZE, WARP_SIZE, cv.CV_8UC1);
  cv.circle(mask, new cv.Point(CENTER, CENTER), BOARD_RADIUS + 48, new cv.Scalar(255), -1);
  cv.bitwise_and(binaryMat, mask, binaryMat);
  mask.delete();
}

btnBase.addEventListener('click', () => {
  if (!latestCleanWarp) return;
  if (cleanBoardMat) cleanBoardMat.delete();
  if (baseGrayMat) baseGrayMat.delete();
  if (prevFrameGray) prevFrameGray.delete();

  cleanBoardMat = getProcessedGray(latestCleanWarp);
  baseGrayMat = cleanBoardMat.clone();
  prevFrameGray = cleanBoardMat.clone();

  detectedTips = [];
  registeredCamTips = [];
  autoState = 'IDLE';
  stableFrames = 0;
  btnDetect.disabled = false;
  saveCalibrationToStorage();

  setMobileCanvasView('warp');
  updateCameraStatus();
  updateStatus();
});

btnDetect.addEventListener('click', () => {
  if (!cvReady || !latestCleanWarp || !baseGrayMat) return;
  let currentGray = getProcessedGray(latestCleanWarp);
  const threshVal = parseInt(document.getElementById('sensitivitySlider').value, 10);
  detectDartFromMat(currentGray, threshVal);
  currentGray.delete();
});

function hasDartsOnBoard(currentGray, threshVal) {
  let diff = new cv.Mat();
  let thresh = new cv.Mat();
  cv.absdiff(cleanBoardMat, currentGray, diff);
  cv.threshold(diff, thresh, Math.max(threshVal, 50), 255, cv.THRESH_BINARY);
  applyBoardMask(thresh);

  let kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5));
  cv.morphologyEx(thresh, thresh, cv.MORPH_OPEN, kernel);
  kernel.delete();

  let contours = new cv.MatVector();
  let hierarchy = new cv.Mat();
  cv.findContours(thresh, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

  let foundDart = false;
  for (let i = 0; i < contours.size(); ++i) {
    let cnt = contours.get(i);
    if (cv.contourArea(cnt) > 240) {
      foundDart = true;
    }
    cnt.delete();
  }

  diff.delete();
  thresh.delete();
  contours.delete();
  hierarchy.delete();
  return foundDart;
}

function runAutoDetection(currentRgbaMat) {
  if (cooldownFrames > 0) {
    cooldownFrames--;
    return;
  }

  let currentGray = getProcessedGray(currentRgbaMat);
  let motionDiff = new cv.Mat();
  let motionThresh = new cv.Mat();

  const threshVal = parseInt(document.getElementById('sensitivitySlider').value, 10);

  cv.absdiff(prevFrameGray, currentGray, motionDiff);
  cv.threshold(motionDiff, motionThresh, threshVal, 255, cv.THRESH_BINARY);
  applyBoardMask(motionThresh);
  let motionPixels = cv.countNonZero(motionThresh);

  prevFrameGray.delete();
  prevFrameGray = currentGray.clone();
  motionDiff.delete();
  motionThresh.delete();

  if (motionPixels > 850) {
    autoState = 'MOVING';
    stableFrames = 0;
    updateStatus(currentTurnDarts.length >= 3 ? 'Retirando dardos...' : 'Movimento detectado...', 'busy');
    currentGray.delete();
    return;
  }

  if (autoState === 'MOVING') {
    stableFrames++;
    if (stableFrames >= 10) {
      autoState = 'IDLE';
      stableFrames = 0;

      const dartsStillThere = hasDartsOnBoard(currentGray, threshVal);

      if (!dartsStillThere && currentTurnDarts.length > 0) {
        if (cleanBoardMat) cleanBoardMat.delete();
        if (baseGrayMat) baseGrayMat.delete();
        cleanBoardMat = currentGray.clone();
        baseGrayMat = currentGray.clone();
        nextTurn();
        cooldownFrames = 25;
      } else if (currentTurnDarts.length < 3) {
        detectDartFromMat(currentGray, threshVal);
        cooldownFrames = 20;
      } else {
        updateStatus('Retire os 3 dardos do alvo para continuar!', 'busy');
      }
    }
  }

  currentGray.delete();
}

function detectDartFromMat(currentGray, threshVal = 55) {
  if (currentTurnDarts.length >= 3) {
    updateStatus('Retire os 3 dardos para o próximo turno!', 'busy');
    return;
  }

  let diff = new cv.Mat();
  let thresh = new cv.Mat();
  cv.absdiff(baseGrayMat, currentGray, diff);
  cv.threshold(diff, thresh, threshVal, 255, cv.THRESH_BINARY);
  applyBoardMask(thresh);

  let kernelOpen = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3));
  let kernelClose = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(7, 7));
  cv.morphologyEx(thresh, thresh, cv.MORPH_OPEN, kernelOpen);
  cv.morphologyEx(thresh, thresh, cv.MORPH_CLOSE, kernelClose);
  kernelOpen.delete();
  kernelClose.delete();

  let contours = new cv.MatVector();
  let hierarchy = new cv.Mat();
  cv.findContours(thresh, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

  let bestContour = null;
  let bestScore = 0;

  for (let i = 0; i < contours.size(); ++i) {
    let cnt = contours.get(i);
    let area = cv.contourArea(cnt);

    let rotRect = cv.minAreaRect(cnt);
    let w = rotRect.size.width;
    let h = rotRect.size.height;
    let length = Math.max(w, h);
    let thickness = Math.max(1, Math.min(w, h));
    let elongation = length / thickness;

    if (area > 180 && length > 30 && elongation >= 1.7) {
      let candidateScore = area * Math.min(elongation, 5);
      if (candidateScore > bestScore) {
        bestScore = candidateScore;
        if (bestContour) bestContour.delete();
        bestContour = cnt.clone();
      }
    }
    cnt.delete();
  }

  if (bestContour) {
    const tip = extractDartTip(bestContour);
    bestContour.delete();

    if (tip) {
      const result = calculateDartScore(tip.x, tip.y);
      registerThrow(result);
      detectedTips.push({ x: tip.x, y: tip.y });

      baseGrayMat.delete();
      baseGrayMat = currentGray.clone();
    }
  } else {
    updateStatus();
  }

  diff.delete();
  thresh.delete();
  contours.delete();
  hierarchy.delete();
}

function extractDartTip(contour) {
  let pts = [];
  for (let j = 0; j < contour.data32S.length; j += 2) {
    pts.push({ x: contour.data32S[j], y: contour.data32S[j + 1] });
  }
  if (pts.length < 6) return null;

  let line = new cv.Mat();
  cv.fitLine(contour, line, cv.DIST_L2, 0, 0.01, 0.01);
  const vx = line.data32F[0];
  const vy = line.data32F[1];
  const x0 = line.data32F[2];
  const y0 = line.data32F[3];
  line.delete();

  let minT = Infinity, maxT = -Infinity;
  const projections = [];

  for (const p of pts) {
    const dx = p.x - x0;
    const dy = p.y - y0;
    const t = dx * vx + dy * vy;
    const perp = Math.abs(dx * -vy + dy * vx);
    projections.push({ t, perp, pt: p });
    if (t < minT) minT = t;
    if (t > maxT) maxT = t;
  }

  const midT = (minT + maxT) / 2;
  let sumPerpA = 0, countA = 0;
  let sumPerpB = 0, countB = 0;

  for (const pr of projections) {
    if (pr.t < midT) {
      sumPerpA += pr.perp;
      countA++;
    } else {
      sumPerpB += pr.perp;
      countB++;
    }
  }

  const avgA = countA > 0 ? sumPerpA / countA : Infinity;
  const avgB = countB > 0 ? sumPerpB / countB : Infinity;

  projections.sort((a, b) => a.t - b.t);
  const tipCandidates = avgA <= avgB ? projections.slice(0, 3) : projections.slice(-3);

  let tipX = 0, tipY = 0;
  for (const c of tipCandidates) {
    tipX += c.pt.x;
    tipY += c.pt.y;
  }

  return {
    x: tipX / tipCandidates.length,
    y: tipY / tipCandidates.length
  };
}

function calculateDartScore(x, y) {
  const dx = x - CENTER;
  const dy = y - CENTER;
  const rRatio = Math.hypot(dx, dy) / BOARD_RADIUS;

  if (rRatio <= 0.037) return { label: 'BULL (50)', score: 50, isDouble: true };
  if (rRatio <= 0.094) return { label: '25', score: 25, isDouble: false };
  if (rRatio > 1.0) return { label: 'FORA (0)', score: 0, isDouble: false };

  let angle = Math.atan2(dy, dx) * (180 / Math.PI) + 90;
  if (angle < 0) angle += 360;

  const sectorIndex = Math.floor(((angle + 9) % 360) / 18);
  const baseNumber = SECTORS[sectorIndex];

  if (rRatio >= 0.582 && rRatio <= 0.629) {
    return { label: `T${baseNumber} (${baseNumber * 3})`, score: baseNumber * 3, isDouble: false };
  }
  if (rRatio >= 0.953 && rRatio <= 1.0) {
    return { label: `D${baseNumber} (${baseNumber * 2})`, score: baseNumber * 2, isDouble: true };
  }
  return { label: `${baseNumber}`, score: baseNumber, isDouble: false };
}

// --- LÓGICA DO PLACAR E ABA CLICÁVEL MOBILE ---

let playerTurnHistory = [[], []];

function toggleScoreHistory(playerIdx) {
  if (window.innerWidth > 768) return;
  const drawer = document.getElementById(playerIdx === 0 ? 'p1Drawer' : 'p2Drawer');
  const arrow = document.getElementById(playerIdx === 0 ? 'p1Chevron' : 'p2Chevron');
  const isOpen = drawer.classList.toggle('open');
  arrow.classList.toggle('open', isOpen);
}

function syncPlayerInputs(playerIdx, field, val) {
  const prefix = playerIdx === 0 ? 'p1' : 'p2';
  if (field === 'name') {
    document.getElementById(`${prefix}NameInput`).value = val;
    document.getElementById(`${prefix}NameInputMob`).value = val;
  } else if (field === 'color') {
    document.getElementById(`${prefix}ColorInput`).value = val;
    document.getElementById(`${prefix}ColorInputMob`).value = val;
  }
  updatePlayerAppearance();
  updateStatus();
}

function loadPlayerAvatar(playerIdx, event) {
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(e) {
    const prefix = playerIdx === 0 ? 'p1' : 'p2';
    ['', 'Mob'].forEach(suffix => {
      const img = document.getElementById(`${prefix}AvatarImg${suffix}`);
      const ph = document.getElementById(`${prefix}AvatarPlaceholder${suffix}`);
      if (img && ph) {
        img.src = e.target.result;
        img.style.display = 'block';
        ph.style.display = 'none';
      }
    });
  };
  reader.readAsDataURL(file);
}

function updatePlayerAppearance() {
  const p1Name = document.getElementById('p1NameInput').value || 'Jogador 1';
  const p2Name = document.getElementById('p2NameInput').value || 'Jogador 2';
  const p1Color = document.getElementById('p1ColorInput').value;
  const p2Color = document.getElementById('p2ColorInput').value;

  document.getElementById('p1NameTop').textContent = p1Name;
  document.getElementById('p2NameTop').textContent = p2Name;

  ['p1NameInput', 'p1NameInputMob'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.color = p1Color;
  });
  ['p2NameInput', 'p2NameInputMob'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.color = p2Color;
  });

  document.querySelectorAll('#p1HistoryPanel .avatar-circle, #p1Drawer .avatar-circle').forEach(el => el.style.borderColor = p1Color);
  document.querySelectorAll('#p2HistoryPanel .avatar-circle, #p2Drawer .avatar-circle').forEach(el => el.style.borderColor = p2Color);

  document.getElementById('p1Score').style.color = p1Color;
  document.getElementById('p2Score').style.color = p2Color;

  document.getElementById('p1Card').style.borderColor = currentPlayer === 0 ? p1Color : 'transparent';
  document.getElementById('p2Card').style.borderColor = currentPlayer === 1 ? p2Color : 'transparent';

  document.getElementById('p1HistoryPanel').style.borderColor = currentPlayer === 0 ? p1Color : 'transparent';
  document.getElementById('p2HistoryPanel').style.borderColor = currentPlayer === 1 ? p2Color : 'transparent';
}

function initGame() {
  gameMode = gameModeEl.value;
  numPlayers = parseInt(playerCountEl.value, 10);
  currentPlayer = 0;
  const startVal = gameMode === 'free' ? 0 : parseInt(gameMode, 10);
  scores = [startVal, startVal];
  turnStartScore = startVal;
  currentTurnDarts = [];
  detectedTips = [];
  registeredCamTips = [];
  lastCandidateTip = null;
  yoloStableCount = 0;
  emptyBoardFrames = 0;
  historyStack = [];
  playerTurnHistory = [[], []];

  const isSingle = numPlayers === 1;
  document.getElementById('p2Block').classList.toggle('hidden-player', isSingle);
  document.getElementById('p2HistoryPanel').classList.toggle('hidden-player', isSingle);

  document.getElementById('p1Drawer').classList.remove('open');
  document.getElementById('p2Drawer').classList.remove('open');
  document.getElementById('p1Chevron').classList.remove('open');
  document.getElementById('p2Chevron').classList.remove('open');

  updateScoreUI();
  updatePlayerAppearance();
  updateStatus();
}

function registerThrow(result) {
  historyStack.push({
    player: currentPlayer,
    scores: [scores[0], scores[1]],
    darts: [...currentTurnDarts],
    tips: detectedTips.map(t => ({ x: t.x, y: t.y })),
    camTips: registeredCamTips.map(t => ({ x: t.x, y: t.y })),
    pHistory: [[...playerTurnHistory[0]], [...playerTurnHistory[1]]]
  });
  btnUndo.disabled = false;

  currentTurnDarts.push(result);

  if (gameMode === 'free') {
    scores[currentPlayer] = scores[currentPlayer] + result.score;
  } else {
    let remaining = scores[currentPlayer] - result.score;
    if (remaining < 0 || remaining === 1 || (remaining === 0 && !result.isDouble)) {
      scores[currentPlayer] = turnStartScore;
      while (currentTurnDarts.length < 3) {
        currentTurnDarts.push({ short: 'BUST', label: 'BUST', score: 0 });
      }
      saveCompletedTurnToHistory(true);
      updateScoreUI();
      updateStatus('BUST! Estourou os pontos.', 'busy');
      return;
    }

    scores[currentPlayer] = remaining;
    if (remaining === 0 && result.isDouble) {
      saveCompletedTurnToHistory(false);
      updateScoreUI();
      const winnerName = document.getElementById(currentPlayer === 0 ? 'p1NameInput' : 'p2NameInput').value;
      updateStatus(`🏆 ${winnerName.toUpperCase()} VENCEU!`, 'ready');
      return;
    }
  }

  updateScoreUI();

  const pName = document.getElementById(currentPlayer === 0 ? 'p1NameInput' : 'p2NameInput')?.value || `Jogador ${currentPlayer + 1}`;
  if (currentTurnDarts.length === 3) {
    saveCompletedTurnToHistory(false);
    updateStatus(`${result.label} • 3 dardos jogados! Retire os dardos do alvo.`, 'busy');
  } else {
    updateStatus(`${result.label} • Vez de ${pName}: Lance o ${currentTurnDarts.length + 1}º dardo`);
  }
}

function saveCompletedTurnToHistory(isBust) {
  const labels = currentTurnDarts.map(d => d.label.split(' ')[0]);
  const totalTurn = isBust ? 0 : currentTurnDarts.reduce((acc, d) => acc + d.score, 0);
  const entryText = `${labels.join(' - ')} = ${isBust ? 'BUST (0)' : totalTurn}`;
  playerTurnHistory[currentPlayer].unshift(entryText);
}

function nextTurn() {
  currentTurnDarts = [];
  detectedTips = [];
  registeredCamTips = [];
  lastCandidateTip = null;
  yoloStableCount = 0;
  emptyBoardFrames = 0;

  if (numPlayers === 2) {
    currentPlayer = currentPlayer === 0 ? 1 : 0;
  }
  turnStartScore = scores[currentPlayer];
  updateScoreUI();
  updatePlayerAppearance();
  updateStatus();
}

function updateScoreUI() {
  document.getElementById('p1Score').textContent = scores[0];
  document.getElementById('p2Score').textContent = scores[1];

  const sum = currentTurnDarts.reduce((acc, d) => acc + d.score, 0);
  document.getElementById('turnSum').textContent = sum;

  for (let p = 0; p < 2; p++) {
    const prefix = p === 0 ? 'p1' : 'p2';
    for (let i = 0; i < 3; i++) {
      const slot = document.getElementById(`${prefix}Dart${i + 1}`);
      if (slot) {
        slot.textContent = (currentPlayer === p && currentTurnDarts[i])
          ? `Dardo ${i + 1}: ${currentTurnDarts[i].label}`
          : `Dardo ${i + 1}: --`;
      }
    }

    const sumEl = document.getElementById(`${prefix}TurnSum`);
    if (sumEl) {
      sumEl.textContent = currentPlayer === p ? sum : 0;
    }

    const list = playerTurnHistory[p];
    const htmlHist = list.length === 0
      ? '<div class="history-empty">Histórico de lançamentos</div>'
      : list.map((item, idx) => `<div class="history-item"><span>R${list.length - idx}:</span><span>${item}</span></div>`).join('');

    const histDesk = document.getElementById(`${prefix}HistoryList`);
    const histMob = document.getElementById(`${prefix}HistoryListMob`);
    if (histDesk) histDesk.innerHTML = htmlHist;
    if (histMob) histMob.innerHTML = htmlHist;
  }

  updatePlayerAppearance();
}

btnUndo.addEventListener('click', () => {
  if (historyStack.length === 0) return;
  const last = historyStack.pop();
  currentPlayer = last.player;
  scores = last.scores;
  currentTurnDarts = last.darts;
  detectedTips = last.tips.map(t => ({ x: t.x, y: t.y }));
  registeredCamTips = (last.camTips || []).map(t => ({ x: t.x, y: t.y }));
  playerTurnHistory = last.pHistory;
  lastCandidateTip = null;
  yoloStableCount = 0;
  btnUndo.disabled = historyStack.length === 0;
  updateScoreUI();
  updateStatus('Último dardo desfeito.');
});

btnNewGame.addEventListener('click', initGame);

btnReset.addEventListener('click', () => {
  points = [];
  autoCalibStableFrames = 0;
  lastCalibCenter = null;
  needsHomographyUpdate = false;
  try { localStorage.removeItem(CALIB_STORAGE_KEY); } catch (e) {}

  if (perspectiveMatrix) {
    perspectiveMatrix.delete();
    perspectiveMatrix = null;
  }
  if (baseGrayMat) {
    baseGrayMat.delete();
    baseGrayMat = null;
  }
  detectedTips = [];
  registeredCamTips = [];
  lastCandidateTip = null;
  yoloStableCount = 0;
  btnBase.disabled = true;
  btnDetect.disabled = true;
  ctxWarp.clearRect(0, 0, WARP_SIZE, WARP_SIZE);

  setMobileCanvasView('cam');
  updateCameraStatus();
  updateStatus();
});

let selectedMultiplier = 1;

function buildKeypad() {
  const grid = document.getElementById('numberGrid');
  if (!grid) return;
  grid.innerHTML = '';
  for (let n = 1; n <= 20; n++) {
    const btn = document.createElement('button');
    btn.className = 'num-btn';
    btn.textContent = n;
    btn.onclick = () => manualHit(n, selectedMultiplier);
    grid.appendChild(btn);
  }
}

function setMultiplier(mult) {
  selectedMultiplier = mult;
  document.getElementById('modSingle').classList.toggle('active', mult === 1);
  document.getElementById('modDouble').classList.toggle('active', mult === 2);
  document.getElementById('modTriple').classList.toggle('active', mult === 3);
}

function manualHit(baseNum, mult) {
  if (currentTurnDarts.length >= 3) return;

  let result;
  if (baseNum === 0) {
    result = { label: 'FORA (0)', score: 0, isDouble: false };
  } else if (baseNum === 25 && mult === 1) {
    result = { label: '25', score: 25, isDouble: false };
  } else if (baseNum === 25 && mult === 2) {
    result = { label: 'BULL (50)', score: 50, isDouble: true };
  } else if (mult === 3) {
    result = { label: `T${baseNum} (${baseNum * 3})`, score: baseNum * 3, isDouble: false };
  } else if (mult === 2) {
    result = { label: `D${baseNum} (${baseNum * 2})`, score: baseNum * 2, isDouble: true };
  } else {
    result = { label: `${baseNum}`, score: baseNum, isDouble: false };
  }

  registerThrow(result);
  setMultiplier(1);

  if (currentTurnDarts.length === 3 && scores[currentPlayer] !== 0) {
    setTimeout(() => {
      if (currentTurnDarts.length === 3) {
        nextTurn();
      }
    }, 1200);
  }
}

// =========================================================
// MOTOR DE IA YOLOv8n-pose (KEYPOINT DETECTION 416x416)
// =========================================================

const YOLO_SIZE = 416;
const aiCanvas = document.createElement('canvas');
aiCanvas.width = YOLO_SIZE;
aiCanvas.height = YOLO_SIZE;
const aiCtx = aiCanvas.getContext('2d', { willReadFrequently: true });

async function initYoloModel() {
  if (typeof ort === 'undefined' || yoloSession) return;
  try {
    lastAiDiagnostic = 'Carregando IA Pose (416x416)...';
    updateCameraStatusText(lastAiDiagnostic, 'busy');
    ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/';
    ort.env.wasm.numThreads = 1;

    try {
      yoloSession = await ort.InferenceSession.create('./best.onnx', {
        executionProviders: ['webgl', 'wasm']
      });
    } catch (gpuErr) {
      yoloSession = await ort.InferenceSession.create('./best.onnx', {
        executionProviders: ['wasm']
      });
    }

    lastAiDiagnostic = points.length === 4
      ? 'IA Pose Ativa! Pode lançar os dardos.'
      : 'Buscando bordas do alvo automaticamente...';
    updateCameraStatusText(lastAiDiagnostic, 'ready');
    scheduleNextYoloFrame();
  } catch (err) {
    lastAiDiagnostic = 'Erro IA: ' + err.message;
    updateCameraStatusText(lastAiDiagnostic, 'busy');
  }
}

function scheduleNextYoloFrame() {
  setTimeout(async () => {
    await runYoloFrame();
    scheduleNextYoloFrame();
  }, 260);
}

function updateCameraStatusText(msg, type) {
  if (!camStatusEl) return;
  camStatusEl.textContent = msg;
  camStatusEl.className = `status-badge ${type}`;
}

function isCameraMoving() {
  motionCtx.drawImage(canvasCam, 0, 0, 48, 48);
  const frame = motionCtx.getImageData(0, 0, 48, 48).data;
  if (!prevMotionFrame) {
    prevMotionFrame = new Uint8ClampedArray(frame);
    return false;
  }

  let diffSum = 0;
  for (let i = 0; i < frame.length; i += 16) {
    diffSum += Math.abs(frame[i] - prevMotionFrame[i]);
  }
  prevMotionFrame.set(frame);

  return (diffSum / (frame.length / 16)) > 11;
}

function getBoardCropRect() {
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const span = Math.max(maxX - minX, maxY - minY) * 1.38;

  const size = Math.min(Math.max(span, 200), Math.min(canvasCam.width, canvasCam.height));
  const sx = Math.max(0, Math.min(canvasCam.width - size, cx - size / 2));
  const sy = Math.max(0, Math.min(canvasCam.height - size, cy - size / 2));

  return { sx, sy, size };
}

async function runYoloFrame() {
  if (!yoloSession || yoloRunning || !cameraReady || video.readyState < 2) return;
  if (canvasCam.width === 0 || canvasCam.height === 0) return;
  if (autoDetectToggle && !autoDetectToggle.checked) return;
  if (points.length < 4 || !perspectiveMatrix || !cvReady || draggingPointIndex !== -1) return;

  if (isCameraMoving()) {
    yoloStableCount = 0;
    lastCandidateTip = null;
    updateCameraStatusText('Movimento na frente do alvo...', 'busy');
    return;
  }

  yoloRunning = true;
  try {
    const { sx, sy, size } = getBoardCropRect();

    aiCtx.drawImage(canvasCam, sx, sy, size, size, 0, 0, YOLO_SIZE, YOLO_SIZE);
    const imgData = aiCtx.getImageData(0, 0, YOLO_SIZE, YOLO_SIZE).data;

    const float32Data = new Float32Array(3 * YOLO_SIZE * YOLO_SIZE);
    const area = YOLO_SIZE * YOLO_SIZE;
    for (let i = 0; i < area; i++) {
      const idx = i * 4;
      float32Data[i] = imgData[idx] * 0.00392156862;
      float32Data[i + area] = imgData[idx + 1] * 0.00392156862;
      float32Data[i + area * 2] = imgData[idx + 2] * 0.00392156862;
    }

    const inputTensor = new ort.Tensor('float32', float32Data, [1, 3, YOLO_SIZE, YOLO_SIZE]);
    const feeds = {};
    feeds[yoloSession.inputNames[0]] = inputTensor;

    const results = await yoloSession.run(feeds);
    const outTensor = results[yoloSession.outputNames[0]];
    const tipDetections = parseYoloPoseTips(outTensor.data, outTensor.dims, sx, sy, size, 0.42);

    processPoseDetections(tipDetections);
  } catch (e) {
    console.error('Erro IA Pose:', e);
  } finally {
    yoloRunning = false;
  }
}

function parseYoloPoseTips(data, dims, sx, sy, cropSize, confThresh) {
  const scale = cropSize / YOLO_SIZE;
  const tips = [];

  const isChannelsFirst = dims[1] < dims[2];
  const numChannels = isChannelsFirst ? dims[1] : dims[2];
  const numBoxes = isChannelsFirst ? dims[2] : dims[1];
  const hasKeypoints = numChannels >= 7;

  for (let i = 0; i < numBoxes; i++) {
    const conf = isChannelsFirst
      ? data[4 * numBoxes + i]
      : data[i * numChannels + 4];

    if (conf < confThresh) continue;

    let rawX, rawY;
    if (hasKeypoints) {
      rawX = isChannelsFirst ? data[5 * numBoxes + i] : data[i * numChannels + 5];
      rawY = isChannelsFirst ? data[6 * numBoxes + i] : data[i * numChannels + 6];
    } else {
      const boxCx = isChannelsFirst ? data[i] : data[i * numChannels];
      const boxCy = isChannelsFirst ? data[numBoxes + i] : data[i * numChannels + 1];
      const boxH = isChannelsFirst ? data[3 * numBoxes + i] : data[i * numChannels + 3];
      rawX = boxCx;
      rawY = boxCy + boxH * 0.35;
    }

    if (rawX <= 1.5 && rawY <= 1.5) {
      rawX *= YOLO_SIZE;
      rawY *= YOLO_SIZE;
    }

    const cx = sx + rawX * scale;
    const cy = sy + rawY * scale;

    const dup = tips.find(d => Math.hypot(d.x - cx, d.y - cy) < 20);
    if (!dup) {
      tips.push({ x: cx, y: cy, conf });
    } else if (conf > dup.conf) {
      dup.x = cx;
      dup.y = cy;
      dup.conf = conf;
    }
  }

  return tips;
}

function processPoseDetections(tipCandidates) {
  const bestConf = tipCandidates.length > 0 ? Math.round(Math.max(...tipCandidates.map(d => d.conf)) * 100) : 0;
  lastAiDiagnostic = `IA Pose • Dardos: ${tipCandidates.length} ${bestConf ? `(${bestConf}%)` : ''}`;
  updateCameraStatusText(lastAiDiagnostic, 'ready');

  if (tipCandidates.length === 0 && currentTurnDarts.length > 0) {
    emptyBoardFrames++;
    yoloStableCount = 0;
    lastCandidateTip = null;
    if (emptyBoardFrames >= 5) {
      emptyBoardFrames = 0;
      nextTurn();
    }
    return;
  } else {
    emptyBoardFrames = 0;
  }

  if (tipCandidates.length > currentTurnDarts.length && currentTurnDarts.length < 3) {
    const unmatched = tipCandidates.filter(cand =>
      !registeredCamTips.some(reg => Math.hypot(reg.x - cand.x, reg.y - cand.y) < 24)
    );

    if (unmatched.length > 0) {
      const topTip = unmatched.sort((a, b) => b.conf - a.conf)[0];

      if (lastCandidateTip && Math.hypot(lastCandidateTip.x - topTip.x, lastCandidateTip.y - topTip.y) <= 10) {
        yoloStableCount++;
      } else {
        lastCandidateTip = { x: topTip.x, y: topTip.y };
        yoloStableCount = 1;
      }

      if (yoloStableCount >= 2) {
        yoloStableCount = 0;
        lastCandidateTip = null;

        const warpedPt = transformPointWithHomography(topTip.x, topTip.y);
        if (warpedPt) {
          registeredCamTips.push({ x: topTip.x, y: topTip.y });
          const result = calculateDartScore(warpedPt.x, warpedPt.y);
          registerThrow(result);
          detectedTips.push(warpedPt);
          setMobileCanvasView('warp');
        }
      }
    }
  } else {
    yoloStableCount = 0;
    lastCandidateTip = null;
  }
}

function transformPointWithHomography(x, y) {
  if (!perspectiveMatrix) return null;
  let srcPt = null;
  let dstPt = null;
  try {
    srcPt = cv.matFromArray(1, 1, cv.CV_32FC2, [x, y]);
    dstPt = new cv.Mat();
    cv.perspectiveTransform(srcPt, dstPt, perspectiveMatrix);
    return { x: dstPt.data32F[0], y: dstPt.data32F[1] };
  } catch (e) {
    return null;
  } finally {
    if (srcPt) srcPt.delete();
    if (dstPt) dstPt.delete();
  }
}
