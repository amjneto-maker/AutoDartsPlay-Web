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
const sensitivitySlider = document.getElementById('sensitivitySlider');

let cameraReady = false;
let cameraErrorMsg = '';
let loopStarted = false;
let points = [];
let perspectiveMatrix = null;
let cameraZoom = 1.0;

// Canvas reduzido (180px) para auto-calibração
const calibCanvas = document.createElement('canvas');
const calibCtx = calibCanvas.getContext('2d', { willReadFrequently: true });

// Canvas de referência do fundo limpo (sempre o alvo VAZIO!)
const emptyBoardCanvas = document.createElement('canvas');
emptyBoardCanvas.width = 500;
emptyBoardCanvas.height = 500;
const emptyBoardCtx = emptyBoardCanvas.getContext('2d', { willReadFrequently: true });
let emptyBoardPixels = null;

// Canvas do frame atual retificado
const currBoardCanvas = document.createElement('canvas');
currBoardCanvas.width = 500;
currBoardCanvas.height = 500;
const currBoardCtx = currBoardCanvas.getContext('2d', { willReadFrequently: true });

// Controle de estado e estabilidade dos dardos
let detectorRunning = false;
let lastCandidateTip = null;
let stableCycleCount = 0;
let emptyCycleCount = 0;
let lastDiagnostic = 'Calibre os 4 pontos da borda do alvo';

const CALIB_STORAGE_KEY = 'darts_calibration_points_v14';

// =========================================================
// BOTÃO DESFAZER PONTO DE CALIBRAÇÃO
// =========================================================
let btnUndoPoint = null;

function ensureUndoPointButton() {
  if (btnUndoPoint || !btnReset || !btnReset.parentNode) return;
  btnUndoPoint = document.createElement('button');
  btnUndoPoint.type = 'button';
  btnUndoPoint.id = 'btnUndoPoint';
  btnUndoPoint.className = btnReset.className;
  btnUndoPoint.style.backgroundColor = '#f59e0b';
  btnUndoPoint.style.color = '#111827';
  btnUndoPoint.style.fontWeight = 'bold';
  btnUndoPoint.textContent = 'Desfazer Ponto';
  btnUndoPoint.disabled = points.length === 0;

  btnUndoPoint.addEventListener('click', () => {
    if (points.length === 0) return;
    points.pop();
    homographyH = null;
    invHomographyH = null;
    perspectiveMatrix = null;
    emptyBoardPixels = null;
    detectedTips = [];
    lastCandidateTip = null;
    stableCycleCount = 0;
    if (btnBase) btnBase.disabled = points.length < 4;
    if (btnDetect) btnDetect.disabled = points.length < 4;
    ctxWarp.clearRect(0, 0, WARP_SIZE, WARP_SIZE);
    updateUndoPointButton();
    updateCameraStatus();
  });

  btnReset.parentNode.insertBefore(btnUndoPoint, btnReset.nextSibling);
}

function updateUndoPointButton() {
  if (!btnUndoPoint) ensureUndoPointButton();
  if (btnUndoPoint) {
    btnUndoPoint.disabled = points.length === 0;
  }
}

function saveCalibrationToStorage() {
  if (points.length === 4) {
    try {
      localStorage.setItem(CALIB_STORAGE_KEY, JSON.stringify({
        points,
        zoom: cameraZoom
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
      if (btnDetect) btnDetect.disabled = false;
      computeHomographyPureJS();
      updateUndoPointButton();
      updateCameraStatus();
    }
  } catch (e) {}
}

async function setCameraZoom(val) {
  cameraZoom = parseFloat(val);
  const label = document.getElementById('zoomLabel');
  if (label) label.textContent = cameraZoom.toFixed(1) + 'x';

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

let detectedTips = [];
let registeredCamTips = [];

// Detector leve de movimento (32x32)
const motionCanvas = document.createElement('canvas');
motionCanvas.width = 32;
motionCanvas.height = 32;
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
let gameFinished = false;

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
  try {
    ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13'].forEach(v => {
      localStorage.removeItem('darts_calibration_points_' + v);
    });
  } catch (e) {}

  ensureUndoPointButton();
  startCamera();
  initGame();
  buildKeypad();
  updatePlayerAppearance();
  loadCalibrationFromStorage();
  startDetectionLoop();
});


function getSensitivityConfig() {
  const val = sensitivitySlider ? parseInt(sensitivitySlider.value, 10) : 55;
  const norm = Math.max(0, Math.min(1, (val - 10) / 90));
  // Limiar mais conservador: reduz ruído do sensor e variações de iluminação.
  const diffThresh = Math.round(74 - norm * 26);
  return { val, diffThresh };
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
    const names = ['1: Topo (20)', '2: Direita (6)', '3: Baixo (3)', '4: Esquerda (11)'];
    camStatusEl.textContent = `Toque em ${names[points.length]} (${points.length}/4)`;
    camStatusEl.className = 'status-badge busy';
    return;
  }
  if (!emptyBoardPixels) {
    camStatusEl.textContent = 'Calibrado! Clique em "Salvar Fundo Limpo"';
    camStatusEl.className = 'status-badge busy';
    return;
  }
  camStatusEl.textContent = lastDiagnostic;
  camStatusEl.className = 'status-badge ready';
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
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } },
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

// =========================================================
// HOMOGRAFIA 100% JAVASCRIPT PURO
// =========================================================

let homographyH = null;
let invHomographyH = null;

function solveLinearSystem8(A, b) {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[maxRow][col])) {
        maxRow = row;
      }
    }
    [M[col], M[maxRow]] = [M[maxRow], M[col]];
    if (Math.abs(M[col][col]) < 1e-10) return null;

    for (let row = col + 1; row < n; row++) {
      const factor = M[row][col] / M[col][col];
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let j = i + 1; j < n; j++) {
      sum -= M[i][j] * x[j];
    }
    x[i] = sum / M[i][i];
  }
  return [...x, 1];
}

function buildHomographyMatrix(srcPts, dstPts) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const sx = srcPts[i].x, sy = srcPts[i].y;
    const dx = dstPts[i].x, dy = dstPts[i].y;
    A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
    b.push(dx);
    A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
    b.push(dy);
  }
  return solveLinearSystem8(A, b);
}

function applyHomography(H, x, y) {
  if (!H) return null;
  const denom = H[6] * x + H[7] * y + H[8];
  if (Math.abs(denom) < 1e-8) return null;
  return {
    x: (H[0] * x + H[1] * y + H[2]) / denom,
    y: (H[3] * x + H[4] * y + H[5]) / denom
  };
}

function computeHomographyPureJS() {
  if (points.length !== 4) {
    homographyH = null;
    invHomographyH = null;
    return;
  }

  const dstPts = [
    { x: CENTER, y: CENTER - BOARD_RADIUS },
    { x: CENTER + BOARD_RADIUS, y: CENTER },
    { x: CENTER, y: CENTER + BOARD_RADIUS },
    { x: CENTER - BOARD_RADIUS, y: CENTER }
  ];

  homographyH = buildHomographyMatrix(points, dstPts);
  invHomographyH = buildHomographyMatrix(dstPts, points);
  perspectiveMatrix = homographyH;
}

function drawWarpedToContext(targetCtx) {
  targetCtx.fillStyle = '#0f172a';
  targetCtx.fillRect(0, 0, WARP_SIZE, WARP_SIZE);

  const cornersDst = [
    { x: 0, y: 0 },
    { x: WARP_SIZE, y: 0 },
    { x: WARP_SIZE, y: WARP_SIZE },
    { x: 0, y: WARP_SIZE }
  ];
  const centerDst = { x: CENTER, y: CENTER };

  const cornersSrc = cornersDst.map(pt => applyHomography(invHomographyH, pt.x, pt.y) || { x: 0, y: 0 });
  const centerSrc = applyHomography(invHomographyH, CENTER, CENTER) || {
    x: (points[0].x + points[1].x + points[2].x + points[3].x) / 4,
    y: (points[0].y + points[1].y + points[2].y + points[3].y) / 4
  };

  const vsw = video.videoWidth / cameraZoom;
  const vsh = video.videoHeight / cameraZoom;
  const vsx = (video.videoWidth - vsw) / 2;
  const vsy = (video.videoHeight - vsh) / 2;
  const scaleX = vsw / canvasCam.width;
  const scaleY = vsh / canvasCam.height;

  const mapToVideo = (pt) => ({
    x: vsx + pt.x * scaleX,
    y: vsy + pt.y * scaleY
  });

  const vCornersSrc = cornersSrc.map(mapToVideo);
  const vCenterSrc = mapToVideo(centerSrc);

  const midDst = [
    { x: CENTER, y: 0 },
    { x: WARP_SIZE, y: CENTER },
    { x: CENTER, y: WARP_SIZE },
    { x: 0, y: CENTER }
  ];
  const vMidSrc = midDst.map(pt => mapToVideo(applyHomography(invHomographyH, pt.x, pt.y) || centerSrc));

  const ringDst = [
    cornersDst[0], midDst[0], cornersDst[1], midDst[1],
    cornersDst[2], midDst[2], cornersDst[3], midDst[3]
  ];
  const ringSrc = [
    vCornersSrc[0], vMidSrc[0], vCornersSrc[1], vMidSrc[1],
    vCornersSrc[2], vMidSrc[2], vCornersSrc[3], vMidSrc[3]
  ];

  for (let i = 0; i < 8; i++) {
    const next = (i + 1) % 8;
    drawTexturedTriangle(
      targetCtx, video,
      ringSrc[i], ringSrc[next], vCenterSrc,
      ringDst[i], ringDst[next], centerDst
    );
  }
}

function renderWarpedBoardCanvas2D() {
  if (!homographyH || points.length !== 4 || canvasCam.width === 0) return;
  drawWarpedToContext(ctxWarp);
  drawOverlayGrid();
}

function drawTexturedTriangle(ctx, img, s0, s1, s2, d0, d1, d2) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(d0.x, d0.y);
  ctx.lineTo(d1.x, d1.y);
  ctx.lineTo(d2.x, d2.y);
  ctx.closePath();
  ctx.clip();

  const denom = (s0.x - s2.x) * (s1.y - s2.y) - (s1.x - s2.x) * (s0.y - s2.y);
  if (Math.abs(denom) > 1e-5) {
    const m11 = ((d0.x - d2.x) * (s1.y - s2.y) - (d1.x - d2.x) * (s0.y - s2.y)) / denom;
    const m12 = ((d1.x - d2.x) * (s0.x - s2.x) - (d0.x - d2.x) * (s1.x - s2.x)) / denom;
    const m21 = ((d0.y - d2.y) * (s1.y - s2.y) - (d1.y - d2.y) * (s0.y - s2.y)) / denom;
    const m22 = ((d1.y - d2.y) * (s0.x - s2.x) - (d0.y - d2.y) * (s1.x - s2.x)) / denom;
    const dx = d2.x - m11 * s2.x - m12 * s2.y;
    const dy = d2.y - m21 * s2.x - m22 * s2.y;

    ctx.transform(m11, m21, m12, m22, dx, dy);
    ctx.drawImage(img, 0, 0);
  }
  ctx.restore();
}

// =========================================================
// AUTO-CALIBRAÇÃO SEM DEFORMAR (ELIPSE REGULAR ALINHADA)
// =========================================================

function isRedOrGreenRingPixel(r, g, b) {
  const isRed = r > 95 && r > g * 1.45 && r > b * 1.45;
  const isGreen = g > 80 && g > r * 1.25 && g > b * 1.25;
  return isRed || isGreen;
}

function tryAutoCalibrateDoubleRing() {
  if (points.length > 0 || canvasCam.width === 0 || canvasCam.height === 0) return;
  if (autoDetectToggle && !autoDetectToggle.checked) return;

  const w = 180;
  const scale = canvasCam.width / w;
  const h = Math.round(canvasCam.height / scale);
  calibCanvas.width = w;
  calibCanvas.height = h;
  calibCtx.drawImage(canvasCam, 0, 0, w, h);

  const img = calibCtx.getImageData(0, 0, w, h).data;

  let minX = w, maxX = 0, minY = h, maxY = 0, ringCount = 0;
  for (let y = 6; y < h - 6; y += 2) {
    for (let x = 6; x < w - 6; x += 2) {
      const idx = (y * w + x) * 4;
      if (isRedOrGreenRingPixel(img[idx], img[idx + 1], img[idx + 2])) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        ringCount++;
      }
    }
  }

  if (ringCount < 45) return;

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (spanX < w * 0.35 || spanY < h * 0.35) return;

  const cx = ((minX + maxX) / 2) * scale;
  const cy = ((minY + maxY) / 2) * scale;
  const rx = (spanX / 2) * scale;
  const ry = (spanY / 2) * scale;

  points = [
    { x: cx, y: cy - ry },
    { x: cx + rx, y: cy },
    { x: cx, y: cy + ry },
    { x: cx - rx, y: cy }
  ];

  computeHomographyPureJS();
  if (btnBase) btnBase.disabled = false;
  if (btnDetect) btnDetect.disabled = false;
  updateUndoPointButton();
  saveCalibrationToStorage();
  updateCameraStatus();
}

// =========================================================
// TOQUE E ARRASTO NAS BOLINHAS (COM MIRA DE PRECISÃO)
// =========================================================

let draggingPointIndex = -1;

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
    updateUndoPointButton();
    if (points.length === 4) {
      computeHomographyPureJS();
      if (btnBase) btnBase.disabled = false;
      if (btnDetect) btnDetect.disabled = false;
      saveCalibrationToStorage();
    }
    updateCameraStatus();
  }
});

canvasCam.addEventListener('pointermove', (e) => {
  if (draggingPointIndex === -1) return;
  e.preventDefault();
  const pos = getCanvasCoordinates(e);
  points[draggingPointIndex] = {
    x: pos.x,
    y: Math.max(0, pos.y - 24)
  };
  if (points.length === 4) {
    computeHomographyPureJS();
  }
});

function finishDraggingPoint() {
  if (draggingPointIndex !== -1) {
    draggingPointIndex = -1;
    computeHomographyPureJS();
    saveCalibrationToStorage();
  }
}

window.addEventListener('pointerup', finishDraggingPoint);
window.addEventListener('pointercancel', finishDraggingPoint);

function drawCalibrationPointsWithCrosshair() {
  if (points.length === 4) {
    ctxCam.beginPath();
    ctxCam.moveTo(points[0].x, points[0].y);
    ctxCam.lineTo(points[1].x, points[1].y);
    ctxCam.lineTo(points[2].x, points[2].y);
    ctxCam.lineTo(points[3].x, points[3].y);
    ctxCam.closePath();
    ctxCam.strokeStyle = 'rgba(34, 197, 94, 0.85)';
    ctxCam.lineWidth = 2;
    ctxCam.stroke();
  }

  points.forEach((pt, idx) => {
    const isDragging = draggingPointIndex === idx;
    const r = isDragging ? 22 : 15;

    ctxCam.beginPath();
    ctxCam.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctxCam.fillStyle = isDragging ? 'rgba(250, 204, 21, 0.45)' : 'rgba(239, 68, 68, 0.65)';
    ctxCam.fill();
    ctxCam.lineWidth = 2;
    ctxCam.strokeStyle = '#ffffff';
    ctxCam.stroke();

    ctxCam.beginPath();
    ctxCam.moveTo(pt.x - 7, pt.y);
    ctxCam.lineTo(pt.x + 7, pt.y);
    ctxCam.moveTo(pt.x, pt.y - 7);
    ctxCam.lineTo(pt.x, pt.y + 7);
    ctxCam.strokeStyle = '#ffffff';
    ctxCam.lineWidth = 1.5;
    ctxCam.stroke();

    ctxCam.fillStyle = '#ffffff';
    ctxCam.font = 'bold 11px sans-serif';
    ctxCam.textAlign = 'left';
    ctxCam.textBaseline = 'bottom';
    ctxCam.fillText(idx + 1, pt.x + r - 2, pt.y - 2);
  });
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

    drawCalibrationPointsWithCrosshair();
  }

  frameSkip++;

  if (points.length === 0 && video.readyState >= 2 && draggingPointIndex === -1 && frameSkip % 25 === 0) {
    tryAutoCalibrateDoubleRing();
  }

  if (homographyH && points.length === 4 && video.readyState >= 2 && frameSkip % 6 === 0) {
    renderWarpedBoardCanvas2D();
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

function captureEmptyBoardReference() {
  if (!homographyH || points.length !== 4) return;
  drawWarpedToContext(emptyBoardCtx);
  emptyBoardPixels = emptyBoardCtx.getImageData(0, 0, WARP_SIZE, WARP_SIZE).data;
  lastDiagnostic = 'Fundo limpo salvo! Lance os dardos.';
}

btnBase.addEventListener('click', () => {
  if (points.length !== 4) return;
  computeHomographyPureJS();
  captureEmptyBoardReference();

  detectedTips = [];
  registeredCamTips = [];
  lastCandidateTip = null;
  stableCycleCount = 0;
  emptyCycleCount = 0;
  btnDetect.disabled = false;
  saveCalibrationToStorage();

  renderWarpedBoardCanvas2D();
  setMobileCanvasView('warp');
  updateCameraStatus();
  updateStatus();
});

btnDetect.addEventListener('click', () => {
  if (points.length !== 4) return;
  runDartDetectionCycle(true);
});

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
  stableCycleCount = 0;
  emptyCycleCount = 0;
  historyStack = [];
  gameFinished = false;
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
  if (gameFinished || currentTurnDarts.length >= 3) return;

  historyStack.push({
    player: currentPlayer,
    scores: [scores[0], scores[1]],
    darts: [...currentTurnDarts],
    tips: detectedTips.map(t => ({ x: t.x, y: t.y })),
    camTips: registeredCamTips.map(t => ({ x: t.x, y: t.y })),
    pHistory: [[...playerTurnHistory[0]], [...playerTurnHistory[1]]],
    gameFinished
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
      gameFinished = true;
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
  if (gameFinished) return;
  currentTurnDarts = [];
  detectedTips = [];
  registeredCamTips = [];
  lastCandidateTip = null;
  stableCycleCount = 0;
  emptyCycleCount = 0;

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
  gameFinished = Boolean(last.gameFinished);
  lastCandidateTip = null;
  stableCycleCount = 0;
  btnUndo.disabled = historyStack.length === 0;
  updateScoreUI();
  updateStatus('Último dardo desfeito.');
});

btnNewGame.addEventListener('click', initGame);

btnReset.addEventListener('click', () => {
  points = [];
  homographyH = null;
  invHomographyH = null;
  perspectiveMatrix = null;
  emptyBoardPixels = null;
  try { localStorage.removeItem(CALIB_STORAGE_KEY); } catch (e) {}

  detectedTips = [];
  registeredCamTips = [];
  lastCandidateTip = null;
  stableCycleCount = 0;
  btnBase.disabled = true;
  btnDetect.disabled = true;
  ctxWarp.clearRect(0, 0, WARP_SIZE, WARP_SIZE);

  updateUndoPointButton();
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
// MOTOR DE DETECÇÃO RÁPIDO COM REMOÇÃO DE SOMBRA E RESET LIMPO
// =========================================================

function startDetectionLoop() {
  setInterval(() => {
    runDartDetectionCycle(false);
  }, 180);
}

function updateCameraStatusText(msg, type) {
  if (!camStatusEl) return;
  camStatusEl.textContent = msg;
  camStatusEl.className = `status-badge ${type}`;
}

function isCameraMoving() {
  motionCtx.drawImage(canvasCam, 0, 0, 32, 32);
  const frame = motionCtx.getImageData(0, 0, 32, 32).data;
  if (!prevMotionFrame) {
    prevMotionFrame = new Uint8ClampedArray(frame);
    return false;
  }

  let diffSum = 0;
  for (let i = 0; i < frame.length; i += 16) {
    diffSum += Math.abs(frame[i] - prevMotionFrame[i]);
  }
  prevMotionFrame.set(frame);

  return (diffSum / (frame.length / 16)) > 24;
}

// Detecta mudanças persistentes e com formato alongado, reduzindo falsos dardos
// causados por ruído do sensor, textura do sisal e pequenas mudanças de luz.
function findDartClustersAgainstEmptyBoard() {
  if (!emptyBoardPixels) return [];
  const { diffThresh } = getSensitivityConfig();
  const currData = currBoardCtx.getImageData(0, 0, WARP_SIZE, WARP_SIZE).data;

  const maxAllowedR = BOARD_RADIUS + 16;
  const step = 4;
  const gridW = Math.floor(WARP_SIZE / step);
  const activePts = [];

  for (let gy = 5; gy < gridW - 5; gy++) {
    const y = gy * step;
    for (let gx = 5; gx < gridW - 5; gx++) {
      const x = gx * step;
      if (Math.hypot(x - CENTER, y - CENTER) > maxAllowedR) continue;

      const idx = (y * WARP_SIZE + x) * 4;
      const r0 = emptyBoardPixels[idx], g0 = emptyBoardPixels[idx + 1], b0 = emptyBoardPixels[idx + 2];
      const r1 = currData[idx], g1 = currData[idx + 1], b1 = currData[idx + 2];
      const avgDiff = (Math.abs(r1-r0) + Math.abs(g1-g0) + Math.abs(b1-b0)) / 3;
      if (avgDiff <= diffThresh) continue;

      const lum0 = Math.max(1, r0 + g0 + b0);
      const lum1 = Math.max(1, r1 + g1 + b1);
      const chromaShift = (
        Math.abs((r1/lum1) - (r0/lum0)) +
        Math.abs((g1/lum1) - (g0/lum0)) +
        Math.abs((b1/lum1) - (b0/lum0))
      ) * 255;

      // Evita aceitar pequenas oscilações cromáticas ou sombras suaves.
      if (chromaShift > 24 || avgDiff > diffThresh + 30) {
        activePts.push({ x, y, gx, gy });
      }
    }
  }

  if (activePts.length < 7) return [];

  // Agrupamento espacial por células: evita a comparação O(n²) que atrasava a remoção.
  const buckets = new Map();
  for (let i = 0; i < activePts.length; i++) {
    const key = `${activePts[i].gx},${activePts[i].gy}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(i);
  }

  const visited = new Uint8Array(activePts.length);
  const allFoundTips = [];
  for (let i = 0; i < activePts.length; i++) {
    if (visited[i]) continue;
    const queue = [i];
    const cluster = [];
    visited[i] = 1;

    for (let q = 0; q < queue.length; q++) {
      const idx = queue[q];
      const point = activePts[idx];
      cluster.push(point);
      for (let oy = -3; oy <= 3; oy++) {
        for (let ox = -3; ox <= 3; ox++) {
          const neighbors = buckets.get(`${point.gx + ox},${point.gy + oy}`);
          if (!neighbors) continue;
          for (const ni of neighbors) {
            if (visited[ni]) continue;
            const other = activePts[ni];
            if (Math.hypot(other.x - point.x, other.y - point.y) <= 10) {
              visited[ni] = 1;
              queue.push(ni);
            }
          }
        }
      }
    }

    if (cluster.length < 7 || cluster.length > 250) continue;
    const tip = extractPreciseTipFromCluster(cluster);
    if (tip) allFoundTips.push(tip);
  }
  return allFoundTips;
}

function extractPreciseTipFromCluster(cluster) {
  let cx = 0, cy = 0;
  for (const p of cluster) {
    cx += p.x;
    cy += p.y;
  }
  cx /= cluster.length;
  cy /= cluster.length;

  let sxx = 0, syy = 0, sxy = 0;
  for (const p of cluster) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  const trace = sxx + syy;
  const spread = Math.sqrt(Math.max(0, (sxx - syy) ** 2 + 4 * sxy * sxy));
  const major = (trace + spread) / 2;
  const minor = Math.max(1, (trace - spread) / 2);
  const elongation = major / minor;
  if (elongation < 2.0 || Math.sqrt(major / cluster.length) < 5) return null;

  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const vx = Math.cos(angle);
  const vy = Math.sin(angle);

  let minT = Infinity, maxT = -Infinity;
  const proj = cluster.map(p => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const t = dx * vx + dy * vy;
    const perp = Math.abs(dx * -vy + dy * vx);
    if (t < minT) minT = t;
    if (t > maxT) maxT = t;
    return { t, perp, p };
  });

  const midT = (minT + maxT) / 2;
  let widthA = 0, countA = 0;
  let widthB = 0, countB = 0;

  for (const item of proj) {
    if (item.t < midT) {
      widthA += item.perp;
      countA++;
    } else {
      widthB += item.perp;
      countB++;
    }
  }

  const avgWidthA = countA > 0 ? widthA / countA : Infinity;
  const avgWidthB = countB > 0 ? widthB / countB : Infinity;

  proj.sort((a, b) => a.t - b.t);
  const tipSide = avgWidthA <= avgWidthB ? proj.slice(0, 2) : proj.slice(-2);

  let tx = 0, ty = 0;
  for (const item of tipSide) {
    tx += item.p.x;
    ty += item.p.y;
  }

  return {
    x: tx / tipSide.length,
    y: ty / tipSide.length
  };
}

function runDartDetectionCycle(forceManual = false) {
  if (detectorRunning || !cameraReady || video.readyState < 2) return;
  if (!forceManual && autoDetectToggle && !autoDetectToggle.checked) return;
  if (points.length < 4 || !homographyH || draggingPointIndex !== -1) return;

  if (!emptyBoardPixels) {
    updateCameraStatusText('Clique em "Salvar Fundo Limpo" antes de lançar', 'busy');
    return;
  }

  if (!forceManual && isCameraMoving()) {
    stableCycleCount = 0;
    updateCameraStatusText('Movimento detectado... aguardando parar', 'busy');
    return;
  }

  detectorRunning = true;
  try {
    drawWarpedToContext(currBoardCtx);
    const currentTipsOnBoard = findDartClustersAgainstEmptyBoard();
    const { val } = getSensitivityConfig();

    lastDiagnostic = `Ativo • Dardos no alvo: ${currentTipsOnBoard.length} (Sens: ${val})`;
    updateCameraStatusText(lastDiagnostic, 'ready');

    // Reset automático ao retirar os dardos (não exige 0 absoluto caso fique 1 pixel residual de sombra)
    if (!forceManual && currentTurnDarts.length >= 3 && currentTipsOnBoard.length === 0) {
      emptyCycleCount++;
      stableCycleCount = 0;
      if (emptyCycleCount >= 2) {
        emptyCycleCount = 0;
        captureEmptyBoardReference();
        nextTurn();
        renderWarpedBoardCanvas2D();
      } else {
        updateCameraStatusText('Alvo vazio detectado • confirmando...', 'busy');
      }
      return;
    } else {
      emptyCycleCount = 0;
    }

    if (currentTurnDarts.length < 3) {
      const brandNewTip = currentTipsOnBoard.find(cand =>
        !detectedTips.some(reg => Math.hypot(reg.x - cand.x, reg.y - cand.y) < 22)
      );

      if (brandNewTip) {
        if (forceManual) {
          stableCycleCount = 3;
        } else if (
          lastCandidateTip &&
          Math.hypot(lastCandidateTip.x - brandNewTip.x, lastCandidateTip.y - brandNewTip.y) <= 18
        ) {
          stableCycleCount++;
        } else {
          lastCandidateTip = { x: brandNewTip.x, y: brandNewTip.y };
          stableCycleCount = 1;
        }

        // Confirma em 3 frames estáveis (~540ms), evitando registrar ruído isolado.
        if (stableCycleCount >= 3) {
          stableCycleCount = 0;
          lastCandidateTip = null;

          const warpedPt = { x: brandNewTip.x, y: brandNewTip.y };
          const result = calculateDartScore(warpedPt.x, warpedPt.y);
          registerThrow(result);
          detectedTips.push(warpedPt);

          renderWarpedBoardCanvas2D();
          setMobileCanvasView('warp');
        }
      } else {
        stableCycleCount = 0;
        lastCandidateTip = null;
      }
    }
  } finally {
    detectorRunning = false;
  }
}
