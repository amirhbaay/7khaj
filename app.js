/**
 * Chahar Barg 11 - Turn-Strict Interactive UI Controller
 * Guarantees strict turn enforcement, zero-layout-shift turn spotlight,
 * 2-stage bot reveal, LZ-String persistence/backup, and offline PWA support.
 */
(function (global) {
  'use strict';

  let appState = null;
  let appSettings = {
    theme: 'light',
    playerCount: 2,
    targetScore: 62,
    muted: false
  };

  let selectedTableCardIds = new Set();
  let botTimer = null;
  let botStageTimer = null;
  let botPreviewState = null; // { playerIndex, playerName, card, captureCards }
  let isTurnBusy = false; // Strict lock during move execution or bot animation
  let deferredInstallPrompt = null;

  function toPersianDigits(val) {
    if (val === null || val === undefined) return '';
    const map = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
    return String(val).replace(/\d/g, d => map[Number(d)]);
  }

  function isHumanTurn() {
    return Boolean(
      appState &&
      appState.phase === 'PLAYING' &&
      appState.currentTurnIndex === 0 &&
      !isTurnBusy &&
      !botPreviewState
    );
  }

  function showToast(msg, isSur = false) {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    // Keep max 2 toasts to avoid clutter
    while (container.children.length >= 2) {
      container.removeChild(container.firstChild);
    }
    const el = document.createElement('div');
    el.className = 'toast-banner' + (isSur ? ' sur-toast' : '');
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, isSur ? 2800 : 2100);
  }

  function notifyOutOfTurn() {
    if (!appState) return;
    if (appState.phase !== 'PLAYING') {
      openRoundSummaryModal();
      return;
    }
    const activePlayer = appState.players[appState.currentTurnIndex];
    const handEl = document.getElementById('humanHandContainer');
    if (handEl) {
      handEl.classList.remove('shake-reject');
      void handEl.offsetWidth;
      handEl.classList.add('shake-reject');
    }
    showToast(`الان نوبت شما نیست — نوبت ${activePlayer ? activePlayer.name : 'حریف'}`);
  }

  function applyTheme(theme) {
    appSettings.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', appSettings.theme);
    const btn = document.getElementById('btnThemeToggle');
    if (btn) {
      btn.textContent = appSettings.theme === 'dark' ? '☀️' : '🌙';
    }
    saveSilently();
  }

  function saveSilently() {
    if (typeof LZStorage === 'undefined') return;
    LZStorage.save(LZStorage.keys.SETTINGS, appSettings);
    if (appState) {
      LZStorage.save(LZStorage.keys.GAME_STATE, appState);
    }
  }

  function createMiniCardChipHtml(card) {
    if (!card) return '';
    const suitMeta = PasurEngine.SUIT_INFO[card.suit];
    return `<span class="mini-card-chip suit-${suitMeta.color}">${card.label}${suitMeta.symbol}</span>`;
  }

  function doesHandCardMatchSelection(handCard) {
    if (selectedTableCardIds.size === 0 || !appState) return false;
    const validOptions = PasurEngine.findAllValidCaptureOptions(handCard, appState.tableCards);
    return validOptions.some(opt =>
      opt.length === selectedTableCardIds.size &&
      opt.every(c => selectedTableCardIds.has(c.id))
    );
  }

  function createCardElement(card, options = {}) {
    const suitMeta = PasurEngine.SUIT_INFO[card.suit];
    const el = document.createElement('div');

    el.className = [
      'playing-card',
      `suit-${suitMeta.color}`,
      options.canCapture ? 'can-capture' : '',
      options.readyMatch ? 'ready-match' : '',
      options.isSelectedOnTable ? 'table-selected' : '',
      options.isBotCapturing ? 'bot-capturing-card' : ''
    ].filter(Boolean).join(' ');

    el.setAttribute('data-card-id', card.id);
    if (options.isHandCard && !isHumanTurn()) {
      el.setAttribute('aria-disabled', 'true');
    }

    el.innerHTML = `
      <div class="card-corner top">
        <span class="card-rank">${card.label}</span>
        <span class="card-suit-small">${suitMeta.symbol}</span>
      </div>
      <div class="card-center-suit">${suitMeta.symbol}</div>
      <div class="card-corner bottom">
        <span class="card-rank">${card.label}</span>
        <span class="card-suit-small">${suitMeta.symbol}</span>
      </div>
    `;

    if (typeof options.onClick === 'function') {
      if (options.isHandCard) {
        el.addEventListener('mouseenter', () => {
          if (isHumanTurn()) highlightCapturableOnTable(card);
        });
        el.addEventListener('mouseleave', () => clearHoverHighlights());
      }
      el.addEventListener('click', () => {
        clearHoverHighlights();
        options.onClick(card);
      });
    }

    return el;
  }

  function highlightCapturableOnTable(handCard) {
    clearHoverHighlights();
    if (!isHumanTurn() || selectedTableCardIds.size > 0) return;
    const options = PasurEngine.findAllValidCaptureOptions(handCard, appState.tableCards);
    if (options.length === 0) return;

    const targetIds = new Set();
    for (const subset of options) {
      for (const c of subset) targetIds.add(c.id);
    }

    const tableContainer = document.getElementById('tableCardsContainer');
    if (!tableContainer) return;
    tableContainer.querySelectorAll('.playing-card').forEach(el => {
      if (targetIds.has(el.getAttribute('data-card-id'))) {
        el.classList.add('highlight-target');
      }
    });
  }

  function clearHoverHighlights() {
    const tableContainer = document.getElementById('tableCardsContainer');
    if (!tableContainer) return;
    tableContainer.querySelectorAll('.highlight-target').forEach(el => {
      el.classList.remove('highlight-target');
    });
  }

  function toggleTableCardSelection(tableCard) {
    if (!isHumanTurn()) {
      notifyOutOfTurn();
      return;
    }
    SoundFX.playTap();
    if (selectedTableCardIds.has(tableCard.id)) {
      selectedTableCardIds.delete(tableCard.id);
    } else {
      selectedTableCardIds.add(tableCard.id);
    }
    renderGame();
  }

  function renderTurnStatusPill() {
    const pill = document.getElementById('turnStatusPill');
    if (!pill || !appState) return;

    pill.className = 'turn-status-pill';

    if (appState.phase !== 'PLAYING') {
      pill.classList.add('opp-turn');
      pill.textContent = appState.phase === 'MATCH_OVER' ? '🏆 پایان بازی — مشاهده نتیجه' : '📊 پایان دست — آماده دست بعدی';
      return;
    }

    if (botPreviewState) {
      pill.classList.add('bot-spotlight');
      const playedChip = createMiniCardChipHtml(botPreviewState.card);
      if (botPreviewState.captureCards.length > 0) {
        const capChips = botPreviewState.captureCards.map(createMiniCardChipHtml).join(' ');
        pill.innerHTML = `<span>${botPreviewState.playerName} بازی کرد:</span> ${playedChip} <span>⬅ برداشت:</span> ${capChips}`;
      } else {
        pill.innerHTML = `<span>${botPreviewState.playerName} روی زمین انداخت:</span> ${playedChip}`;
      }
      return;
    }

    if (isHumanTurn()) {
      pill.classList.add('my-turn');
      if (selectedTableCardIds.size > 0) {
        pill.textContent = '🟡 برگ مکمل از دست خودتان را انتخاب کنید';
      } else {
        pill.textContent = '🟢 نوبت شماست — یک برگ بازی کنید';
      }
    } else {
      pill.classList.add('opp-turn');
      const currentPlayer = appState.players[appState.currentTurnIndex];
      pill.textContent = `⏳ نوبت ${currentPlayer ? currentPlayer.name : 'حریف'}...`;
    }
  }

  function renderGame() {
    if (!appState) return;

    // 1. Mode buttons
    const btn2P = document.getElementById('btnMode2P');
    const btn4P = document.getElementById('btnMode4P');
    if (btn2P && btn4P) {
      btn2P.classList.toggle('active', appState.playerCount === 2);
      btn4P.classList.toggle('active', appState.playerCount === 4);
    }

    // 2. Top Scores & Round Chip
    const scoreUsEl = document.getElementById('scoreTeamUs');
    const scoreThemEl = document.getElementById('scoreTeamThem');
    const roundBadge = document.getElementById('roundBadgeText');
    if (scoreUsEl) scoreUsEl.textContent = toPersianDigits(appState.scores.team0);
    if (scoreThemEl) scoreThemEl.textContent = toPersianDigits(appState.scores.team1);
    if (roundBadge) {
      const isFinal = appState.dealRound === appState.maxDealRounds;
      roundBadge.textContent = isFinal
        ? `دست آخر (${toPersianDigits(appState.dealRound)}/${toPersianDigits(appState.maxDealRounds)})`
        : `دور ${toPersianDigits(appState.dealRound)}/${toPersianDigits(appState.maxDealRounds)}`;
    }

    // 3. Render Opponent / Partner Seats
    renderNonHumanSeats();

    // 4. Fixed Turn & Spotlight Banner
    renderTurnStatusPill();

    // 5. Deck Counter Pill
    const deckCountEl = document.getElementById('deckCountText');
    const deckPillEl = document.getElementById('deckCounterPill');
    if (deckCountEl && deckPillEl) {
      const rem = Array.isArray(appState.deck) ? appState.deck.length : 0;
      deckCountEl.textContent = rem > 0 ? `${toPersianDigits(rem)} برگ` : 'آخرین دست';
      deckPillEl.style.opacity = rem > 0 ? '1' : '0.6';
    }

    // 6. Render Table Cards & Interactive Selection Bar
    const tableContainer = document.getElementById('tableCardsContainer');
    const selectionBar = document.getElementById('selectionBar');
    const selectionSumText = document.getElementById('selectionSumText');
    const roundOverBar = document.getElementById('roundOverActionBar');

    const botCaptureIdSet = new Set(
      botPreviewState ? botPreviewState.captureCards.map(c => c.id) : []
    );

    if (tableContainer) {
      tableContainer.innerHTML = '';
      if (appState.tableCards.length === 0) {
        const emptyCircle = document.createElement('div');
        emptyCircle.className = 'empty-board-circle';
        emptyCircle.textContent = '♣';
        tableContainer.appendChild(emptyCircle);
      } else {
        for (const c of appState.tableCards) {
          const isSelected = selectedTableCardIds.has(c.id);
          const isBotTarget = botCaptureIdSet.has(c.id);
          tableContainer.appendChild(
            createCardElement(c, {
              isSelectedOnTable: isSelected,
              isBotCapturing: isBotTarget,
              onClick: (clickedTableCard) => toggleTableCardSelection(clickedTableCard)
            })
          );
        }
      }
    }

    if (selectionBar && selectionSumText) {
      if (selectedTableCardIds.size > 0 && isHumanTurn()) {
        const selectedCards = appState.tableCards.filter(c => selectedTableCardIds.has(c.id));
        const sumVal = selectedCards.reduce((s, c) => s + c.numericValue, 0);
        const needed = 11 - sumVal;
        selectionBar.classList.remove('hidden');
        if (sumVal > 0 && needed >= 1 && needed <= 10) {
          selectionSumText.textContent = `جمع انتخابی: ${toPersianDigits(sumVal)} (نیاز به ${toPersianDigits(needed)})`;
        } else {
          selectionSumText.textContent = `${toPersianDigits(selectedCards.length)} کارت انتخاب شد`;
        }
      } else {
        selectionBar.classList.add('hidden');
      }
    }

    if (roundOverBar) {
      if (appState.phase !== 'PLAYING') {
        roundOverBar.classList.remove('hidden');
      } else {
        roundOverBar.classList.add('hidden');
      }
    }

    // 7. Render Live Opponents Moves Bar
    renderOpponentsMovesBar();

    // 8. Render Human Hand
    renderHumanSeat();
  }

  function renderOpponentsMovesBar() {
    const barEl = document.getElementById('opponentsMovesBar');
    if (!barEl || !appState) return;

    const lastTrick = appState.trickHistory.length > 0
      ? appState.trickHistory[appState.trickHistory.length - 1]
      : null;

    const badgesHtml = [];
    for (let i = 1; i < appState.playerCount; i++) {
      const p = appState.players[i];
      let lastMoveByPlayer = null;
      for (let tIdx = appState.trickHistory.length - 1; tIdx >= 0; tIdx--) {
        if (appState.trickHistory[tIdx].playerIndex === i) {
          lastMoveByPlayer = appState.trickHistory[tIdx];
          break;
        }
      }

      const isMostRecent = lastTrick && lastTrick.playerIndex === i;

      if (!lastMoveByPlayer) {
        badgesHtml.push(`
          <div class="opp-move-badge">
            <span class="opp-move-name">${p.name}:</span>
            <span class="opp-move-empty">منتظر نوبت</span>
          </div>
        `);
      } else {
        const playedChip = createMiniCardChipHtml(lastMoveByPlayer.playedCard);
        let actionHtml = '';
        if (lastMoveByPlayer.capturedCards.length > 0) {
          const capChips = lastMoveByPlayer.capturedCards.map(createMiniCardChipHtml).join(' ');
          actionHtml = `<span>زد به</span> ${capChips} ${lastMoveByPlayer.isSur ? '🔥' : ''}`;
        } else {
          actionHtml = `<span class="opp-move-empty">(انداخت زمین)</span>`;
        }

        badgesHtml.push(`
          <div class="opp-move-badge ${isMostRecent ? 'just-played' : ''}">
            <span class="opp-move-name">${p.name}:</span>
            ${playedChip}
            ${actionHtml}
          </div>
        `);
      }
    }

    barEl.innerHTML = badgesHtml.join('');
  }

  function renderNonHumanSeats() {
    const topSeat = document.getElementById('seatTopContainer');
    const rightSeat = document.getElementById('seatRightContainer');
    const leftSeat = document.getElementById('seatLeftContainer');

    if (appState.playerCount === 2) {
      if (rightSeat) rightSeat.classList.add('hidden');
      if (leftSeat) leftSeat.classList.add('hidden');
      if (topSeat) topSeat.innerHTML = buildSeatPillHtml(1);
    } else {
      if (rightSeat) {
        rightSeat.classList.remove('hidden');
        rightSeat.innerHTML = buildSeatPillHtml(1);
      }
      if (topSeat) topSeat.innerHTML = buildSeatPillHtml(2);
      if (leftSeat) {
        leftSeat.classList.remove('hidden');
        leftSeat.innerHTML = buildSeatPillHtml(3);
      }
    }
  }

  function buildSeatPillHtml(playerIndex) {
    const p = appState.players[playerIndex];
    const isTurn = appState.currentTurnIndex === playerIndex && appState.phase === 'PLAYING';
    const isDealer = appState.dealerIndex === playerIndex;
    const clubsCount = p.capturedCards.filter(c => c.isClub).length;

    let backs = '';
    for (let i = 0; i < p.hand.length; i++) {
      backs += '<span class="mini-back"></span>';
    }

    return `
      <div class="seat-pill ${isTurn ? 'active-turn' : ''}">
        ${isTurn ? '<span class="turn-dot" aria-hidden="true"></span>' : ''}
        <span class="seat-name">
          ${isDealer ? '👑' : ''} ${p.name}
        </span>
        <span class="seat-meta">
          <span>♣${toPersianDigits(clubsCount)}</span>
          ${p.surCount > 0 ? `<span>🔥${toPersianDigits(p.surCount)}</span>` : ''}
        </span>
        <div class="mini-cards-fan">${backs}</div>
      </div>
    `;
  }

  function renderHumanSeat() {
    const humanZone = document.getElementById('humanSeatZone');
    const handContainer = document.getElementById('humanHandContainer');
    const roleBadgeEl = document.getElementById('humanRoleBadge');
    const statsEl = document.getElementById('humanRoundStats');

    const p0 = appState.players[0];
    const myTurn = isHumanTurn();
    const isDealer = appState.dealerIndex === 0;
    const currentTurnName = appState.players[appState.currentTurnIndex]
      ? appState.players[appState.currentTurnIndex].name
      : '';

    if (humanZone) {
      humanZone.classList.toggle('active-turn', myTurn);
    }
    if (roleBadgeEl) {
      roleBadgeEl.innerHTML = `
        <strong>${isDealer ? '👑 ' : ''}${myTurn ? 'نوبت شما' : `نوبت ${currentTurnName}`}</strong>
      `;
    }
    if (statsEl) {
      const myClubs = p0.capturedCards.filter(c => c.isClub).length;
      statsEl.textContent = `برگ‌ها: ${toPersianDigits(p0.capturedCards.length)} | ♣ خاج: ${toPersianDigits(myClubs)} | 🔥 سور: ${toPersianDigits(p0.surCount)}`;
    }

    if (handContainer) {
      handContainer.classList.toggle('hand-locked', !myTurn);
      handContainer.innerHTML = '';
      for (const card of p0.hand) {
        const validCaptures = myTurn ? PasurEngine.findAllValidCaptureOptions(card, appState.tableCards) : [];
        const matchesSelection = myTurn && doesHandCardMatchSelection(card);

        const cardEl = createCardElement(card, {
          isHandCard: true,
          canCapture: myTurn && validCaptures.length > 0,
          readyMatch: myTurn && matchesSelection,
          onClick: (clickedCard) => handleHumanCardClick(clickedCard)
        });
        handContainer.appendChild(cardEl);
      }
    }
  }

  function handleHumanCardClick(card) {
    if (!isHumanTurn()) {
      notifyOutOfTurn();
      return;
    }

    const validOptions = PasurEngine.findAllValidCaptureOptions(card, appState.tableCards);

    if (selectedTableCardIds.size > 0) {
      const matchedOption = validOptions.find(opt =>
        opt.length === selectedTableCardIds.size &&
        opt.every(c => selectedTableCardIds.has(c.id))
      );
      if (matchedOption) {
        selectedTableCardIds.clear();
        executeMoveAndAdvance(0, card.id, matchedOption.map(c => c.id));
        return;
      }
      selectedTableCardIds.clear();
    }

    if (validOptions.length > 1) {
      openCaptureChoiceModal(card, validOptions);
      return;
    }

    const chosenIds = validOptions.length === 1 ? validOptions[0].map(c => c.id) : [];
    executeMoveAndAdvance(0, card.id, chosenIds);
  }

  function openCaptureChoiceModal(playedCard, validOptions) {
    const modal = document.getElementById('modalCaptureSelector');
    const listContainer = document.getElementById('captureOptionsContainer');
    const titleSpan = document.getElementById('captureModalCardName');
    if (!modal || !listContainer) return;

    if (titleSpan) titleSpan.innerHTML = createMiniCardChipHtml(playedCard);
    listContainer.innerHTML = '';

    validOptions.forEach((subset) => {
      const row = document.createElement('div');
      row.className = 'capture-option-row';
      const chips = subset.map(createMiniCardChipHtml).join(' + ');

      row.innerHTML = `<div class="history-cards">${chips}</div><span>انتخاب ⬅</span>`;
      row.addEventListener('click', () => {
        if (!isHumanTurn()) return;
        closeModal('modalCaptureSelector');
        selectedTableCardIds.clear();
        executeMoveAndAdvance(0, playedCard.id, subset.map(c => c.id));
      });
      listContainer.appendChild(row);
    });

    modal.classList.remove('hidden');
  }

  function executeMoveAndAdvance(playerIndex, cardId, chosenCaptureIds) {
    if (!appState || appState.phase !== 'PLAYING') return;
    if (playerIndex !== appState.currentTurnIndex) return;

    isTurnBusy = true;
    try {
      selectedTableCardIds.clear();
      botPreviewState = null;

      const result = PasurEngine.playTurn(appState, playerIndex, cardId, chosenCaptureIds);

      if (result.isSur) {
        SoundFX.playSurFanfare();
        showToast(`🔥 سور! ${result.trickRecord.playerName} (+۵)`, true);
      } else if (result.trickRecord.capturedCards.length > 0) {
        SoundFX.playCapture();
      } else {
        SoundFX.playCardSlide();
      }

      saveSilently();
      isTurnBusy = false;
      renderGame();

      if (appState.phase === 'ROUND_OVER' || appState.phase === 'MATCH_OVER') {
        SoundFX.playRoundEnd();
        setTimeout(() => openRoundSummaryModal(), 650);
        return;
      }

      scheduleBotTurnIfNeeded();
    } catch (err) {
      isTurnBusy = false;
      console.error(err);
      renderGame();
    }
  }

  /**
   * Two-stage unhurried bot move with strict turn locking:
   * 1. Pause 650ms, then reveal played card & highlight captured table cards in fixed spotlight banner.
   * 2. Hold 900ms so user sees the move, then commit and advance turn.
   */
  function scheduleBotTurnIfNeeded() {
    clearBotTimers();
    if (!appState || appState.phase !== 'PLAYING') return;
    const currentPlayer = appState.players[appState.currentTurnIndex];
    if (!currentPlayer || currentPlayer.isHuman) return;

    botTimer = setTimeout(() => {
      if (!appState || appState.phase !== 'PLAYING') return;
      const turnIdx = appState.currentTurnIndex;
      const botPlayer = appState.players[turnIdx];
      if (!botPlayer || botPlayer.isHuman) return;

      const bestMove = PasurAI.chooseBestMove(appState, turnIdx);
      if (!bestMove || !bestMove.card) return;

      isTurnBusy = true;
      botPreviewState = {
        playerIndex: turnIdx,
        playerName: botPlayer.name,
        card: bestMove.card,
        captureCards: bestMove.captureSubset || []
      };
      SoundFX.playCardSlide();
      renderGame();

      botStageTimer = setTimeout(() => {
        if (!appState || appState.phase !== 'PLAYING') {
          isTurnBusy = false;
          return;
        }
        const capIds = (bestMove.captureSubset || []).map(c => c.id);
        executeMoveAndAdvance(turnIdx, bestMove.card.id, capIds);
      }, 900);
    }, 650);
  }

  function clearBotTimers() {
    if (botTimer) {
      clearTimeout(botTimer);
      botTimer = null;
    }
    if (botStageTimer) {
      clearTimeout(botStageTimer);
      botStageTimer = null;
    }
    botPreviewState = null;
    isTurnBusy = false;
  }

  function openPreviousHandModal() {
    const modal = document.getElementById('modalPreviousHand');
    const bodyEl = document.getElementById('previousHandModalBody');
    if (!modal || !bodyEl || !appState) return;

    if (appState.trickHistory.length === 0) {
      bodyEl.innerHTML = `<p style="text-align:center;color:var(--text-secondary);padding:14px;">هنوز حرکتی در این دست انجام نشده است.</p>`;
      modal.classList.remove('hidden');
      return;
    }

    const recentMoves = appState.trickHistory.slice(-12).reverse();
    let html = '';
    for (const t of recentMoves) {
      const playedChip = createMiniCardChipHtml(t.playedCard);
      const capHtml = t.capturedCards.length > 0
        ? `<span>برداشت:</span> ${t.capturedCards.map(createMiniCardChipHtml).join(' ')}`
        : `<span style="color:var(--text-secondary);">روی زمین ماند</span>`;

      html += `
        <div class="history-row">
          <strong>${t.playerName} ${t.isSur ? '🔥' : ''}</strong>
          <div class="history-cards">
            ${playedChip}
            <span>⬅</span>
            ${capHtml}
          </div>
        </div>
      `;
    }

    bodyEl.innerHTML = html;
    modal.classList.remove('hidden');
  }

  function openInfoLZModal() {
    const modal = document.getElementById('modalInfoLZ');
    const statsEl = document.getElementById('lzStatsSummary');
    if (!modal) return;

    if (statsEl && typeof LZStorage !== 'undefined') {
      const m = LZStorage.lastMetrics || { rawBytes: 0, compressedBytes: 0, ratio: 0 };
      statsEl.textContent = `حجم خام: ${toPersianDigits(m.rawBytes)} بایت | فشرده LZ: ${toPersianDigits(m.compressedBytes)} بایت | صرفه‌جویی: ${toPersianDigits(m.ratio)}٪`;
    }
    modal.classList.remove('hidden');
  }

  function openRoundSummaryModal() {
    const modal = document.getElementById('modalRoundSummary');
    const titleEl = document.getElementById('roundSummaryTitle');
    const bodyEl = document.getElementById('roundSummaryBody');
    const nextBtn = document.getElementById('btnNextRoundAction');

    if (!modal || !bodyEl || !appState || !appState.lastRoundSummary) return;

    const sum = appState.lastRoundSummary;
    const b0 = sum.breakdown.team0;
    const b1 = sum.breakdown.team1;
    const isMatchOver = appState.phase === 'MATCH_OVER';

    if (titleEl) {
      titleEl.textContent = isMatchOver
        ? (appState.winnerTeam === 0 ? '🏆 شما برنده بازی شدید!' : '🏁 پایان بازی (حریف برنده شد)')
        : `نتیجه دست ${toPersianDigits(sum.roundNumber)}`;
    }

    bodyEl.innerHTML = `
      <table class="score-table">
        <thead>
          <tr>
            <th>امتیاز</th>
            <th>شما</th>
            <th>حریف</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>هفت‌خاج (♣)</td>
            <td>${toPersianDigits(b0.clubsCount)} برگ (${toPersianDigits(b0.clubsPoints)})</td>
            <td>${toPersianDigits(b1.clubsCount)} برگ (${toPersianDigits(b1.clubsPoints)})</td>
          </tr>
          <tr>
            <td>۱۰ خشت (♦)</td>
            <td>${toPersianDigits(b0.tenDiamondsPoints)}</td>
            <td>${toPersianDigits(b1.tenDiamondsPoints)}</td>
          </tr>
          <tr>
            <td>۲ خاج (♣)</td>
            <td>${toPersianDigits(b0.twoClubsPoints)}</td>
            <td>${toPersianDigits(b1.twoClubsPoints)}</td>
          </tr>
          <tr>
            <td>آس و سرباز</td>
            <td>${toPersianDigits(b0.acesPoints + b0.jacksPoints)}</td>
            <td>${toPersianDigits(b1.acesPoints + b1.jacksPoints)}</td>
          </tr>
          <tr>
            <td>سور (🔥)</td>
            <td>${toPersianDigits(b0.sursPoints)}</td>
            <td>${toPersianDigits(b1.sursPoints)}</td>
          </tr>
          <tr style="font-weight:900;">
            <td>جمع این دست</td>
            <td style="color:var(--accent);">+${toPersianDigits(b0.totalRoundPoints)}</td>
            <td style="color:#e11d48;">+${toPersianDigits(b1.totalRoundPoints)}</td>
          </tr>
          <tr style="font-weight:900;font-size:0.95rem;">
            <td>کل امتیاز (از ۶۲)</td>
            <td style="color:var(--accent);">${toPersianDigits(sum.cumulativeScores.team0)}</td>
            <td style="color:#e11d48;">${toPersianDigits(sum.cumulativeScores.team1)}</td>
          </tr>
        </tbody>
      </table>
    `;

    if (nextBtn) {
      nextBtn.textContent = isMatchOver ? 'شروع بازی جدید' : 'شروع دست بعدی';
    }

    modal.classList.remove('hidden');
  }

  function closeModal(modalId) {
    const m = document.getElementById(modalId);
    if (m) m.classList.add('hidden');
  }

  function startNewMatch(playerCount = appSettings.playerCount) {
    clearBotTimers();
    selectedTableCardIds.clear();
    closeModal('modalRoundSummary');
    closeModal('modalCaptureSelector');
    appSettings.playerCount = playerCount;
    appState = PasurEngine.createInitialGameState({
      playerCount,
      targetScore: 62
    });
    saveSilently();
    renderGame();
    if (appState.initialJackAlert && appState.initialJackAlert.length > 0) {
      showToast(`سرباز اولیه زمین (${appState.initialJackAlert.join('، ')}) تعویض شد`);
    }
    scheduleBotTurnIfNeeded();
  }

  function wireEvents() {
    const btn2P = document.getElementById('btnMode2P');
    const btn4P = document.getElementById('btnMode4P');
    if (btn2P) {
      btn2P.addEventListener('click', () => {
        if (appState && appState.playerCount === 2) return;
        SoundFX.playTap();
        startNewMatch(2);
      });
    }
    if (btn4P) {
      btn4P.addEventListener('click', () => {
        if (appState && appState.playerCount === 4) return;
        SoundFX.playTap();
        startNewMatch(4);
      });
    }

    const btnClearSel = document.getElementById('btnClearSelection');
    if (btnClearSel) {
      btnClearSel.addEventListener('click', () => {
        selectedTableCardIds.clear();
        renderGame();
      });
    }

    const btnPrevHand = document.getElementById('btnPreviousHand');
    if (btnPrevHand) {
      btnPrevHand.addEventListener('click', () => {
        SoundFX.playTap();
        openPreviousHandModal();
      });
    }

    const btnInfoLZ = document.getElementById('btnInfoLZ');
    if (btnInfoLZ) {
      btnInfoLZ.addEventListener('click', () => {
        SoundFX.playTap();
        openInfoLZModal();
      });
    }

    const btnCopyLZ = document.getElementById('btnCopyLZBackup');
    if (btnCopyLZ) {
      btnCopyLZ.addEventListener('click', async () => {
        if (!appState || typeof LZStorage === 'undefined') return;
        const code = LZStorage.exportSaveCode(appState);
        if (!code) return;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(code);
          } else {
            const tmp = document.createElement('textarea');
            tmp.value = code;
            document.body.appendChild(tmp);
            tmp.select();
            document.execCommand('copy');
            document.body.removeChild(tmp);
          }
          showToast('کد پشتیبان LZ کپی شد');
        } catch (e) {
          showToast('خطا در کپی کد پشتیبان');
        }
      });
    }

    const btnRestoreLZ = document.getElementById('btnRestoreLZBackup');
    if (btnRestoreLZ) {
      btnRestoreLZ.addEventListener('click', () => {
        const inputEl = document.getElementById('lzBackupInput');
        if (!inputEl || !inputEl.value.trim() || typeof LZStorage === 'undefined') return;
        const restored = LZStorage.importSaveCode(inputEl.value.trim());
        if (restored && Array.isArray(restored.players)) {
          clearBotTimers();
          selectedTableCardIds.clear();
          appState = restored;
          appSettings.playerCount = restored.playerCount || 2;
          saveSilently();
          closeModal('modalInfoLZ');
          inputEl.value = '';
          renderGame();
          if (appState.phase !== 'PLAYING') {
            openRoundSummaryModal();
          } else {
            scheduleBotTurnIfNeeded();
          }
          showToast('بازی با موفقیت از کد LZ بازیابی شد');
        } else {
          showToast('کد پشتیبان نامعتبر است');
        }
      });
    }

    const btnTheme = document.getElementById('btnThemeToggle');
    if (btnTheme) {
      btnTheme.addEventListener('click', () => {
        SoundFX.playTap();
        applyTheme(appSettings.theme === 'light' ? 'dark' : 'light');
      });
    }

    const btnMute = document.getElementById('btnAudioToggle');
    if (btnMute) {
      btnMute.addEventListener('click', () => {
        const isMuted = SoundFX.toggleMute();
        appSettings.muted = isMuted;
        btnMute.textContent = isMuted ? '🔇' : '🔊';
        saveSilently();
      });
    }

    const btnReset = document.getElementById('btnNewMatch');
    if (btnReset) {
      btnReset.addEventListener('click', () => {
        SoundFX.playTap();
        startNewMatch(appSettings.playerCount);
      });
    }

    const btnReopenSummary = document.getElementById('btnReopenRoundSummary');
    if (btnReopenSummary) {
      btnReopenSummary.addEventListener('click', () => {
        SoundFX.playTap();
        openRoundSummaryModal();
      });
    }

    const btnNextRound = document.getElementById('btnNextRoundAction');
    if (btnNextRound) {
      btnNextRound.addEventListener('click', () => {
        SoundFX.playTap();
        closeModal('modalRoundSummary');
        if (!appState || appState.phase === 'MATCH_OVER') {
          startNewMatch(appSettings.playerCount);
        } else {
          PasurEngine.advanceToNextRound(appState);
          saveSilently();
          renderGame();
          if (appState.initialJackAlert && appState.initialJackAlert.length > 0) {
            showToast(`سرباز اولیه زمین (${appState.initialJackAlert.join('، ')}) تعویض شد`);
          }
          scheduleBotTurnIfNeeded();
        }
      });
    }

    document.querySelectorAll('[data-close-modal]').forEach(btn => {
      btn.addEventListener('click', () => {
        closeModal(btn.getAttribute('data-close-modal'));
      });
    });

    const btnInstall = document.getElementById('btnInstallPWA');
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (btnInstall) btnInstall.classList.remove('hidden');
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      if (btnInstall) btnInstall.classList.add('hidden');
      showToast('بازی با موفقیت نصب شد');
    });

    if (btnInstall) {
      btnInstall.addEventListener('click', async () => {
        if (!deferredInstallPrompt) return;
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        btnInstall.classList.add('hidden');
      });
    }
  }

  function initApp() {
    const savedSettings = LZStorage.load(LZStorage.keys.SETTINGS, null);
    if (savedSettings && typeof savedSettings === 'object') {
      appSettings = { ...appSettings, ...savedSettings };
    }

    SoundFX.setMuted(appSettings.muted);
    const btnMute = document.getElementById('btnAudioToggle');
    if (btnMute) btnMute.textContent = appSettings.muted ? '🔇' : '🔊';

    applyTheme(appSettings.theme || 'light');

    const savedGame = LZStorage.load(LZStorage.keys.GAME_STATE, null);
    if (savedGame && Array.isArray(savedGame.players)) {
      appState = savedGame;
    } else {
      appState = PasurEngine.createInitialGameState({
        playerCount: appSettings.playerCount || 2,
        targetScore: 62
      });
      saveSilently();
    }

    wireEvents();
    renderGame();

    if (appState.phase !== 'PLAYING') {
      openRoundSummaryModal();
    } else {
      scheduleBotTurnIfNeeded();
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('DOMContentLoaded', initApp);
  }
})(typeof window !== 'undefined' ? window : globalThis);
