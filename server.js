const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

// ─── Game State ───────────────────────────────────────────────────────────────

const rooms = {}; // roomCode -> Room

const SUITS = ['♠', '♥', '♦', '♣'];
const RED_SUITS = ['♥', '♦'];
const RANKS = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];

function cardValue(rank, suit) {
  if (rank === 'A') return 1;
  if (rank === 'K' && RED_SUITS.includes(suit)) return -3;
  if (['J','Q','K'].includes(rank)) return 10;
  return parseInt(rank);
}

function makeDeck() {
  const deck = [];
  for (const suit of SUITS)
    for (const rank of RANKS)
      deck.push({ id: uuidv4(), rank, suit, value: cardValue(rank, suit) });
  return shuffle(deck);
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createRoom(hostName, hostSocketId) {
  const code = Math.random().toString(36).substr(2, 5).toUpperCase();
  rooms[code] = {
    code,
    hostSocketId,
    players: [{ id: hostSocketId, name: hostName, ready: false }],
    state: null,
    phase: 'lobby' // lobby | peek | playing | scoring
  };
  return rooms[code];
}

function dealGame(room) {
  const deck = makeDeck();
  const players = room.players.map(p => ({
    id: p.id,
    name: p.name,
    cards: [],
    eliminated: 0
  }));

  // Deal 4 cards each
  for (let i = 0; i < 4; i++)
    for (const p of players)
      p.cards.push(deck.pop());

  // First discard
  const topCard = deck.pop();

  room.state = {
    deck,
    discard: [topCard],
    players,
    currentPlayerIndex: 0,
    drawnCard: null,
    gringoCalledBy: -1,
    lastRoundPlayerIndex: -1,
    round: (room.state?.round || 0) + 1,
    specialAction: null,   // null | 'peek-own' | 'spy-other' | 'jack-swap' | 'spy-decide'
    specialData: null,
    peekPhase: true,       // waiting for all players to peek 2 cards
    peekDone: {},          // socketId -> [cardIdx, cardIdx]
    log: []
  };
  room.phase = 'peek';
}

function buildStateForPlayer(room, socketId) {
  const gs = room.state;
  const myIndex = gs.players.findIndex(p => p.id === socketId);
  const peekDone = gs.peekDone || {};
  const myPeekCards = peekDone[socketId] || [];

  return {
    roomCode: room.code,
    round: gs.round,
    phase: room.phase,
    currentPlayerIndex: gs.currentPlayerIndex,
    myIndex,
    gringoCalledBy: gs.gringoCalledBy,
    lastRoundPlayerIndex: gs.lastRoundPlayerIndex,
    specialAction: gs.specialAction,
    specialData: gs.specialData,
    deckCount: gs.deck.length,
    drawnCard: gs.drawnCard ? (gs.drawnCard.revealedTo === socketId || gs.drawnCard.revealedTo === 'all'
      ? gs.drawnCard : { id: gs.drawnCard.id, hidden: true }) : null,
    discardTop: gs.discard.length ? gs.discard[gs.discard.length - 1] : null,
    log: gs.log.slice(-5),
    peekPhase: gs.peekPhase,
    myPeekCards,
    players: gs.players.map((p, pi) => ({
      id: p.id,
      name: p.name,
      eliminated: p.eliminated,
      cardCount: p.cards.length,
      isCurrentPlayer: pi === gs.currentPlayerIndex,
      cards: p.cards.map((c, ci) => {
        // Reveal my own cards I've seen, or cards revealed to me, or all at scoring
        const isMine = p.id === socketId;
        const isPeekCard = isMine && myPeekCards.includes(ci);
        const isKnown = c.knownBy && c.knownBy.includes(socketId);
        const isScoring = room.phase === 'scoring';
        if (isPeekCard || isKnown || isScoring) {
          return { id: c.id, rank: c.rank, suit: c.suit, value: c.value, known: true };
        }
        return { id: c.id, hidden: true, known: false };
      })
    }))
  };
}

function broadcastState(room) {
  for (const p of room.players) {
    const sock = io.sockets.sockets.get(p.id);
    if (sock) sock.emit('game_state', buildStateForPlayer(room, p.id));
  }
}

function addLog(room, msg) {
  room.state.log.push(msg);
}

function getRoomBySocket(socketId) {
  return Object.values(rooms).find(r => r.players.some(p => p.id === socketId));
}

function nextTurn(room) {
  const gs = room.state;
  gs.drawnCard = null;
  gs.specialAction = null;
  gs.specialData = null;

  // Check win: any player with 0 cards
  if (gs.players.some(p => p.cards.length === 0)) {
    endGame(room);
    return;
  }

  // Gringo last round check
  if (gs.gringoCalledBy !== -1 && gs.currentPlayerIndex === gs.lastRoundPlayerIndex) {
    endGame(room);
    return;
  }

  let next = (gs.currentPlayerIndex + 1) % gs.players.length;
  // Skip gringo caller
  if (gs.gringoCalledBy !== -1 && next === gs.gringoCalledBy) {
    next = (next + 1) % gs.players.length;
  }
  gs.currentPlayerIndex = next;
  broadcastState(room);
}

function endGame(room) {
  room.phase = 'scoring';
  const gs = room.state;
  const scores = gs.players.map(p => ({
    name: p.name,
    cards: p.cards,
    pts: p.cards.reduce((s, c) => s + c.value, 0)
  }));
  scores.sort((a, b) => a.pts - b.pts);
  gs.scores = scores;
  broadcastState(room);
  io.to(room.code).emit('game_over', { scores, round: gs.round });
}

function reshuffleIfNeeded(room) {
  const gs = room.state;
  if (gs.deck.length === 0 && gs.discard.length > 1) {
    const top = gs.discard.pop();
    gs.deck = shuffle(gs.discard.map(c => ({ ...c, knownBy: [] })));
    gs.discard = [top];
    addLog(room, 'Baralho misturado novamente!');
  }
}

// ─── Socket Events ────────────────────────────────────────────────────────────

io.on('connection', (socket) => {

  // Create room
  socket.on('create_room', ({ name }) => {
    const room = createRoom(name, socket.id);
    socket.join(room.code);
    socket.emit('room_created', { code: room.code, players: room.players });
  });

  // Join room
  socket.on('join_room', ({ code, name }) => {
    const room = rooms[code.toUpperCase()];
    if (!room) { socket.emit('error', 'Sala não encontrada'); return; }
    if (room.phase !== 'lobby') { socket.emit('error', 'Jogo já começou'); return; }
    if (room.players.length >= 6) { socket.emit('error', 'Sala cheia'); return; }
    if (room.players.find(p => p.name === name)) { socket.emit('error', 'Nome já em uso'); return; }

    room.players.push({ id: socket.id, name, ready: false });
    socket.join(room.code);
    socket.emit('room_joined', { code: room.code, players: room.players });
    io.to(room.code).emit('lobby_update', { players: room.players });
  });

  // Start game (host only)
  socket.on('start_game', () => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.hostSocketId !== socket.id) return;
    if (room.players.length < 2) { socket.emit('error', 'Precisas de pelo menos 2 jogadores'); return; }
    dealGame(room);
    broadcastState(room);
    io.to(room.code).emit('game_started');
  });

  // Player done peeking their 2 cards
  socket.on('peek_done', ({ cardIndices }) => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.phase !== 'peek') return;
    const gs = room.state;
    gs.peekDone[socket.id] = cardIndices;
    // Mark cards as known by this player
    const myPlayer = gs.players.find(p => p.id === socket.id);
    if (myPlayer) {
      for (const ci of cardIndices) {
        if (myPlayer.cards[ci]) {
          myPlayer.cards[ci].knownBy = myPlayer.cards[ci].knownBy || [];
          if (!myPlayer.cards[ci].knownBy.includes(socket.id))
            myPlayer.cards[ci].knownBy.push(socket.id);
        }
      }
    }
    // Check if all players peeked
    const allPeeked = room.players.every(p => gs.peekDone[p.id]);
    if (allPeeked) {
      gs.peekPhase = false;
      room.phase = 'playing';
    }
    broadcastState(room);
  });

  // Draw from deck
  socket.on('draw_card', () => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.phase !== 'playing') return;
    const gs = room.state;
    if (gs.players[gs.currentPlayerIndex].id !== socket.id) return;
    if (gs.drawnCard) return;
    reshuffleIfNeeded(room);
    if (gs.deck.length === 0) { socket.emit('error', 'Baralho vazio!'); return; }
    const card = gs.deck.pop();
    card.revealedTo = socket.id;
    gs.drawnCard = card;
    // Set special action if needed
    if (card.rank === 'J') gs.specialAction = 'jack-pending';
    else if (card.rank === 'Q') gs.specialAction = 'queen-pending';
    else if (card.rank === 'K') gs.specialAction = 'king-pending';
    broadcastState(room);
  });

  // Discard drawn card (without using special)
  socket.on('discard_drawn', () => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.phase !== 'playing') return;
    const gs = room.state;
    if (gs.players[gs.currentPlayerIndex].id !== socket.id) return;
    if (!gs.drawnCard) return;
    const card = gs.drawnCard;
    gs.discard.push(card);
    addLog(room, `${gs.players[gs.currentPlayerIndex].name} descartou ${card.rank}${card.suit}`);
    gs.drawnCard = null;
    gs.specialAction = null;

    // Broadcast discard so others can react (cover match)
    io.to(room.code).emit('card_discarded', {
      card,
      byPlayerIndex: gs.currentPlayerIndex,
      byPlayerName: gs.players[gs.currentPlayerIndex].name
    });

    // Wait briefly for cover reactions, then end turn
    setTimeout(() => {
      if (room.phase === 'playing') nextTurn(room);
    }, 3000);
    broadcastState(room);
  });

  // Keep drawn card: swap with one of player's own
  socket.on('swap_with_hand', ({ handCardIndex }) => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.phase !== 'playing') return;
    const gs = room.state;
    const myIndex = gs.players.findIndex(p => p.id === socket.id);
    if (myIndex !== gs.currentPlayerIndex) return;
    if (!gs.drawnCard) return;
    const p = gs.players[myIndex];
    if (handCardIndex < 0 || handCardIndex >= p.cards.length) return;

    const oldCard = p.cards[handCardIndex];
    const newCard = gs.drawnCard;
    newCard.knownBy = [socket.id]; // I now know this card
    p.cards[handCardIndex] = newCard;
    gs.discard.push(oldCard);
    gs.drawnCard = null;
    gs.specialAction = null;
    addLog(room, `${p.name} guardou e descartou ${oldCard.rank}${oldCard.suit}`);

    io.to(room.code).emit('card_discarded', {
      card: oldCard,
      byPlayerIndex: myIndex,
      byPlayerName: p.name
    });

    setTimeout(() => {
      if (room.phase === 'playing') nextTurn(room);
    }, 3000);
    broadcastState(room);
  });

  // Cover discard: player covers the top discard with their matching card
  socket.on('cover_discard', ({ handCardIndex }) => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.phase !== 'playing') return;
    const gs = room.state;
    const myIndex = gs.players.findIndex(p => p.id === socket.id);
    const myPlayer = gs.players[myIndex];
    if (!gs.discard.length) return;
    const topDiscard = gs.discard[gs.discard.length - 1];
    const myCard = myPlayer.cards[handCardIndex];
    if (!myCard || myCard.rank !== topDiscard.rank) {
      socket.emit('error', 'Carta não corresponde ao descarte!');
      return;
    }
    // Remove card from hand
    myPlayer.cards.splice(handCardIndex, 1);
    gs.discard.push(myCard);
    myPlayer.eliminated++;
    addLog(room, `${myPlayer.name} cobriu o ${topDiscard.rank}! Ficou com ${myPlayer.cards.length} cartas.`);

    if (myPlayer.cards.length === 0) {
      endGame(room);
      return;
    }
    broadcastState(room);
  });

  // Cover OTHER player's card (steal their matching card to cover discard)
  socket.on('cover_other_card', ({ targetPlayerIndex, targetCardIndex }) => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.phase !== 'playing') return;
    const gs = room.state;
    const myIndex = gs.players.findIndex(p => p.id === socket.id);
    if (myIndex === targetPlayerIndex) return;
    if (!gs.discard.length) return;
    const topDiscard = gs.discard[gs.discard.length - 1];
    const targetPlayer = gs.players[targetPlayerIndex];
    const targetCard = targetPlayer.cards[targetCardIndex];
    if (!targetCard || targetCard.rank !== topDiscard.rank) {
      socket.emit('error', 'Carta não corresponde!');
      return;
    }
    // Remove from target, put on discard, give target a blind card
    targetPlayer.cards.splice(targetCardIndex, 1);
    gs.discard.push(targetCard);
    targetPlayer.eliminated++;
    reshuffleIfNeeded(room);
    if (gs.deck.length > 0) {
      const blind = gs.deck.pop();
      blind.knownBy = [];
      targetPlayer.cards.push(blind);
    }
    const myPlayer = gs.players[myIndex];
    addLog(room, `${myPlayer.name} cobriu com a carta de ${targetPlayer.name}! ${targetPlayer.name} pegou carta cega.`);
    broadcastState(room);
  });

  // Use Jack: swap any two cards (own or others), without seeing
  socket.on('jack_swap', ({ fromPlayerIndex, fromCardIndex, toPlayerIndex, toCardIndex }) => {
    const room = getRoomBySocket(socket.id);
    if (!room) return;
    const gs = room.state;
    if (gs.players[gs.currentPlayerIndex].id !== socket.id) return;
    const fp = gs.players[fromPlayerIndex];
    const tp = gs.players[toPlayerIndex];
    if (!fp || !tp) return;
    const fc = fp.cards[fromCardIndex];
    const tc = tp.cards[toCardIndex];
    if (!fc || !tc) return;
    fp.cards[fromCardIndex] = tc;
    tp.cards[toCardIndex] = fc;
    // Knowledge transfer
    const myId = socket.id;
    if (fc.knownBy?.includes(myId)) { tc.knownBy = tc.knownBy || []; if (!tc.knownBy.includes(myId)) tc.knownBy.push(myId); }
    if (tc.knownBy?.includes(myId)) { fc.knownBy = fc.knownBy || []; if (!fc.knownBy.includes(myId)) fc.knownBy.push(myId); }
    gs.discard.push(gs.drawnCard);
    gs.drawnCard = null;
    gs.specialAction = null;
    addLog(room, `${gs.players[gs.currentPlayerIndex].name} usou Valete e trocou cartas!`);
    nextTurn(room);
  });

  // Use Queen: peek one of own cards
  socket.on('queen_peek', ({ handCardIndex }) => {
    const room = getRoomBySocket(socket.id);
    if (!room) return;
    const gs = room.state;
    if (gs.players[gs.currentPlayerIndex].id !== socket.id) return;
    const myPlayer = gs.players[gs.currentPlayerIndex];
    const card = myPlayer.cards[handCardIndex];
    if (!card) return;
    card.knownBy = card.knownBy || [];
    if (!card.knownBy.includes(socket.id)) card.knownBy.push(socket.id);
    gs.discard.push(gs.drawnCard);
    gs.drawnCard = null;
    gs.specialAction = null;
    addLog(room, `${myPlayer.name} usou Dama e viu uma carta sua.`);
    nextTurn(room);
  });

  // Use King: spy on another player's card, then decide to swap or not
  socket.on('king_spy', ({ targetPlayerIndex, targetCardIndex }) => {
    const room = getRoomBySocket(socket.id);
    if (!room) return;
    const gs = room.state;
    if (gs.players[gs.currentPlayerIndex].id !== socket.id) return;
    const tp = gs.players[targetPlayerIndex];
    if (!tp) return;
    const card = tp.cards[targetCardIndex];
    if (!card) return;
    card.knownBy = card.knownBy || [];
    if (!card.knownBy.includes(socket.id)) card.knownBy.push(socket.id);
    gs.specialAction = 'king-decide';
    gs.specialData = { targetPlayerIndex, targetCardIndex, card: { rank: card.rank, suit: card.suit, value: card.value } };
    addLog(room, `${gs.players[gs.currentPlayerIndex].name} espiou uma carta de ${tp.name}.`);
    broadcastState(room);
  });

  // King decide: swap or not
  socket.on('king_decide', ({ doSwap, myCardIndex }) => {
    const room = getRoomBySocket(socket.id);
    if (!room) return;
    const gs = room.state;
    if (gs.players[gs.currentPlayerIndex].id !== socket.id) return;
    if (doSwap) {
      const { targetPlayerIndex, targetCardIndex } = gs.specialData;
      const myPlayer = gs.players[gs.currentPlayerIndex];
      const tp = gs.players[targetPlayerIndex];
      const myCard = myPlayer.cards[myCardIndex];
      const theirCard = tp.cards[targetCardIndex];
      myPlayer.cards[myCardIndex] = theirCard;
      tp.cards[targetCardIndex] = myCard;
      addLog(room, `${myPlayer.name} trocou com ${tp.name}!`);
    }
    gs.discard.push(gs.drawnCard);
    gs.drawnCard = null;
    gs.specialAction = null;
    gs.specialData = null;
    nextTurn(room);
  });

  // Call Gringo
  socket.on('call_gringo', () => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.phase !== 'playing') return;
    const gs = room.state;
    if (gs.players[gs.currentPlayerIndex].id !== socket.id) return;
    if (gs.gringoCalledBy !== -1) return;
    gs.gringoCalledBy = gs.currentPlayerIndex;
    gs.lastRoundPlayerIndex = (gs.currentPlayerIndex - 1 + gs.players.length) % gs.players.length;
    if (gs.drawnCard) { gs.discard.push(gs.drawnCard); gs.drawnCard = null; }
    gs.specialAction = null;
    addLog(room, `🎯 ${gs.players[gs.currentPlayerIndex].name} chamou GRINGO! Última volta!`);
    io.to(room.code).emit('gringo_called', { byName: gs.players[gs.currentPlayerIndex].name });
    nextTurn(room);
  });

  // New round
  socket.on('new_round', () => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.hostSocketId !== socket.id) return;
    dealGame(room);
    broadcastState(room);
    io.to(room.code).emit('game_started');
  });

  // Disconnect
  socket.on('disconnect', () => {
    const room = getRoomBySocket(socket.id);
    if (!room) return;
    if (room.phase === 'lobby') {
      room.players = room.players.filter(p => p.id !== socket.id);
      if (room.players.length === 0) {
        delete rooms[room.code];
      } else {
        if (room.hostSocketId === socket.id) room.hostSocketId = room.players[0].id;
        io.to(room.code).emit('lobby_update', { players: room.players });
      }
    } else {
      io.to(room.code).emit('player_disconnected', { name: room.players.find(p=>p.id===socket.id)?.name });
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Gringo server running on port ${PORT}`));
