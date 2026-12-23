const video = document.getElementById('videoInput');
const canvasCam = document.getElementById('canvasCam');
const ctxCam = canvasCam.getContext('2d');
const canvasWarp = document.getElementById('canvasWarp');
const ctxWarp = canvasWarp.getContext('2d');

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
let loopStarted = false;
let points = [];
let perspectiveMatrix = null;

// Matrizes de visão computacional
let cleanBoardMat = null;
let baseGrayMat = null;
let prevFrameGray = null;

// Controle de estado automático
let autoState = 'IDLE';
let stableFrames = 0;
let cooldownFrames = 0;
let detectedTips = [];

// Estado do Jogo
let gameMode = '501';
let numPlayers = 1;
let currentPlayer = 0;
let scores = new Array(501, 501);
let turnStartScore = 501;
let currentTurnDarts = [];
let historyStack = [];

const WARP_SIZE = 500;
const CENTER = WARP_SIZE / 2;
const BOARD_RADIUS = 220;

const SECTORS = [
  20, 1, 18, 4, 13, 6, 10, 15, 2, 17,
  3, 19, 7, 16, 8, 11, 14, 9, 12, 5
];

window.addEventListener('DOMContentLoaded', () => {
  startCamera();
  initGame();
  buildKeypad();
  updatePlayerAppearance();
});

function onOpenCvReady() {
  cvReady = true;
  if (points.length === 4) {
    computeHomography();
    btnBase.disabled = false;
  }
  updateStatus();
}

function updateStatus(customText = null, type = 'ready') {
  if (customText) {
    statusEl.textContent = customText;
    statusEl.className = `status-badge ${type}`;
    return;
  }
  if (!cvReady) {
    statusEl.textContent = 'Câmera ativa (Carregando OpenCV...)';
    statusEl.className = 'status-badge';
    return;
  }
  if (points.length < 4) {
    statusEl.textContent = `Marque 4 pontos (${points.length}/4)`;
    statusEl.className = 'status-badge ready';
  } else if (!baseGrayMat) {
    statusEl.textContent = 'Calibrado! Clique em "Salvar Fundo Limpo"';
    statusEl.className = 'status-badge ready';
  } else {
    statusEl.textContent = `Pronto! Vez do Jogador ${currentPlayer + 1}`;
    statusEl.className = 'status-badge ready';
  }
}

async function startCamera() {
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
      updateStatus('Erro na câmera: ' + e.message, 'busy');
    }
  }
}

async function attachStream(stream) {
  video.srcObject = stream;
  await video.play();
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

  // Verifica se clicou/tocou perto de algum ponto já existente (raio de 35px para facilitar no dedo)
  for (let i = 0; i < points.length; i++) {
    const pt = points.at(i);
    if (Math.hypot(pos.x - pt.x, pos.y - pt.y) < 35) {
      draggingPointIndex = i;
      canvasCam.setPointerCapture(e.pointerId);
      return;
    }
  }

  // Se ainda não marcou os 4 pontos, cria um novo
  if (points.length < 4) {
    points.push(pos);
    if (points.length === 4 && cvReady) {
      computeHomography();
      btnBase.disabled = false;
    }
    updateStatus();
  }
});

canvasCam.addEventListener('pointermove', (e) => {
  if (draggingPointIndex === -1) return;
  const pos = getCanvasCoordinates(e);
  points[draggingPointIndex] = pos;

  // Recalcula a perspectiva ao vivo enquanto você arrasta o ponto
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
  if (video.readyState >= 2) {
    ctxCam.drawImage(video, 0, 0, canvasCam.width, canvasCam.height);
  }

    points.forEach((pt, idx) => {
    ctxCam.beginPath();
    ctxCam.arc(pt.x, pt.y, 14, 0, Math.PI * 2);
    ctxCam.fillStyle = '#ef4444';
    ctxCam.fill();
    ctxCam.lineWidth = 2;
    ctxCam.strokeStyle = '#ffffff';
    ctxCam.stroke();

    // Centraliza o número exatamente dentro da bolinha
    ctxCam.fillStyle = '#ffffff';
    ctxCam.font = 'bold 15px sans-serif';
    ctxCam.textAlign = 'center';
    ctxCam.textBaseline = 'middle';
    ctxCam.fillText(idx + 1, pt.x, pt.y + 1);
  });


  if (cvReady && perspectiveMatrix && video.readyState >= 2) {
    let src = cv.imread(canvasCam);
    let dst = new cv.Mat();
    cv.warpPerspective(src, dst, perspectiveMatrix, new cv.Size(WARP_SIZE, WARP_SIZE));
    cv.imshow('canvasWarp', dst);
    drawOverlayGrid();

    if (baseGrayMat && autoDetectToggle.checked) {
      runAutoDetection(dst);
    }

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

  // Desenha as pontas detectadas na rodada atual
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

btnBase.addEventListener('click', () => {
  let warpMat = cv.imread(canvasWarp);
  if (cleanBoardMat) cleanBoardMat.delete();
  if (baseGrayMat) baseGrayMat.delete();
  if (prevFrameGray) prevFrameGray.delete();

  cleanBoardMat = getProcessedGray(warpMat);
  baseGrayMat = cleanBoardMat.clone();
  prevFrameGray = cleanBoardMat.clone();
  warpMat.delete();

  detectedTips = [];
  autoState = 'IDLE';
  btnDetect.disabled = false;
  updateStatus();
});

// Lógica de Detecção 100% Automática
function runAutoDetection(currentRgbaMat) {
  if (cooldownFrames > 0) {
    cooldownFrames--;
    return;
  }

  let currentGray = getProcessedGray(currentRgbaMat);
  let motionDiff = new cv.Mat();
  let motionThresh = new cv.Mat();

  // Usa o valor do slider de sensibilidade
  const threshVal = parseInt(document.getElementById('sensitivitySlider').value, 10);

  cv.absdiff(prevFrameGray, currentGray, motionDiff);
  cv.threshold(motionDiff, motionThresh, threshVal, 255, cv.THRESH_BINARY);
  let motionPixels = cv.countNonZero(motionThresh);

  prevFrameGray.delete();
  prevFrameGray = currentGray.clone();
  motionDiff.delete();
  motionThresh.delete();

  // Exige movimento claro de entrada do dardo ou mão
  if (motionPixels > 1200) {
    autoState = 'MOVING';
    stableFrames = 0;
    updateStatus('Movimento detectado...', 'busy');
    currentGray.delete();
    return;
  }

  if (autoState === 'MOVING') {
    stableFrames++;
    // Aguarda ~25 frames (~0.8s) totalmente parado para evitar leitura enquanto o dardo vibra
    if (stableFrames >= 25) {
      autoState = 'IDLE';
      stableFrames = 0;

      let cleanDiff = new cv.Mat();
      let cleanThresh = new cv.Mat();
      cv.absdiff(cleanBoardMat, currentGray, cleanDiff);
      cv.threshold(cleanDiff, cleanThresh, threshVal, 255, cv.THRESH_BINARY);
      let totalChangedPixels = cv.countNonZero(cleanThresh);
      cleanDiff.delete();
      cleanThresh.delete();

      if (totalChangedPixels < 450 && currentTurnDarts.length > 0) {
        baseGrayMat.delete();
        baseGrayMat = currentGray.clone();
        nextTurn();
        cooldownFrames = 45;
      } else {
        detectDartFromMat(currentGray, threshVal);
        cooldownFrames = 40;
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

  let contours = new cv.MatVector();
  let hierarchy = new cv.Mat();
  cv.findContours(thresh, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

  let bestContour = null;
  let maxArea = 0;

  for (let i = 0; i < contours.size(); ++i) {
    let cnt = contours.get(i);
    let area = cv.contourArea(cnt);

    // Filtro de formato: um dardo é alongado (evita manchas redondas de luz/sombra)
    let rect = cv.boundingRect(cnt);
    let maxSide = Math.max(rect.width, rect.height);
    let minSide = Math.max(1, Math.min(rect.width, rect.height));
    let elongation = maxSide / minSide;

    if (area > 220 && elongation >= 1.6 && area > maxArea) {
      maxArea = area;
      if (bestContour) bestContour.delete();
      bestContour = cnt.clone();
    }
    cnt.delete();
  }

  if (bestContour) {
    const tip = extractDartTip(bestContour);
    bestContour.delete();

        if (tip) {
      const result = calculateDartScore(tip.x, tip.y);
      // Salva o histórico ANTES de adicionar a nova bolinha e o novo dardo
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


// Separa as duas extremidades do contorno do dardo e escolhe a mais fina (ponta)
function extractDartTip(contour) {
  let pts = [];
  for (let j = 0; j < contour.data32S.length; j += 2) {
    pts.push({ x: contour.data32S[j], y: contour.data32S[j + 1] });
  }
  if (pts.length < 5) return null;

  // Acha os dois pontos mais distantes entre si no contorno (extremidades do dardo)
  let pA = pts.at(0), pB = pts.at(0), maxDist = 0;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      let d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
      if (d > maxDist) {
        maxDist = d;
        pA = pts[i];
        pB = pts[j];
      }
    }
  }

  // Conta quantos pontos do contorno ficam próximos de cada extremidade (raio 18px)
  // A pena do dardo é larga (muitos pontos); a ponta é fina (poucos pontos)
  let countA = 0, countB = 0;
  pts.forEach(p => {
    if (Math.hypot(p.x - pA.x, p.y - pA.y) < 18) countA++;
    if (Math.hypot(p.x - pB.x, p.y - pB.y) < 18) countB++;
  });

  return countA <= countB ? pA : pB;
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

// --- LÓGICA DO PLACAR (501 / 301 / LIVRE) ---

let playerTurnHistory = new Array(new Array(), new Array());

function loadPlayerAvatar(playerIdx, event) {
  const file = event.target.files.item(0);
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(e) {
    const img = document.getElementById(playerIdx === 0 ? 'p1AvatarImg' : 'p2AvatarImg');
    const ph = document.getElementById(playerIdx === 0 ? 'p1AvatarPlaceholder' : 'p2AvatarPlaceholder');
    img.src = e.target.result;
    img.style.display = 'block';
    ph.style.display = 'none';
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

  document.getElementById('p1NameInput').style.color = p1Color;
  document.getElementById('p2NameInput').style.color = p2Color;

  document.querySelector('#p1HistoryPanel .avatar-circle').style.borderColor = p1Color;
  document.querySelector('#p2HistoryPanel .avatar-circle').style.borderColor = p2Color;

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
  scores = new Array(startVal, startVal);
  turnStartScore = startVal;
  currentTurnDarts = new Array();
  detectedTips = new Array();
  historyStack = new Array();
  playerTurnHistory = new Array(new Array(), new Array());

  const isSingle = numPlayers === 1;
  document.getElementById('p2Card').classList.toggle('hidden-player', isSingle);
  document.getElementById('p2DartsGroup').classList.toggle('hidden-player', isSingle);
  document.getElementById('p2HistoryPanel').classList.toggle('hidden-player', isSingle);

  updateScoreUI();
  updatePlayerAppearance();
  updateStatus();
}

function registerThrow(result) {
  historyStack.push({
    player: currentPlayer,
    scores: new Array(scores.at(0), scores.at(1)),
    darts: [...currentTurnDarts],
    tips: detectedTips.map(t => ({ x: t.x, y: t.y })),
    pHistory: new Array([...playerTurnHistory.at(0)], [...playerTurnHistory.at(1)])
  });
  btnUndo.disabled = false;

  currentTurnDarts.push(result);

  if (gameMode === 'free') {
    scores[currentPlayer] = scores.at(currentPlayer) + result.score;
  } else {
    let remaining = scores.at(currentPlayer) - result.score;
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

  if (currentTurnDarts.length === 3) {
    saveCompletedTurnToHistory(false);
    updateStatus('3 dardos jogados! Retire os dardos do alvo.', 'busy');
  } else {
    updateStatus(`Registrou ${result.label}! Jogue o próximo.`);
  }
  updateScoreUI();
}

function saveCompletedTurnToHistory(isBust) {
  const labels = currentTurnDarts.map(d => d.label.split(' ').at(0));
  const totalTurn = isBust ? 0 : currentTurnDarts.reduce((acc, d) => acc + d.score, 0);
  const entryText = `${labels.join(' - ')} = ${isBust ? 'BUST (0)' : totalTurn}`;
  playerTurnHistory.at(currentPlayer).unshift(entryText);
}

function nextTurn() {
  currentTurnDarts = new Array();
  detectedTips = new Array();
  if (numPlayers === 2) {
    currentPlayer = currentPlayer === 0 ? 1 : 0;
  }
  turnStartScore = scores.at(currentPlayer);
  updateScoreUI();
  updatePlayerAppearance();
  updateStatus();
}

function updateScoreUI() {
  document.getElementById('p1Score').textContent = scores.at(0);
  document.getElementById('p2Score').textContent = scores.at(1);

  for (let p = 0; p < 2; p++) {
    const prefix = p === 0 ? 'p1' : 'p2';
    for (let i = 0; i < 3; i++) {
      const slot = document.getElementById(`${prefix}Dart${i + 1}`);
      if (currentPlayer === p && currentTurnDarts.at(i)) {
        slot.textContent = `Dardo ${i + 1}: ${currentTurnDarts.at(i).label}`;
      } else {
        slot.textContent = `Dardo ${i + 1}: --`;
      }
    }

    const histBox = document.getElementById(`${prefix}HistoryList`);
    const list = playerTurnHistory.at(p);
    if (list.length === 0) {
      histBox.innerHTML = '<div class="history-empty">Histórico de lançamentos</div>';
    } else {
      histBox.innerHTML = list.map((item, idx) =>
        `<div class="history-item"><span>R${list.length - idx}:</span><span>${item}</span></div>`
      ).join('');
    }
  }

  const sum = currentTurnDarts.reduce((acc, d) => acc + d.score, 0);
  document.getElementById('turnSum').textContent = sum;
  updatePlayerAppearance();
}

btnUndo.addEventListener('click', () => {
  if (historyStack.length === 0) return;
  const last = historyStack.pop();
  currentPlayer = last.player;
  scores = last.scores;
  currentTurnDarts = last.darts;
  detectedTips = last.tips.map(t => ({ x: t.x, y: t.y }));
  playerTurnHistory = last.pHistory;
  btnUndo.disabled = historyStack.length === 0;
  updateScoreUI();
  updateStatus('Último dardo desfeito.');
});


btnNewGame.addEventListener('click', initGame);

btnReset.addEventListener('click', () => {
  points = [];
  if (perspectiveMatrix) {
    perspectiveMatrix.delete();
    perspectiveMatrix = null;
  }
  if (baseGrayMat) {
    baseGrayMat.delete();
    baseGrayMat = null;
  }
  detectedTips = [];
  btnBase.disabled = true;
  btnDetect.disabled = true;
  ctxWarp.clearRect(0, 0, WARP_SIZE, WARP_SIZE);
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

  // Se completou os 3 dardos manuais (e o jogo não acabou), inicia a próxima rodada em 1.2s
  if (currentTurnDarts.length === 3 && scores[currentPlayer] !== 0) {
    setTimeout(() => {
      if (currentTurnDarts.length === 3) {
        nextTurn();
      }
    }, 1200);
  }
}

