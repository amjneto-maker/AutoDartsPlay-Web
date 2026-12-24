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

let cvReady = false;
let cameraReady = false;
let cameraErrorMsg = '';
let loopStarted = false;
let points = [];
let perspectiveMatrix = null;
let cameraZoom = 1.0;

// Variáveis da IA (best.onnx - YOLOv8n-pose 416x416)
let yoloSession = null;
let yoloRunning = false;
let lastCandidateTip = null;
let stableCycleCount = 0;
let emptyCycleCount = 0;
let lastAiDiagnostic = 'Carregando modelo best.onnx...';

// Trava de segurança: só libera a leitura de dardos após você clicar em "Salvar Fundo Limpo"
let readyToDetectDarts = false;

// Canvas reduzido (180px) para auto-calibração
const calibCanvas = document.createElement('canvas');
const calibCtx = calibCanvas.getContext('2d', { willReadFrequently: true });

// Canvas de referência do fundo limpo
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

const CALIB_STORAGE_KEY = 'darts_calibration_points_v19';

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
    readyToDetectDarts = false;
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
    ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13', 'v14', 'v15', 'v16', 'v17', 'v18'].forEach(v => {
      localStorage.removeItem('darts_calibration_points_' + v);
    });
  } catch (e) {}

  ensureUndoPointButton();
  startCamera();
  initGame();
  buildKeypad();
  updatePlayerAppearance();
  loadCalibrationFromStorage();
  initYoloModel();
});

function onOpenCvReady() {
  cvReady = true;
}

function getSensitivityConfig() {
  const val = sensitivitySlider ? parseInt(sensitivitySlider.value, 10) : 55;
  const norm = Math.max(0, Math.min(1, (val - 10) / 90));
  // Limiar seguro: entre 0.65 (menos sensível) e 0.32 (mais sensível) para não disparar falso positivo!
  const aiConfThresh = 0.65 - norm * 0.33;
  const diffThresh = Math.round(64 - norm * 32);
  return { val, aiConfThresh, diffThresh };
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
  if (!readyToDetectDarts) {
    camStatusEl.textContent = 'Ajuste os 4 pontos e clique em "Salvar Fundo Limpo"';
    camStatusEl.className = 'status-badge busy';
    return;
  }
  camStatusEl.textContent = lastAiDiagnostic;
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

function transformPointWithHomography(x, y) {
  return applyHomography(homographyH, x, y);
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
// RETÂNGULO VISÍVEL DO CANVAS (CORRIGE OBJECT-FIT: COVER NO DESKTOP E MOBILE)
// =========================================================

function getVisibleCanvasBounds() {
  const rect = canvasCam.getBoundingClientRect();
  if (!rect.width || !rect.height || !canvasCam.width || !canvasCam.height) {
    return { minX: 0, maxX: canvasCam.width, minY: 0, maxY: canvasCam.height };
  }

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

  const scaleX = canvasCam.width / renderWidth;
  const scaleY = canvasCam.height / renderHeight;

  return {
    minX: offsetX * scaleX,
    maxX: (offsetX + rect.width) * scaleX,
    minY: offsetY * scaleY,
    maxY: (offsetY + rect.height) * scaleY
  };
}

// =========================================================
// AUTO-CALIBRAÇÃO SEM DEFORMAR E SEMPRE DENTRO DA ÁREA VISÍVEL
// =========================================================

function isRedOrGreenRingPixel(r, g, b) {
  const isRed = r > 105 && r > g * 1.55 && r > b * 1.55;
  const isGreen = g > 90 && g > r * 1.35 && g > b * 1.35;
  return isRed || isGreen;
}

function tryAutoCalibrateDoubleRing() {
  if (points.length > 0 || canvasCam.width === 0 || canvasCam.height === 0) return;
  if (autoDetectToggle && !autoDetectToggle.checked) return;

  const vis = getVisibleCanvasBounds();
  const visW = vis.maxX - vis.minX;
  const visH = vis.maxY - vis.minY;
  if (visW <= 0 || visH <= 0) return;

  const w = 180;
  const scale = canvasCam.width / w;
  const h = Math.round(canvasCam.height / scale);
  calibCanvas.width = w;
  calibCanvas.height = h;
  calibCtx.drawImage(canvasCam, 0, 0, w, h);

  const img = calibCtx.getImageData(0, 0, w, h).data;

  const startX = Math.max(4, Math.floor((vis.minX + visW * 0.05) / scale));
  const endX = Math.min(w - 4, Math.ceil((vis.maxX - visW * 0.05) / scale));
  const startY = Math.max(4, Math.floor((vis.minY + visH * 0.05) / scale));
  const endY = Math.min(h - 4, Math.ceil((vis.maxY - visH * 0.05) / scale));

  let minX = w, maxX = 0, minY = h, maxY = 0, ringCount = 0;
  for (let y = startY; y < endY; y += 2) {
    for (let x = startX; x < endX; x += 2) {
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

  const pad = 18;
  const safeMinX = vis.minX + pad;
  const safeMaxX = vis.maxX - pad;
  const safeMinY = vis.minY + pad;
  const safeMaxY = vis.maxY - pad;

  const spanX = maxX - minX;
  const spanY = maxY - minY;

  if (ringCount >= 40 && spanX >= (endX - startX) * 0.35 && spanY >= (endY - startY) * 0.35) {
    const cx = ((minX + maxX) / 2) * scale;
    const cy = ((minY + maxY) / 2) * scale;
    const rx = (spanX / 2) * scale;
    const ry = (spanY / 2) * scale;

    points = [
      { x: Math.max(safeMinX, Math.min(safeMaxX, cx)), y: Math.max(safeMinY, Math.min(safeMaxY, cy - ry)) },
      { x: Math.max(safeMinX, Math.min(safeMaxX, cx + rx)), y: Math.max(safeMinY, Math.min(safeMaxY, cy)) },
      { x: Math.max(safeMinX, Math.min(safeMaxX, cx)), y: Math.max(safeMinY, Math.min(safeMaxY, cy + ry)) },
      { x: Math.max(safeMinX, Math.min(safeMaxX, cx - rx)), y: Math.max(safeMinY, Math.min(safeMaxY, cy)) }
    ];
  } else {
    const cx = (vis.minX + vis.maxX) / 2;
    const cy = (vis.minY + vis.maxY) / 2;
    const r = Math.min(visW, visH) * 0.36;

    points = [
      { x: cx, y: cy - r },
      { x: cx + r, y: cy },
      { x: cx, y: cy + r },
      { x: cx - r, y: cy }
    ];
  }

  computeHomographyPureJS();
  if (btnBase) btnBase.disabled = false;
  if (btnDetect) btnDetect.disabled = false;
  updateUndoPointButton();
  saveCalibrationToStorage();
  updateCameraStatus();
}

// =========================================================
// TOQUE E ARRASTO NAS BOLINHAS
// =========================================================

let draggingPointIndex = -1;
let dragOffsetY = 0;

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
      dragOffsetY = e.pointerType === 'touch' ? 22 : 0;
      return;
    }
  }

  if (points.length < 4) {
    const vis = getVisibleCanvasBounds();
    points.push({
      x: Math.max(vis.minX, Math.min(vis.maxX, pos.x)),
      y: Math.max(vis.minY, Math.min(vis.maxY, pos.y))
    });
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

window.addEventListener('pointermove', (e) => {
  if (draggingPointIndex === -1) return;
  const pos = getCanvasCoordinates(e);
  const vis = getVisibleCanvasBounds();

  points[draggingPointIndex] = {
    x: Math.max(vis.minX, Math.min(vis.maxX, pos.x)),
    y: Math.max(vis.minY, Math.min(vis.maxY, pos.y - dragOffsetY))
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
}

btnBase.addEventListener('click', () => {
  if (points.length !== 4) return;
  computeHomographyPureJS();
  captureEmptyBoardReference();

  // Libera o início da leitura de dardos SOMENTE após salvar a calibração/fundo limpo
  readyToDetectDarts = true;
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
  readyToDetectDarts = true;
  runYoloFrame(true);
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
  readyToDetectDarts = false;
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
// MOTOR ATIVO DA SUA IA (best.onnx - YOLOv8n-pose 416x416)
// =========================================================

const YOLO_SIZE = 416;
const aiCanvas = document.createElement('canvas');
aiCanvas.width = YOLO_SIZE;
aiCanvas.height = YOLO_SIZE;
const aiCtx = aiCanvas.getContext('2d', { willReadFrequently: true });

const float32Buffer = new Float32Array(3 * YOLO_SIZE * YOLO_SIZE);

async function initYoloModel() {
  if (typeof ort === 'undefined') {
    lastAiDiagnostic = 'ERRO: onnxruntime-web não carregou';
    updateCameraStatusText(lastAiDiagnostic, 'busy');
    return;
  }
  if (yoloSession) return;

  try {
    lastAiDiagnostic = 'Carregando best.onnx...';
    updateCameraStatusText(lastAiDiagnostic, 'busy');

    ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/';
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;

    yoloSession = await ort.InferenceSession.create('./best.onnx', {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'basic'
    });

    const outMeta = yoloSession.outputNames[0];
    lastAiDiagnostic = `IA best.onnx ATIVA! (${outMeta})`;
    updateCameraStatusText(lastAiDiagnostic, 'ready');
    scheduleNextYoloFrame();
  } catch (err) {
    lastAiDiagnostic = 'Erro ao abrir best.onnx: ' + err.message;
    updateCameraStatusText(lastAiDiagnostic, 'busy');
  }
}

function scheduleNextYoloFrame() {
  setTimeout(async () => {
    await runYoloFrame(false);
    scheduleNextYoloFrame();
  }, 260);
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

function parseBestOnnxOutput(data, dims, confThresh) {
  const tips = [];
  let maxRawConf = 0;

  const isChannelsFirst = dims[1] < dims[2];
  const numChannels = isChannelsFirst ? dims[1] : dims[2];
  const numBoxes = isChannelsFirst ? dims[2] : dims[1];
  const isPose = numChannels === 7 || numChannels === 8;

  for (let i = 0; i < numBoxes; i++) {
    let conf = 0;
    if (isPose) {
      conf = isChannelsFirst ? data[4 * numBoxes + i] : data[i * numChannels + 4];
    } else {
      const numClasses = numChannels - 4;
      for (let c = 0; c < numClasses; c++) {
        const cVal = isChannelsFirst
          ? data[(4 + c) * numBoxes + i]
          : data[i * numChannels + (4 + c)];
        if (cVal > conf) conf = cVal;
      }
    }

    if (conf > maxRawConf) maxRawConf = conf;
    if (conf < confThresh) continue;

    let rawX, rawY;
    if (isPose) {
      rawX = isChannelsFirst ? data[5 * numBoxes + i] : data[i * numChannels + 5];
      rawY = isChannelsFirst ? data[6 * numBoxes + i] : data[i * numChannels + 6];
    } else {
      rawX = isChannelsFirst ? data[i] : data[i * numChannels];
      rawY = isChannelsFirst ? data[numBoxes + i] : data[i * numChannels + 1];
    }

    if (rawX <= 1.5 && rawY <= 1.5) {
      rawX *= YOLO_SIZE;
      rawY *= YOLO_SIZE;
    }

    const camX = (rawX / YOLO_SIZE) * canvasCam.width;
    const camY = (rawY / YOLO_SIZE) * canvasCam.height;

    const warped = transformPointWithHomography(camX, camY);
    if (!warped) continue;

    if (Math.hypot(warped.x - CENTER, warped.y - CENTER) > BOARD_RADIUS + 22) continue;

    const dup = tips.find(t => Math.hypot(t.x - warped.x, t.y - warped.y) < 18);
    if (!dup) {
      tips.push({ x: warped.x, y: warped.y, conf, isPose });
    } else if (conf > dup.conf) {
      dup.x = warped.x;
      dup.y = warped.y;
      dup.conf = conf;
    }
  }

  return { tips, maxRawConf, numChannels, isPose };
}

async function runYoloFrame(forceManual = false) {
  if (!yoloSession || yoloRunning || !cameraReady || video.readyState < 2) return;
  if (canvasCam.width === 0 || canvasCam.height === 0) return;
  if (!forceManual && autoDetectToggle && !autoDetectToggle.checked) return;
  if (points.length < 4 || !homographyH || draggingPointIndex !== -1) return;

  // Bloqueia detecção enquanto o usuário ainda não clicou em "Salvar Fundo Limpo"
  if (!forceManual && !readyToDetectDarts) {
    updateCameraStatusText('Ajuste os 4 pontos e clique em "Salvar Fundo Limpo"', 'busy');
    return;
  }

  if (!forceManual && isCameraMoving()) {
    stableCycleCount = 0;
    updateCameraStatusText('Movimento na frente da câmera...', 'busy');
    return;
  }

  yoloRunning = true;
  let inputTensor = null;
  try {
    const { val, aiConfThresh } = getSensitivityConfig();

    const sw = video.videoWidth / cameraZoom;
    const sh = video.videoHeight / cameraZoom;
    const sx = (video.videoWidth - sw) / 2;
    const sy = (video.videoHeight - sh) / 2;
    aiCtx.drawImage(video, sx, sy, sw, sh, 0, 0, YOLO_SIZE, YOLO_SIZE);

    const imgData = aiCtx.getImageData(0, 0, YOLO_SIZE, YOLO_SIZE).data;
    const area = YOLO_SIZE * YOLO_SIZE;

    for (let i = 0; i < area; i++) {
      const idx = i * 4;
      float32Buffer[i] = imgData[idx] * 0.00392156862;
      float32Buffer[i + area] = imgData[idx + 1] * 0.00392156862;
      float32Buffer[i + area * 2] = imgData[idx + 2] * 0.00392156862;
    }

    inputTensor = new ort.Tensor('float32', float32Buffer, [1, 3, YOLO_SIZE, YOLO_SIZE]);
    const feeds = {};
    feeds[yoloSession.inputNames[0]] = inputTensor;

    const results = await yoloSession.run(feeds);
    const outTensor = results[yoloSession.outputNames[0]];
    const parsed = parseBestOnnxOutput(outTensor.data, outTensor.dims, aiConfThresh);

    if (outTensor.dispose) outTensor.dispose();
    if (inputTensor.dispose) inputTensor.dispose();

    const modeTag = parsed.isPose ? 'Pose' : `Box(${parsed.numChannels}ch)`;
    const peakPct = Math.round(parsed.maxRawConf * 100);

    const remainingRegistered = detectedTips.filter(reg =>
      parsed.tips.some(curr => Math.hypot(curr.x - reg.x, curr.y - reg.y) < 35)
    ).length;

    if (currentTurnDarts.length >= 3) {
      lastAiDiagnostic = `IA ${modeTag} • Retire os dardos (restam: ${remainingRegistered})`;
      updateCameraStatusText(lastAiDiagnostic, 'busy');
    } else {
      lastAiDiagnostic = `IA ${modeTag} • Vistos: ${parsed.tips.length} | Pico: ${peakPct}% (Sens: ${val})`;
      updateCameraStatusText(lastAiDiagnostic, 'ready');
    }

    if (!forceManual && currentTurnDarts.length > 0 && remainingRegistered === 0 && parsed.tips.length === 0) {
      emptyCycleCount++;
      stableCycleCount = 0;
      if (emptyCycleCount >= 3) {
        emptyCycleCount = 0;
        nextTurn();
        renderWarpedBoardCanvas2D();
      }
      return;
    } else {
      emptyCycleCount = 0;
    }

    if (currentTurnDarts.length < 3) {
      const brandNewTip = parsed.tips.find(cand =>
        !detectedTips.some(reg => Math.hypot(reg.x - cand.x, reg.y - cand.y) < 22)
      );

      if (brandNewTip) {
        if (forceManual) {
          stableCycleCount = 3;
        } else if (
          lastCandidateTip &&
          Math.hypot(lastCandidateTip.x - brandNewTip.x, lastCandidateTip.y - brandNewTip.y) <= 12
        ) {
          stableCycleCount++;
        } else {
          lastCandidateTip = { x: brandNewTip.x, y: brandNewTip.y };
          stableCycleCount = 1;
        }

        // Exige 3 leituras consecutivas paradas (~780ms) para evitar qualquer disparo falso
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
  } catch (err) {
    lastAiDiagnostic = 'Erro na inferência IA: ' + err.message;
    updateCameraStatusText(lastAiDiagnostic, 'busy');
  } finally {
    yoloRunning = false;
  }
}
