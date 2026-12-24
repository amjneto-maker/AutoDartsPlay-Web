<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>AutoDarts Web - Pro</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>

  <header>
    <h1>AutoDarts Web</h1>
    <div id="camStatus" class="status-badge">Iniciando câmera...</div>
  </header>

  <main>
    <video id="videoInput" autoplay playsinline muted style="display: none;"></video>

    <!-- Configuração Rápida de Jogo -->
    <div class="game-setup">
      <select id="gameMode">
        <option value="501">Modo 501</option>
        <option value="301">Modo 301</option>
        <option value="free">Treino Livre</option>
      </select>
      <select id="playerCount">
        <option value="1">1 Jogador</option>
        <option value="2">2 Jogadores</option>
      </select>
      <label class="toggle-auto">
        <input type="checkbox" id="autoDetectToggle" checked>
        Detecção Automática
      </label>
      <label class="slider-box">
        Sensibilidade: <input type="range" id="sensitivitySlider" min="25" max="90" value="55">
      </label>
      <label class="slider-box">
        Zoom: <span id="zoomLabel">1.0x</span>
        <input type="range" id="zoomSlider" min="1" max="3" step="0.1" value="1" oninput="setCameraZoom(this.value)">
      </label>

      <button id="btnNewGame" class="btn primary small">Novo Jogo</button>
    </div>

    <!-- Abas de alternância (visível apenas no mobile) -->
    <div class="mobile-view-tabs">
      <button id="tabCamBtn" class="view-tab active" onclick="setMobileCanvasView('cam')">1. Câmera (Calibrar)</button>
      <button id="tabWarpBtn" class="view-tab" onclick="setMobileCanvasView('warp')">2. Alvo Calibrado</button>
    </div>

    <!-- Quadros de Câmera e Visão Calibrada (Lado a lado no PC; unificado com alternância no Mobile) -->
    <div class="canvas-grid">
      <div id="camCard" class="card">
        <h3>1. Câmera (Marque 4 pontos na borda externa)</h3>
        <p class="hint">Ordem: <strong>1º Topo (20)</strong> → <strong>2º Direita (6)</strong> → <strong>3º Base (3)</strong> → <strong>4º Esquerda (11)</strong></p>
        <div class="canvas-wrapper">
          <canvas id="canvasCam"></canvas>
        </div>
      </div>

      <div id="warpCard" class="card mobile-hidden-view">
        <h3>2. Visão Calibrada & Ponta Detectada</h3>
        <p class="hint">O ponto verde indica exatamente onde a ponta foi registrada.</p>
        <div class="canvas-wrapper">
          <canvas id="canvasWarp" width="500" height="500"></canvas>
        </div>
      </div>
    </div>

    <div class="controls">
      <button id="btnReset" class="btn secondary">Limpar Pontos</button>
      <button id="btnBase" class="btn primary" disabled>Salvar Fundo Limpo</button>
      <button id="btnDetect" class="btn success" disabled>Detectar Manual</button>
      <button id="btnUndo" class="btn warning" disabled>Desfazer Dardo</button>
    </div>

    <!-- Placar Principal -->
    <div class="scoreboard">
      <!-- Bloco Jogador 1 -->
      <div id="p1Block" class="player-block">
        <div id="p1Card" class="player-card active" onclick="toggleScoreHistory(0)">
          <span id="p1Chevron" class="score-arrow" title="Ver histórico">▾</span>
          <span id="p1NameTop" class="player-name">Jogador 1</span>
          <strong id="p1Score" class="big-score">501</strong>
        </div>

        <!-- Aba retrátil de histórico (só aparece no mobile ao clicar no SCORE) -->
        <div id="p1Drawer" class="score-drawer">
          <div class="profile-header">
            <label class="avatar-circle" title="Clique para adicionar foto">
              <img id="p1AvatarImgMob" src="" alt="" style="display:none;">
              <span id="p1AvatarPlaceholderMob">📷</span>
              <input type="file" accept="image/*" hidden onchange="loadPlayerAvatar(0, event)">
            </label>
            <input type="text" id="p1NameInputMob" class="name-input" value="Jogador 1" oninput="syncPlayerInputs(0, 'name', this.value)">
            <input type="color" id="p1ColorInputMob" class="color-picker" value="#4ade80" onchange="syncPlayerInputs(0, 'color', this.value)">
          </div>
          <div id="p1HistoryListMob" class="history-box">
            <div class="history-empty">Histórico de lançamentos</div>
          </div>
        </div>

        <!-- Sequência de dardos + soma do Jogador 1 -->
        <div id="p1TurnBox" class="player-turn-box">
          <div class="darts-group" id="p1DartsGroup">
            <div id="p1Dart1" class="dart-slot">Dardo 1: --</div>
            <div id="p1Dart2" class="dart-slot">Dardo 2: --</div>
            <div id="p1Dart3" class="dart-slot">Dardo 3: --</div>
          </div>
          <div class="player-sum-line">
            <span>Soma da Rodada:</span>
            <strong id="p1TurnSum">0</strong>
          </div>
        </div>
      </div>

      <!-- Bloco Jogador 2 -->
      <div id="p2Block" class="player-block">
        <div id="p2Card" class="player-card" onclick="toggleScoreHistory(1)">
          <span id="p2Chevron" class="score-arrow" title="Ver histórico">▾</span>
          <span id="p2NameTop" class="player-name">Jogador 2</span>
          <strong id="p2Score" class="big-score">501</strong>
        </div>

        <!-- Aba retrátil de histórico (só aparece no mobile ao clicar no SCORE) -->
        <div id="p2Drawer" class="score-drawer">
          <div class="profile-header">
            <label class="avatar-circle" title="Clique para adicionar foto">
              <img id="p2AvatarImgMob" src="" alt="" style="display:none;">
              <span id="p2AvatarPlaceholderMob">📷</span>
              <input type="file" accept="image/*" hidden onchange="loadPlayerAvatar(1, event)">
            </label>
            <input type="text" id="p2NameInputMob" class="name-input" value="Jogador 2" oninput="syncPlayerInputs(1, 'name', this.value)">
            <input type="color" id="p2ColorInputMob" class="color-picker" value="#ef4444" onchange="syncPlayerInputs(1, 'color', this.value)">
          </div>
          <div id="p2HistoryListMob" class="history-box">
            <div class="history-empty">Histórico de lançamentos</div>
          </div>
        </div>

        <!-- Sequência de dardos + soma do Jogador 2 -->
        <div id="p2TurnBox" class="player-turn-box">
          <div class="darts-group" id="p2DartsGroup">
            <div id="p2Dart1" class="dart-slot">Dardo 1: --</div>
            <div id="p2Dart2" class="dart-slot">Dardo 2: --</div>
            <div id="p2Dart3" class="dart-slot">Dardo 3: --</div>
          </div>
          <div class="player-sum-line">
            <span>Soma da Rodada:</span>
            <strong id="p2TurnSum">0</strong>
          </div>
        </div>
      </div>
    </div>

    <!-- Barra de Status do Jogo (Sempre abaixo do placar) -->
    <div id="status" class="status-badge game-status-bar">Vez de Jogador 1 • Lance o 1º dardo</div>

    <!-- Grade Inferior em 3 Colunas (No mobile, apenas o Teclado aparece por último) -->
    <div class="bottom-arena">
      <!-- Coluna Jogador 1 (Desktop) -->
      <div id="p1HistoryPanel" class="player-side-panel">
        <div class="profile-header">
          <label class="avatar-circle" title="Clique para adicionar foto">
            <img id="p1AvatarImg" src="" alt="" style="display:none;">
            <span id="p1AvatarPlaceholder">📷</span>
            <input type="file" accept="image/*" hidden onchange="loadPlayerAvatar(0, event)">
          </label>
          <input type="text" id="p1NameInput" class="name-input" value="Jogador 1" oninput="syncPlayerInputs(0, 'name', this.value)">
          <input type="color" id="p1ColorInput" class="color-picker" value="#4ade80" onchange="syncPlayerInputs(0, 'color', this.value)" title="Cor do Jogador 1">
        </div>
        <div id="p1HistoryList" class="history-box">
          <div class="history-empty">Histórico de lançamentos</div>
        </div>
      </div>

      <!-- Coluna Central: Teclado (Fica por último no mobile) -->
      <div class="keypad-panel">
        <div class="keypad-modifiers">
          <button id="modSingle" class="mod-btn active" onclick="setMultiplier(1)">Single (1x)</button>
          <button id="modDouble" class="mod-btn" onclick="setMultiplier(2)">Double (D)</button>
          <button id="modTriple" class="mod-btn" onclick="setMultiplier(3)">Triple (T)</button>
          <button class="mod-btn bull-25" onclick="manualHit(25, 1)">25 (Verde)</button>
          <button class="mod-btn bull-50" onclick="manualHit(25, 2)">50 (Bull)</button>
          <button class="mod-btn miss-btn" onclick="manualHit(0, 1)">Fora (0)</button>
        </div>
        <div id="numberGrid" class="number-grid"></div>
        <div class="turn-total-center">
          <span>Soma da Rodada:</span>
          <strong id="turnSum">0</strong>
        </div>
      </div>

      <!-- Coluna Jogador 2 (Desktop) -->
      <div id="p2HistoryPanel" class="player-side-panel">
        <div class="profile-header">
          <label class="avatar-circle" title="Clique para adicionar foto">
            <img id="p2AvatarImg" src="" alt="" style="display:none;">
            <span id="p2AvatarPlaceholder">📷</span>
            <input type="file" accept="image/*" hidden onchange="loadPlayerAvatar(1, event)">
          </label>
          <input type="text" id="p2NameInput" class="name-input" value="Jogador 2" oninput="syncPlayerInputs(1, 'name', this.value)">
          <input type="color" id="p2ColorInput" class="color-picker" value="#ef4444" onchange="syncPlayerInputs(1, 'color', this.value)" title="Cor do Jogador 2">
        </div>
        <div id="p2HistoryList" class="history-box">
          <div class="history-empty">Histórico de lançamentos</div>
        </div>
      </div>
    </div>
  </main>

  <!-- Motor de detecção e calibração em JavaScript puro. -->
  <script src="script.js" defer></script>
</body>
</html>
