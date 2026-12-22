const video = document.getElementById('videoInput');
const canvasCam = document.getElementById('canvasCam');
const ctxCam = canvasCam.getContext('2d');
const canvasWarp = document.getElementById('canvasWarp');
const ctxWarp = canvasWarp.getContext('2d');

const statusEl = document.getElementById('status');
const btnReset = document.getElementById('btnReset');
const btnBase = document.getElementById('btnBase');
const btnDetect = document.getElementById('btnDetect');
const btnClearScore = document.getElementById('btnClearScore');

let cvReady = false;
let loopStarted = false;
let points = [];
let perspectiveMatrix = null;
let baseGrayMat = null;
let totalScore = 0;

const WARP_SIZE = 500;
const CENTER = WARP_SIZE / 2;
const BOARD_RADIUS = 220;

const SECTORS = [
  20, 1, 18, 4, 13, 6, 10, 15, 2, 17,
  3, 19, 7, 16, 8, 11, 14, 9, 12, 5
];

window.addEventListener('DOMContentLoaded', startCamera);

function onOpenCvReady() {
  cvReady = true;
  if (points.length === 4) {
    computeHomography();
    btnBase.disabled = false;
  }
  updateStatus();
}

function updateStatus() {
  if (!cvReady) {
    statusEl.textContent = 'Câmera ativa (Carregando OpenCV...)';
    return;
  }
  statusEl.classList.add('ready');
  if (points.length < 4) {
    statusEl.textContent = `Marque 4 pontos (${points.length}/4)`;
  } else if (!baseGrayMat) {
    statusEl.textContent = 'Calibrado! Salve o fundo limpo';
  } else {
    statusEl.textContent = 'Pronto! Jogue o dardo';
  }
}

async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false
    });
    attachStream(stream);
  } catch (err) {
    try {
      const fallbackStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false
      });
      attachStream(fallbackStream);
    } catch (finalErr) {
      statusEl.textContent = "Erro na câmera: " + finalErr.message;
    }
  }
}

async function attachStream(stream) {
  video.srcObject = stream;
  video.setAttribute("playsinline", true);
  video.muted = true;
  await video.play();

  video.onloadedmetadata = () => {
    if (video.videoWidth && video.videoHeight) {
      canvasCam.width = video.videoWidth;
      canvasCam.height = video.videoHeight;
    }
    iniciarLoop();
  };

  if (video.readyState >= 2) {
    if (video.videoWidth && video.videoHeight) {
      canvasCam.width = video.videoWidth;
      canvasCam.height = video.videoHeight;
    }
    iniciarLoop();
  }
}

function iniciarLoop() {
  if (!loopStarted) {
    loopStarted = true;
    updateStatus();
    requestAnimationFrame(processLoop);
  }
}

canvasCam.addEventListener('pointerdown', (e) => {
  if (points.length >= 4) return;
  const rect = canvasCam.getBoundingClientRect();
  const scaleX = canvasCam.width / rect.width;
  const scaleY = canvasCam.height / rect.height;
  const x = (e.clientX - rect.left) * scaleX;
  const y = (e.clientY - rect.top) * scaleY;

  points.push({ x, y });
  updateStatus();

  if (points.length === 4 && cvReady) {
    computeHomography();
    btnBase.disabled = false;
    updateStatus();
  }
});

function computeHomography() {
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

function processLoop() {
  if (video.videoWidth && video.videoHeight && canvasCam.width !== video.videoWidth) {
    canvasCam.width = video.videoWidth;
    canvasCam.height = video.videoHeight;
  }

  ctxCam.clearRect(0, 0, canvasCam.width, canvasCam.height);

  points.forEach((pt, idx) => {
    ctxCam.beginPath();
    ctxCam.arc(pt.x, pt.y, 12, 0, Math.PI * 2);
    ctxCam.fillStyle = '#ef4444';
    ctxCam.fill();
    ctxCam.fillStyle = '#fff';
    ctxCam.font = 'bold 18px sans-serif';
    ctxCam.fillText(idx + 1, pt.x + 15, pt.y + 6);
  });

  if (cvReady && perspectiveMatrix && video.readyState >= 2) {
    let tempCanvas = document.createElement('canvas');
    tempCanvas.width = canvasCam.width;
    tempCanvas.height = canvasCam.height;
    tempCanvas.getContext('2d').drawImage(video, 0, 0, tempCanvas.width, tempCanvas.height);

    let src = cv.imread(tempCanvas);
    let dst = new cv.Mat();
    cv.warpPerspective(src, dst, perspectiveMatrix, new cv.Size(WARP_SIZE, WARP_SIZE));
    cv.imshow('canvasWarp', dst);
    drawOverlayGrid();
    src.delete();
    dst.delete();
  }

  requestAnimationFrame(processLoop);
}


function drawOverlayGrid() {
  ctxWarp.strokeStyle = 'rgba(56, 189, 248, 0.45)';
  ctxWarp.lineWidth = 1;

  const ratios = [0.037, 0.094, 0.582, 0.629, 0.953, 1.0];
  ratios.forEach(r => {
    ctxWarp.beginPath();
    ctxWarp.arc(CENTER, CENTER, BOARD_RADIUS * r, 0, Math.PI * 2);
    ctxWarp.stroke();
  });
}

btnBase.addEventListener('click', () => {
  let warpMat = cv.imread(canvasWarp);
  if (baseGrayMat) baseGrayMat.delete();
  baseGrayMat = new cv.Mat();
  cv.cvtColor(warpMat, baseGrayMat, cv.COLOR_RGBA2GRAY);
  cv.GaussianBlur(baseGrayMat, baseGrayMat, new cv.Size(5, 5), 0);
  warpMat.delete();

  btnDetect.disabled = false;
  updateStatus();
});

btnDetect.addEventListener('click', () => {
  if (!baseGrayMat) return;

  let currentMat = cv.imread(canvasWarp);
  let currentGray = new cv.Mat();
  let diff = new cv.Mat();
  let thresh = new cv.Mat();

  cv.cvtColor(currentMat, currentGray, cv.COLOR_RGBA2GRAY);
  cv.GaussianBlur(currentGray, currentGray, new cv.Size(5, 5), 0);

  cv.absdiff(baseGrayMat, currentGray, diff);
  cv.threshold(diff, thresh, 35, 255, cv.THRESH_BINARY);

  let contours = new cv.MatVector();
  let hierarchy = new cv.Mat();
  cv.findContours(thresh, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

  let bestTip = null;
  let minDistToCenter = Infinity;

  for (let i = 0; i < contours.size(); ++i) {
    let cnt = contours.get(i);
    if (cv.contourArea(cnt) > 40) {
      for (let j = 0; j < cnt.data32S.length; j += 2) {
        let px = cnt.data32S[j];
        let py = cnt.data32S[j + 1];
        let dist = Math.hypot(px - CENTER, py - CENTER);
        if (dist < minDistToCenter) {
          minDistToCenter = dist;
          bestTip = { x: px, y: py };
        }
      }
    }
    cnt.delete();
  }

  if (bestTip) {
    const result = calculateDartScore(bestTip.x, bestTip.y);
    document.getElementById('lastThrow').textContent = result.label;
    document.getElementById('lastPoints').textContent = result.score;
    totalScore += result.score;
    document.getElementById('totalPoints').textContent = totalScore;

    baseGrayMat.delete();
    baseGrayMat = currentGray.clone();
  } else {
    statusEl.textContent = 'Nenhum dardo detectado. Tente iluminar melhor.';
  }

  currentMat.delete();
  currentGray.delete();
  diff.delete();
  thresh.delete();
  contours.delete();
  hierarchy.delete();
});

function calculateDartScore(x, y) {
  const dx = x - CENTER;
  const dy = y - CENTER;
  const rRatio = Math.hypot(dx, dy) / BOARD_RADIUS;

  if (rRatio <= 0.037) return { label: 'BULLSEYE (50)', score: 50 };
  if (rRatio <= 0.094) return { label: 'OUTER BULL (25)', score: 25 };
  if (rRatio > 1.0) return { label: 'FORA DO ALVO', score: 0 };

  let angle = Math.atan2(dy, dx) * (180 / Math.PI) + 90;
  if (angle < 0) angle += 360;

  const sectorIndex = Math.floor(((angle + 9) % 360) / 18);
  const baseNumber = SECTORS[sectorIndex];

  if (rRatio >= 0.582 && rRatio <= 0.629) {
    return { label: `TRIPLE ${baseNumber}`, score: baseNumber * 3 };
  }
  if (rRatio >= 0.953 && rRatio <= 1.0) {
    return { label: `DOUBLE ${baseNumber}`, score: baseNumber * 2 };
  }
  return { label: `SINGLE ${baseNumber}`, score: baseNumber };
}

btnReset.addEventListener('click', () => {
  points = [];
  if (perspectiveMatrix) {
    perspectiveMatrix.delete();
    perspectiveMatrix = null;
  }
  btnBase.disabled = true;
  btnDetect.disabled = true;
  ctxWarp.clearRect(0, 0, WARP_SIZE, WARP_SIZE);
  updateStatus();
});

btnClearScore.addEventListener('click', () => {
  totalScore = 0;
  document.getElementById('lastThrow').textContent = '--';
  document.getElementById('lastPoints').textContent = '0';
  document.getElementById('totalPoints').textContent = '0';
});
