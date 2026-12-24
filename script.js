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

// Variáveis da IA (DeepDarts YOLOv8n - ponta do dardo + 4 pontos cardeais)
let yoloSession = null;
let yoloRunning = false;
let yoloStableCount = 0;
let yoloEmptyFrames = 0;
let pendingCandidate = null;
let aiCalibratedLocked = false;
let lastAiDiagnostic = 'IA Pronta! Aponte para o alvo...';
let cornerMemory = { 1: null, 2: null, 3: null, 4: null };

async function setCameraZoom(val) {
  cameraZoom = parseFloat(val);
  const label = document.getElementById('zoomLabel');
  if (label) label.textContent = cameraZoom.toFixed(1) + 'x';

  if (!aiCalibratedLocked) {
    cornerMemory = { 1: null, 2: null, 3: null, 4: null };
  }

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
  startCamera();
  initGame();
  buildKeypad();
  updatePlayerAppearance();
  initYoloModel();
});

function onOpenCvReady() {
  cvReady = true;
  if (points.length === 4) {
    computeHomography();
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
  if (yoloSession) {
    camStatusEl.textContent = lastAiDiagnostic;
    camStatusEl.className = 'status-badge ready';
    return;
  }

  if (points.length < 4) {
    camStatusEl.textContent = `Marque os 4 pontos para calibrar (${points.length}/4)`;
    camStatusEl.className = 'status-badge ready';
  } else if (!baseGrayMat) {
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
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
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

function getCanvasCoordinates(e) {
  const rect = canvasCam.getBoundingClientRect();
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

canvasCam.addEventListener('pointerdown', (e) => {
  const pos = getCanvasCoordinates(e);

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (Math.hypot(pos.x - pt.x, pos.y - pt.y) < 35) {
      draggingPointIndex = i;
      canvasCam.setPointerCapture(e.pointerId);
      return;
    }
  }

  if (points.length < 4) {
    points.push(pos);
    if (points.length === 4) {
      aiCalibratedLocked = true;
      if (cvReady) computeHomography();
      if (btnBase) btnBase.disabled = false;
    }
    updateCameraStatus();
  }
});

canvasCam.addEventListener('pointermove', (e) => {
  if (draggingPointIndex === -1) return;
  const pos = getCanvasCoordinates(e);
  points[draggingPointIndex] = pos;

  if (points.length === 4 && cvReady) {
    computeHomography();
  }
});

canvasCam.addEventListener('pointerup', (e) => {
  if (draggingPointIndex !== -1) {
    draggingPointIndex = -1;
    canvasCam.releasePointerCapture(e.pointerId);
  }
});

function computeHomography() {
  if (!cvReady || points.length !== 4) return;
  const srcCoords = cv.matFromArray(4, 1, cv.CV_32FC2, [
    points[0].x, points[0].y,
    points[1].x, points[1].y,
    points[2].x, points[2].y,
    points[3].x, points[3].y
  ]);
  const dstCoords = cv.matFromArray(4, 1, cv.CV_32FC2, [
    CENTER, CENTER - BOARD_RADIUS,
    CENTER + BOARD_RADIUS, CENTER,
    CENTER, CENTER + BOARD_RADIUS,
    CENTER - BOARD_RADIUS, CENTER
  ]);
  if (perspectiveMatrix) perspectiveMatrix.delete();
  perspectiveMatrix = cv.getPerspectiveTransform(srcCoords, dstCoords);
  srcCoords.delete();
  dstCoords.delete();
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

    points.forEach((pt, idx) => {
      ctxCam.beginPath();
      ctxCam.arc(pt.x, pt.y, 14, 0, Math.PI * 2);
      ctxCam.fillStyle = '#ef4444';
      ctxCam.fill();
      ctxCam.lineWidth = 2;
      ctxCam.strokeStyle = '#ffffff';
      ctxCam.stroke();

      ctxCam.fillStyle = '#ffffff';
      ctxCam.font = 'bold 15px sans-serif';
      ctxCam.textAlign = 'center';
      ctxCam.textBaseline = 'middle';
      ctxCam.fillText(idx + 1, pt.x, pt.y + 1);
    });
  }

  if (cvReady && points.length === 4 && !perspectiveMatrix) {
    computeHomography();
  }

  // Atualiza o Alvo Calibrado a cada 6 frames (~10 FPS) para deixar a CPU livre para a IA
  frameSkip++;
  if (cvReady && perspectiveMatrix && video.readyState >= 2 && frameSkip % 6 === 0) {
    let src = cv.imread(canvasCam);
    let dst = new cv.Mat();
    cv.warpPerspective(src, dst, perspectiveMatrix, new cv.Size(WARP_SIZE, WARP_SIZE));

    if (latestCleanWarp) latestCleanWarp.delete();
    latestCleanWarp = dst.clone();

    if (!baseGrayMat && currentTurnDarts.length === 0) {
      cleanBoardMat = getProcessedGray(latestCleanWarp);
      baseGrayMat = cleanBoardMat.clone();
      prevFrameGray = cleanBoardMat.clone();
      if (btnDetect) btnDetect.disabled = false;
    }

    cv.imshow('canvasWarp', dst);
    drawOverlayGrid();

    if (!yoloSession && baseGrayMat && autoDetectToggle && autoDetectToggle.checked) {
      runAutoDetection(latestCleanWarp);
    }

    src.delete();
    dst.delete();
  }

  requestAnimationFrame(processLoop);
}

function drawOverlayGrid() {
  ctxWarp.strokeStyle = 'rgba(56, 189, 248, 0.5)';
  ctxWarp.lineWidth = 1;
  const ratios = [0.037, 0.094, 0.582, 0.629, 0.953, 1.0];
  ratios.forEach(r => {
    ctxWarp.beginPath();
    ctxWarp.arc(CENTER, CENTER, BOARD_RADIUS * r, 0, Math.PI * 2);
    ctxWarp.stroke();
  });

  detectedTips.forEach((tip, i) => {
    ctxWarp.beginPath();
    ctxWarp.arc(tip.x, tip.y, 8, 0, Math.PI * 2);
    ctxWarp.fillStyle = '#22c55e';
    ctxWarp.fill();
    ctxWarp.lineWidth = 2;
    ctxWarp.strokeStyle = '#ffffff';
    ctxWarp.stroke();
    ctxWarp.fillStyle = '#ffffff';
    ctxWarp.font = 'bold 14px sans-serif';
    ctxWarp.fillText(`D${i + 1}`, tip.x + 11, tip.y - 6);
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
  cv.circle(mask, new cv.Point(CENTER, CENTER), 245, new cv.Scalar(255), -1);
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
  pendingCandidate = null;
  yoloStableCount = 0;
  autoState = 'IDLE';
  stableFrames = 0;
  btnDetect.disabled = false;

  setMobileCanvasView('warp');
  updateCameraStatus();
  updateStatus();
});

btnDetect.addEventListener('click', () => {
  if (!cvReady || !latestCleanWarp) return;
  if (!baseGrayMat) {
    cleanBoardMat = getProcessedGray(latestCleanWarp);
    baseGrayMat = cleanBoardMat.clone();
  }
  let currentGray = getProcessedGray(latestCleanWarp);
  const threshVal = parseInt(document.getElementById('sensitivitySlider').value, 10);
  detectDartFromMat(currentGray, threshVal);
  currentGray.delete();
});

function hasDartsOnBoard(currentGray, threshVal) {
  let diff = new cv.Mat();
  let thresh = new cv.Mat();
  cv.absdiff(cleanBoardMat, currentGray, diff);
  cv.threshold(diff, thresh, Math.max(threshVal, 48), 255, cv.THRESH_BINARY);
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
    if (cv.contourArea(cnt) > 220) {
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

  if (motionPixels > 650) {
    autoState = 'MOVING';
    stableFrames = 0;
    updateStatus(currentTurnDarts.length >= 3 ? 'Retirando dardos...' : 'Movimento detectado...', 'busy');
    currentGray.delete();
    return;
  }

  if (autoState === 'MOVING') {
    stableFrames++;
    if (stableFrames >= 6) {
      autoState = 'IDLE';
      stableFrames = 0;

      const dartsStillThere = hasDartsOnBoard(currentGray, threshVal);

      if (!dartsStillThere && currentTurnDarts.length > 0) {
        if (cleanBoardMat) cleanBoardMat.delete();
        if (baseGrayMat) baseGrayMat.delete();
        cleanBoardMat = currentGray.clone();
        baseGrayMat = currentGray.clone();
        nextTurn();
        cooldownFrames = 15;
      } else if (currentTurnDarts.length < 3) {
        detectDartFromMat(currentGray, threshVal);
        cooldownFrames = 12;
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

    if (area > 150 && length > 24 && elongation >= 1.5) {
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
      const alreadyExists = detectedTips.some(t => Math.hypot(t.x - tip.x, t.y - tip.y) < 16);
      if (!alreadyExists) {
        detectedTips.push({ x: tip.x, y: tip.y });
        const result = calculateDartScore(tip.x, tip.y);
        registerThrow(result);
        setMobileCanvasView('warp');
      } else {
        updateStatus();
      }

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
  pendingCandidate = null;
  yoloStableCount = 0;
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

  if (currentTurnDarts.length === 3) {
    saveCompletedTurnToHistory(false);
    updateStatus('3 dardos jogados! Retire os dardos do alvo.', 'busy');
  } else {
    const pName = document.getElementById(currentPlayer === 0 ? 'p1NameInput' : 'p2NameInput')?.value || `Jogador ${currentPlayer + 1}`;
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
  pendingCandidate = null;
  yoloStableCount = 0;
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
  pendingCandidate = null;
  yoloStableCount = 0;
  btnUndo.disabled = historyStack.length === 0;
  updateScoreUI();
  updateStatus('Último dardo desfeito.');
});

btnNewGame.addEventListener('click', initGame);

btnReset.addEventListener('click', () => {
  points = [];
  aiCalibratedLocked = false;
  cornerMemory = { 1: null, 2: null, 3: null, 4: null };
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
  pendingCandidate = null;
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
// MOTOR DE IA OTIMIZADO (DEEPDARTS YOLOv8n - RÁPIDO E SEM CLIQUE FALSO)
// =========================================================

const aiCanvas = document.createElement('canvas');
aiCanvas.width = 640;
aiCanvas.height = 640;
const aiCtx = aiCanvas.getContext('2d', { willReadFrequently: true });

// Canvas minúsculo para detectar movimento antes de rodar a IA
const motionCheckCanvas = document.createElement('canvas');
motionCheckCanvas.width = 48;
motionCheckCanvas.height = 48;
const motionCheckCtx = motionCheckCanvas.getContext('2d', { willReadFrequently: true });
let prevTinyFrame = null;

function isCameraSceneStable() {
  motionCheckCtx.drawImage(canvasCam, 0, 0, 48, 48);
  const curr = motionCheckCtx.getImageData(0, 0, 48, 48).data;
  if (!prevTinyFrame) {
    prevTinyFrame = new Uint8ClampedArray(curr);
    return true;
  }
  let changedPixels = 0;
  for (let i = 0; i < curr.length; i += 4) {
    const diff = Math.abs(curr[i] - prevTinyFrame[i]) +
                 Math.abs(curr[i + 1] - prevTinyFrame[i + 1]) +
                 Math.abs(curr[i + 2] - prevTinyFrame[i + 2]);
    if (diff > 75) changedPixels++;
  }
  prevTinyFrame.set(curr);
  // Se mais de 4% dos pixels mudaram (mão na frente ou dardo voando), aguarda estabilizar
  return changedPixels < (48 * 48 * 0.04);
}

async function initYoloModel() {
  if (typeof ort === 'undefined' || yoloSession) return;
  try {
    lastAiDiagnostic = 'Carregando IA (best.onnx)...';
    updateCameraStatusText(lastAiDiagnostic, 'busy');
    ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/';
    ort.env.wasm.numThreads = 1;

    // Tenta usar aceleração de hardware (WebGL) e cai para WASM se necessário
    try {
      yoloSession = await ort.InferenceSession.create('./best.onnx', {
        executionProviders: ['webgl', 'wasm']
      });
    } catch (e) {
      yoloSession = await ort.InferenceSession.create('./best.onnx', {
        executionProviders: ['wasm']
      });
    }

    lastAiDiagnostic = 'IA Ativa! Buscando alvo...';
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
  }, 180);
}

function updateCameraStatusText(msg, type) {
  if (!camStatusEl) return;
  camStatusEl.textContent = msg;
  camStatusEl.className = `status-badge ${type}`;
}

async function runYoloFrame() {
  if (!yoloSession || yoloRunning || !cameraReady || video.readyState < 2) return;
  if (canvasCam.width === 0 || canvasCam.height === 0) return;
  if (autoDetectToggle && !autoDetectToggle.checked) return;

  // Bloqueia inferência enquanto há movimento brusco (mão pegando dardos)
  if (aiCalibratedLocked && !isCameraSceneStable()) {
    yoloStableCount = 0;
    pendingCandidate = null;
    return;
  }

  yoloRunning = true;
  try {
    let sx, sy, size;

    if (aiCalibratedLocked && points.length === 4) {
      // Recorta apenas a região justa ao redor dos 4 pontos calibrados (elimina parede/fundo e aumenta precisão)
      const xs = points.map(p => p.x);
      const ys = points.map(p => p.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);

      const boardSpan = Math.max(maxX - minX, maxY - minY);
      size = Math.min(Math.max(canvasCam.width, canvasCam.height), boardSpan * 1.38);
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;

      sx = Math.max(0, Math.min(canvasCam.width - size, midX - size / 2));
      sy = Math.max(0, Math.min(canvasCam.height - size, midY - size / 2));
      if (size > canvasCam.width || size > canvasCam.height) {
        size = Math.min(canvasCam.width, canvasCam.height);
        sx = (canvasCam.width - size) / 2;
        sy = (canvasCam.height - size) / 2;
      }
    } else {
      size = Math.min(canvasCam.width, canvasCam.height);
      sx = (canvasCam.width - size) / 2;
      sy = (canvasCam.height - size) / 2;
    }

    aiCtx.filter = 'brightness(1.15) contrast(1.15)';
    aiCtx.drawImage(canvasCam, sx, sy, size, size, 0, 0, 640, 640);
    aiCtx.filter = 'none';

    const imgData = aiCtx.getImageData(0, 0, 640, 640).data;

    const float32Data = new Float32Array(3 * 640 * 640);
    const area = 640 * 640;
    const inv255 = 1 / 255;
    for (let i = 0; i < area; i++) {
      const idx = i * 4;
      float32Data[i] = imgData[idx] * inv255;
      float32Data[i + area] = imgData[idx + 1] * inv255;
      float32Data[i + area * 2] = imgData[idx + 2] * inv255;
    }

    const inputTensor = new ort.Tensor('float32', float32Data, [1, 3, 640, 640]);
    const feeds = {};
    feeds[yoloSession.inputNames[0]] = inputTensor;

    const results = await yoloSession.run(feeds);
    const outTensor = results[yoloSession.outputNames[0]];
    const minConf = aiCalibratedLocked ? 0.42 : 0.08;
    const allDetections = parseYoloAllDetections(outTensor.data, outTensor.dims, sx, sy, size, minConf);

    processAiDetections(allDetections);
  } catch (e) {
    console.error('Erro IA:', e);
  } finally {
    yoloRunning = false;
  }
}

function parseYoloAllDetections(data, dims, sx, sy, cropSize, confThresh) {
  const scale = cropSize / 640;
  const all = [];

  const isChannelsFirst = dims[1] < dims[2];
  const numChannels = isChannelsFirst ? dims[1] : dims[2];
  const numBoxes = isChannelsFirst ? dims[2] : dims[1];
  const numClasses = numChannels - 4;

  for (let i = 0; i < numBoxes; i++) {
    let maxConf = 0;
    let bestCls = -1;

    for (let c = 0; c < numClasses; c++) {
      const conf = isChannelsFirst
        ? data[(4 + c) * numBoxes + i]
        : data[i * numChannels + (4 + c)];
      if (conf > maxConf) {
        maxConf = conf;
        bestCls = c;
      }
    }

    if (maxConf < confThresh) continue;

    let rawX = isChannelsFirst ? data[i] : data[i * numChannels];
    let rawY = isChannelsFirst ? data[numBoxes + i] : data[i * numChannels + 1];

    if (rawX <= 1.5 && rawY <= 1.5) {
      rawX *= 640;
      rawY *= 640;
    }

    const cx = sx + rawX * scale;
    const cy = sy + rawY * scale;

    const dup = all.find(d => d.cls === bestCls && Math.hypot(d.x - cx, d.y - cy) < 18);
    if (!dup) {
      all.push({ cls: bestCls, x: cx, y: cy, conf: maxConf });
    } else if (maxConf > dup.conf) {
      dup.x = cx;
      dup.y = cy;
      dup.conf = maxConf;
    }
  }

  return all;
}

function processAiDetections(all) {
  if (points.length === 4 && !aiCalibratedLocked) {
    aiCalibratedLocked = true;
    if (cvReady) computeHomography();
    if (btnBase) btnBase.disabled = false;
  }

  const c1Id = 1;
  const c2Id = 2;
  const c3Id = 3;
  const c4Id = 4;
  const dartClass = 0;

  if (!aiCalibratedLocked && points.length < 4) {
    const now = Date.now();
    const maxAgeMs = 8000;

    [c1Id, c2Id, c3Id, c4Id].forEach(clsId => {
      const bestNow = all
        .filter(d => d.cls === clsId && d.conf >= 0.08)
        .sort((a, b) => b.conf - a.conf)[0];

      if (bestNow) {
        cornerMemory[clsId] = { x: bestNow.x, y: bestNow.y, conf: bestNow.conf, time: now };
      } else if (cornerMemory[clsId] && (now - cornerMemory[clsId].time) > maxAgeMs) {
        cornerMemory[clsId] = null;
      }
    });

    const p1 = cornerMemory[c1Id];
    const p2 = cornerMemory[c2Id];
    const p3 = cornerMemory[c3Id];
    const p4 = cornerMemory[c4Id];

    let f1 = p1 ? { x: p1.x, y: p1.y, conf: p1.conf, id: 1 } : null;
    let f2 = p2 ? { x: p2.x, y: p2.y, conf: p2.conf, id: 2 } : null;
    let f3 = p3 ? { x: p3.x, y: p3.y, conf: p3.conf, id: 3 } : null;
    let f4 = p4 ? { x: p4.x, y: p4.y, conf: p4.conf, id: 4 } : null;

    if (f1 && f3 && f4 && !f2) {
      f2 = { x: f1.x + f3.x - f4.x, y: f1.y + f3.y - f4.y, conf: 0.5, id: 2 };
    } else if (f1 && f3 && f2 && !f4) {
      f4 = { x: f1.x + f3.x - f2.x, y: f1.y + f3.y - f2.y, conf: 0.5, id: 4 };
    } else if (f2 && f4 && f1 && !f3) {
      f3 = { x: f2.x + f4.x - f1.x, y: f2.y + f4.y - f1.y, conf: 0.5, id: 3 };
    } else if (f2 && f4 && f3 && !f1) {
      f1 = { x: f2.x + f4.x - f3.x, y: f2.y + f4.y - f3.y, conf: 0.5, id: 1 };
    }

    if (f1 && f2 && f3 && f4) {
      const rawPts = [f1, f2, f3, f4];
      const cx = rawPts.reduce((acc, p) => acc + p.x, 0) / 4;
      const cy = rawPts.reduce((acc, p) => acc + p.y, 0) / 4;

      const sorted = rawPts
        .map(p => ({ ...p, angle: Math.atan2(p.y - cy, p.x - cx) }))
        .sort((a, b) => a.angle - b.angle);

      let topIdx = 0;
      let minTopY = Infinity;
      sorted.forEach((p, idx) => {
        if (p.y < minTopY) {
          minTopY = p.y;
          topIdx = idx;
        }
      });

      const ordered = [
        sorted[topIdx],
        sorted[(topIdx + 1) % 4],
        sorted[(topIdx + 2) % 4],
        sorted[(topIdx + 3) % 4]
      ];

      const span1 = Math.hypot(ordered[2].x - ordered[0].x, ordered[2].y - ordered[0].y);
      const span2 = Math.hypot(ordered[1].x - ordered[3].x, ordered[1].y - ordered[3].y);
      const minSpan = Math.min(canvasCam.width, canvasCam.height) * 0.14;

      let hasOverlap = false;
      for (let i = 0; i < 4; i++) {
        const next = ordered[(i + 1) % 4];
        if (Math.hypot(ordered[i].x - next.x, ordered[i].y - next.y) < minSpan * 0.5) {
          hasOverlap = true;
        }
      }

      if (!hasOverlap && span1 >= minSpan && span2 >= minSpan) {
        points = ordered.map(p => ({ x: p.x, y: p.y }));
        aiCalibratedLocked = true;
        if (btnBase) btnBase.disabled = false;
        if (cvReady) computeHomography();
        lastAiDiagnostic = 'IA: Alvo calibrado e travado!';
        updateCameraStatusText(lastAiDiagnostic, 'ready');
      } else {
        const realPoints = [p1, p2, p3, p4]
          .map((pt, idx) => ({ pt, clsId: idx + 1 }))
          .filter(item => item.pt !== null)
          .sort((a, b) => a.pt.conf - b.pt.conf);

        if (realPoints.length > 0) {
          cornerMemory[realPoints[0].clsId] = null;
        }
        lastAiDiagnostic = 'IA: Recalculando bordas do alvo...';
        updateCameraStatusText(lastAiDiagnostic, 'busy');
        return;
      }
    } else {
      const memList = [];
      if (p1) memList.push(`c1(${Math.round(p1.conf * 100)}%)`);
      if (p2) memList.push(`c2(${Math.round(p2.conf * 100)}%)`);
      if (p3) memList.push(`c3(${Math.round(p3.conf * 100)}%)`);
      if (p4) memList.push(`c4(${Math.round(p4.conf * 100)}%)`);

      lastAiDiagnostic = `IA calibrando (${memList.length}/4): ${memList.join(', ') || 'aponte para o alvo'}`;
      updateCameraStatusText(lastAiDiagnostic, 'busy');
      return;
    }
  }

  if (!perspectiveMatrix || !cvReady) return;

  // Confiança mínima de 0.42 evita cliques falsos por sombra ou reflexo no arame
  const dartCandidates = all.filter(d => d.cls === dartClass && d.conf >= 0.42);
  const maxDartConf = dartCandidates.length > 0
    ? Math.round(Math.max(...dartCandidates.map(d => d.conf)) * 100)
    : 0;

  lastAiDiagnostic = dartCandidates.length > 0
    ? `IA Ativa • Dardos vistos: ${dartCandidates.length} (${maxDartConf}%)`
    : 'IA Ativa • Aguardando lançamento...';
  updateCameraStatusText(lastAiDiagnostic, 'ready');

  // Exige 12 leituras vazias seguidas (~2.2s) para encerrar o turno após retirar os dardos
  if (dartCandidates.length === 0 && currentTurnDarts.length > 0) {
    yoloEmptyFrames++;
    if (yoloEmptyFrames >= 12) {
      yoloEmptyFrames = 0;
      nextTurn();
    }
    return;
  } else {
    yoloEmptyFrames = 0;
  }

  if (dartCandidates.length > currentTurnDarts.length && currentTurnDarts.length < 3) {
    const unmatched = dartCandidates.filter(cand =>
      !registeredCamTips.some(reg => Math.hypot(reg.x - cand.x, reg.y - cand.y) < 18)
    );

    if (unmatched.length > 0) {
      const bestCand = unmatched.sort((a, b) => b.conf - a.conf)[0];

      // Só confirma se o dardo estiver imóvel na mesma posição em 2 leituras seguidas (< 10px)
      if (pendingCandidate && Math.hypot(pendingCandidate.x - bestCand.x, pendingCandidate.y - bestCand.y) < 10) {
        yoloStableCount++;
      } else {
        pendingCandidate = { x: bestCand.x, y: bestCand.y };
        yoloStableCount = 1;
      }

      if (yoloStableCount >= 2) {
        yoloStableCount = 0;
        pendingCandidate = null;
        const warpedPt = transformPointWithHomography(bestCand.x, bestCand.y);

        if (warpedPt) {
          const alreadyExists = detectedTips.some(t => Math.hypot(t.x - warpedPt.x, t.y - warpedPt.y) < 16);
          if (!alreadyExists) {
            registeredCamTips.push({ x: bestCand.x, y: bestCand.y });
            detectedTips.push(warpedPt);
            const result = calculateDartScore(warpedPt.x, warpedPt.y);
            registerThrow(result);
            setMobileCanvasView('warp');
          }
        }
      }
    } else {
      yoloStableCount = 0;
      pendingCandidate = null;
    }
  } else {
    yoloStableCount = 0;
    pendingCandidate = null;
  }
}

function transformPointWithHomography(x, y) {
  if (!perspectiveMatrix) return null;
  let srcPt = cv.matFromArray(1, 1, cv.CV_32FC2, [x, y]);
  let dstPt = new cv.Mat();
  cv.perspectiveTransform(srcPt, dstPt, perspectiveMatrix);
  const res = { x: dstPt.data32F[0], y: dstPt.data32F[1] };
  srcPt.delete();
  dstPt.delete();
  return res;
}
