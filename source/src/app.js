/* ============================================================
   APP — screens and user actions. Talks to storage only through
   PokerStore's adapter, and to rules only through PokerEngine.
   ============================================================ */
(function () {
  const E = window.PokerEngine;
  const $app = document.getElementById('app');

  const S = {
    store: null, me: null, ready: false,
    config: null, session: null, hand: null, history: [], chat: [], nights: [],
    tab: 'table', sid: null, unsub: [], lastSeenChat: 0, applyTimer: null,
    ui: { newMode: 'physical', raise: 0, raiseFor: null, nick: '', chat: '', newNight: '', offName: '', modal: null, amt: 0, potPick: {}, viewNight: null, partial: '' },
  };

  /* ---------- helpers ---------- */
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rs = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
  const sgn = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + '₹' + Math.abs(n).toLocaleString('en-IN');
  const nm = (pid) => (S.session && S.session.players && S.session.players[pid] && S.session.players[pid].name) || 'Player';
  const sessPath = () => 'sessions/' + S.sid;
  const handPath = () => 'sessions/' + S.sid + '/live/hand';
  const secretPath = () => 'sessions/' + S.sid + '/secret/hand';
  const holePath = (pid) => 'sessions/' + S.sid + '/holes/' + pid;
  const boardPath = (st) => 'sessions/' + S.sid + '/board/s' + st;
  const split = () => !!(S.store && S.store.splitSecrets);
  // Hidden cards: the deck lives only where the host's phone can read it.
  function strip(h) {
    if (!split() || !h) return h;
    const y = JSON.parse(JSON.stringify(h));
    delete y.secret; delete y.key; delete y.reveal;
    if (y.undo) { delete y.undo.secret; delete y.undo.key; delete y.undo.reveal; }
    return y;
  }
  function attach(h, sec) {
    if (!split() || !h || !sec || sec.no !== h.no) return h;
    const y = JSON.parse(JSON.stringify(h));
    y.secret = sec.secret; y.key = sec.key;
    if (y.undo) { y.undo.secret = sec.secret; y.undo.key = sec.key; }
    return y;
  }
  function cardsOf(pid) {
    const h = S.hand;
    if (!h || h.mode !== 'online') return null;
    if (!split()) return E.myHole(h, pid);
    if (pid === S.me.id && S.myHole && S.myHole.no === h.no) return S.myHole.cards;
    const o = (S.offHoles || {})[pid];
    if (o && o.no === h.no) return o.cards;
    if (pid !== S.me.id && isAdmin() && S.session.players[pid] && S.session.players[pid].offline) fetchOffHole(pid, h.no);
    return null;
  }
  const isAdmin = () => !!S.session && (S.session.adminId === S.me.id || S.store.isOwner);
  const isBank = () => !!S.session && S.session.bankId === S.me.id;
  const isPlayer = () => !!S.session && !!S.session.players && !!S.session.players[S.me.id];
  const handLive = () => S.hand && S.session && S.hand.no === S.session.handNo && S.hand.status !== 'done';
  const pids = () => (S.session ? (S.session.order || []).filter((p) => S.session.players[p]) : []);
  /* ---------- leaving rule: winners must play a minimum number of hands ---------- */
  const TURN_SECS = 30;
  function minHands(n) { return n <= 3 ? 60 : n === 4 ? 45 : 35; }
  function activeCount(s) { return s.order.filter((p) => s.players[p] && !s.players[p].left).length; }
  // Hands this player was actually dealt into tonight (sitting out doesn't count).
  function handsPlayed(s, p) {
    if (s.played && s.played[p] != null) return s.played[p];
    return s.played ? 0 : (s.appliedHand || 0); // nights from before per-player counting
  }
  function leaveCheck(p) {
    const s = S.session;
    const net = E.ledger(s, [p])[p].net;
    const played = handsPlayed(s, p);
    const need = minHands(activeCount(s));
    if (net <= 0 || played >= need) return { ok: true, net, played, need };
    return { ok: false, net, played, need,
      msg: `${p === S.me.id ? "You're" : nm(p) + ' is'} up ${rs(net)}. Players in profit can leave only after ${need} hands (${played} played so far).` };
  }

  function toast(msg, err) {
    const t = document.createElement('div');
    t.className = 'toast' + (err ? ' err' : '');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }
  async function run(fn) {
    try { await fn(); } catch (e) {
      console.error(e);
      if (e && e.code === 'invalid_argument') { toast("You can watch but not play yet. Host: turn off the public link and invite this person as Editor.", true); return; }
      toast(e && e.message ? e.message : 'Something went wrong', true);
    }
  }

  function cardHTML(c, cls = '') {
    if (!c) return `<div class="pc slot ${cls}"></div>`;
    if (c === '??') return `<div class="pc back ${cls}"></div>`;
    const r = c[0] === 'T' ? '10' : c[0];
    const s = { s: '♠', h: '♥', d: '♦', c: '♣' }[c[1]];
    const red = c[1] === 'h' || c[1] === 'd';
    return `<div class="pc ${red ? 'red' : ''} ${cls}"><span class="r">${r}</span><span class="s">${s}</span></div>`;
  }
  // Limit game: the 2 river cards lie sideways, stacked across the end of the row.
  function boardHTML(cards, game, size, slots) {
    const g = E.GAMES[game];
    const total = g.board.reduce((a, b) => a + b, 0);
    const list = slots ? Array.from({ length: total }, (_, i) => cards[i]) : cards.slice();
    if (game !== 'limit') return list.map((c) => cardHTML(c, size)).join('');
    const main = list.slice(0, 4), river = list.slice(4, 6);
    return main.map((c) => cardHTML(c, size)).join('') +
      (river.length ? `<div class="rivercol">${river.map((c) => cardHTML(c, 'side ' + size)).join('')}</div>` : '');
  }
  function chipStack(amount) {
    const b = E.chipBreakdown(amount);
    const col = { 10: '#f2f2f2', 20: '#e2524a', 40: '#2f7dd1', 100: '#1d1d1d' };
    return Object.keys(b).filter((k) => k !== 'rest').sort((a, z) => z - a)
      .map((k) => `<span class="small mute">${b[k]}×</span><span class="mini" style="background:${col[k]}"></span><span class="small" style="margin-right:6px">${k}</span>`).join('');
  }

  /* ---------- data mutations (all go through the store) ---------- */
  async function mutate(path, fn) {
    if (S.store.mutate) return S.store.mutate(path, fn);
    let out;
    await S.store.lock(path, async () => {
      const cur = await S.store.get(path);
      const draft = cur ? JSON.parse(JSON.stringify(cur)) : null;
      const r = await fn(draft);
      if (r === false) return;
      out = r && r !== true ? r : draft;
      await S.store.set(path, out);
    });
    return out;
  }
  const mutateSession = (fn) => mutate(sessPath(), (s) => { if (!s) throw new Error('Night not found'); return fn(s); });

  function logEntry(s, e) {
    s.moneyLog = s.moneyLog || [];
    s.moneyLog.push({ ...e, ts: Date.now(), by: S.me.id });
    if (s.moneyLog.length > 300) s.moneyLog = s.moneyLog.slice(-300);
  }

  async function startNight() {
    const cfg = await S.store.get('config/main');
    if (cfg && cfg.activeSessionId) { const ex = await S.store.get('sessions/' + cfg.activeSessionId); if (ex && ex.status === 'open') throw new Error('A night is already running — reloading'); }
    if (S.store.setName && (S.ui.nick || '').trim()) S.store.setName(S.ui.nick.trim());
    const name = (S.ui.newNight || '').trim() || 'Poker night · ' + new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    const sid = 's' + Date.now().toString(36);
    const me = S.me.id;
    const session = {
      id: sid, name, createdAt: Date.now(), adminId: me, status: 'open',
      players: { [me]: { name: S.ui.nick || S.me.name || 'Host', uid: me, offline: false, joinedAt: Date.now() } },
      order: [me], requests: {}, bankId: null, issued: { [me]: 2000 }, stacks: { [me]: 2000 }, loans: [], caps: {},
      settings: { game: 'holdem', mode: S.ui.newMode === 'online' ? 'online' : 'physical', limitStructure: 'f300', lastLimit: 300, maxHoldem: 1000, maxVariation: 700 },
      handNo: 0, appliedHand: 0, lastDealer: null, moneyLog: [{ t: 'issue', p: me, a: 2000, auto: true, ts: Date.now(), by: me }],
    };
    await S.store.set('sessions/' + sid, session);
    let won = false;
    await mutate('config/main', (c) => {
      if (c && c.activeSessionId && c.activeSessionId !== sid) return false; // someone else started first
      won = true;
      return { ...(c || {}), activeSessionId: sid };
    });
    S.ui.newNight = '';
    if (!won) {
      await S.store.set('sessions/' + sid, { ...session, status: 'cancelled' });
      toast('A friend started a night just now — joining theirs');
    }
  }

  async function requestJoin() {
    const nick = (S.ui.nick || S.me.name || '').trim();
    if (!nick) throw new Error('Type your name first');
    if (S.store.setName) S.store.setName(nick);
    await mutateSession((s) => {
      if (s.players[S.me.id]) return false;
      s.requests = s.requests || {};
      s.requests[S.me.id] = { name: nick.slice(0, 24), ts: Date.now() };
    });
    toast('Request sent — the host will add you');
  }
  async function approve(uid, yes) {
    await mutateSession((s) => {
      const r = s.requests && s.requests[uid];
      if (!r) return false;
      delete s.requests[uid];
      if (yes && !s.players[uid]) {
        s.players[uid] = { name: r.name, uid, offline: false, joinedAt: Date.now() };
        s.order.push(uid);
        autoTopUp(s, [uid]); // chips from the bank straight away
      }
    });
  }
  // A friend who opens the link on a new phone/browser gets a new ID. The admin links it to their existing seat.
  async function relink(newId, oldId) {
    const swap = (o) => JSON.parse(JSON.stringify(o).split('"' + oldId + '"').join('"' + newId + '"'));
    await mutateSession((s) => {
      const r = s.requests && s.requests[newId];
      if (!r || !s.players[oldId] || s.players[newId]) return false;
      delete s.requests[newId];
      const x = swap(s);
      x.players[newId].uid = newId; x.players[newId].offline = false;
      return x;
    });
    await mutate(handPath(), (h) => (h && JSON.stringify(h).includes(oldId) ? swap(h) : false));
    if (split() && isAdmin()) {
      const h = await S.store.get(handPath());
      const old = await S.store.get(holePath(oldId)).catch(() => null);
      if (h && old && old.no === h.no && h.seats.includes(newId)) {
        await S.store.set(holePath(newId), { uid: newId, pid: newId, cards: old.cards, no: h.no });
      }
    }
    toast('Linked — ' + nm(newId) + ' is back in their seat');
  }
  async function addOffline() {
    const n = (S.ui.offName || '').trim();
    if (!n) throw new Error('Type a name');
    const pid = 'off' + Date.now().toString(36);
    await mutateSession((s) => {
      s.players[pid] = { name: n.slice(0, 24), uid: null, offline: true, joinedAt: Date.now() };
      s.order.push(pid);
      autoTopUp(s, [pid]);
    });
    S.ui.offName = '';
  }
  async function leaveTable(pid) {
    const c = leaveCheck(pid);
    if (!c.ok) return;
    if (handLive() && S.hand.seats.includes(pid) && !S.hand.folded[pid]) throw new Error('Fold or finish this hand first, then leave');
    await mutateSession((s) => {
      s.players[pid].left = true; s.players[pid].out = true; s.players[pid].leftAtHand = s.appliedHand || 0;
      if (c.net > 0 && handsPlayed(s, pid) < c.need) s.players[pid].earlyProfit = true;
      logEntry(s, { t: 'left', p: pid, net: c.net });
    });
    toast(nm(pid) + ' left the table');
  }
  // Admin: remove a player from the night at any time (no profit rule). If they're in a hand, they fold.
  async function removePlayer(pid) {
    if (!isAdmin()) return;
    if (handLive() && S.hand.seats.includes(pid) && !S.hand.folded[pid]) {
      await handAction((h) => { const r = E.removeFromHand(h, pid); if (!r) throw new Error('skip'); return r; }, { ignoreV: true })
        .catch((e) => { if (e.message !== 'skip') throw e; });
    }
    const net = E.ledger(S.session, [pid])[pid].net;
    const need = minHands(activeCount(S.session));
    await mutateSession((s) => {
      if (!s.players[pid]) return false;
      if (net > 0 && handsPlayed(s, pid) < need) s.players[pid].earlyProfit = true;
      s.players[pid].left = true; s.players[pid].out = true; s.players[pid].leftAtHand = s.appliedHand || 0; s.players[pid].removed = true;
      if (s.requests) delete s.requests[pid];
      logEntry(s, { t: 'removed', p: pid, net });
    });
    toast(nm(pid) + ' removed from the night');
  }
  async function toggleOut(pid) {
    await mutateSession((s) => { s.players[pid].out = !s.players[pid].out; if (!s.players[pid].out && !handLive()) autoTopUp(s, [pid]); });
  }
  async function pickBank() {
    let chosen;
    const cfg = (await S.store.get('config/main')) || {};
    await mutateSession((s) => {
      if (s.bankId) throw new Error('Bank already chosen');
      const list = s.order.filter((p) => !s.players[p].left);
      if (list.length < 2) throw new Error('Add at least 2 players first');
      chosen = E.pickBank(list, cfg.lastBankId);
      s.bankId = chosen;
      if (!s.firstDealer) s.firstDealer = list[Math.floor(Math.random() * list.length)];
      logEntry(s, { t: 'bank', p: chosen });
    });
    await mutate('config/main', (c) => ({ ...(c || {}), lastBankId: chosen }));
    toast(nm(chosen) + ' is the bank tonight 🏦');
  }
  function noHandCheck() { if (handLive()) throw new Error('Wait until this hand is over'); }
  // Chips can move at any time; if a hand is running, the player's chips in the hand are updated too.
  async function syncHand(from, to, amt, fromStackBefore) {
    if (!handLive()) return;
    await mutate(handPath(), (h) => {
      if (!h || h.status === 'done') return false;
      let x = h, changed = false;
      if (from) { const r = E.adjustInHand(x, from, -amt, fromStackBefore); if (r) { x = r; changed = true; } }
      if (to) { const r = E.adjustInHand(x, to, amt, 0); if (r) { x = r; changed = true; } }
      return changed ? x : false;
    });
  }
  async function giveChips(pid, amt) {
    amt = Math.round(amt);
    if (!(amt > 0)) throw new Error('Pick an amount');
    await mutateSession((s) => {
      s.stacks[pid] = (s.stacks[pid] || 0) + amt;
      s.issued[pid] = (s.issued[pid] || 0) + amt;
      logEntry(s, { t: 'issue', p: pid, a: amt });
    });
    await syncHand(null, pid, amt, 0);
    toast('Bank gave ' + rs(amt) + ' to ' + nm(pid));
  }
  async function lend(from, to, amt, kind) {
    amt = Math.round(amt);
    if (!(amt > 0)) throw new Error('Pick an amount');
    let before = null;
    if (handLive()) {
      const h = await S.store.get(handPath());
      if (h && h.status !== 'done') E.adjustInHand(h, from, -amt, S.session.stacks[from] || 0); // throws if not enough free chips
    }
    await mutateSession((s) => {
      before = s.stacks[from] || 0;
      if ((s.stacks[from] || 0) < amt) throw new Error(nm(from) + ' has only ' + rs(s.stacks[from] || 0));
      s.stacks[from] -= amt;
      s.stacks[to] = (s.stacks[to] || 0) + amt;
      s.loans.push({ from, to, amt, ts: Date.now(), kind: kind || 'loan' });
      if (!handLive()) autoTopUp(s, [from]);
      logEntry(s, { t: kind || 'loan', from, to, a: amt });
    });
    await syncHand(from, to, amt, before);
    toast((kind === 'repay' ? 'Repaid ' : 'Lent ') + rs(amt));
  }
  // All-in game: everyone sets their limit for the NEXT hand before it can be dealt.
  async function setCap(v, pid) {
    pid = pid || S.me.id;
    const n = Math.max(0, Math.round(Number(v) || 0));
    await mutateSession((s) => {
      const N = (s.handNo || 0) + 1;
      if (!s.capRound || s.capRound.no !== N) s.capRound = { no: N, caps: {} };
      s.capRound.caps[pid] = n;
      s.caps = s.caps || {}; s.caps[pid] = n;
    });
    toast(n ? 'All-in limit set: ' + rs(n) : 'No limit set');
  }
  function seatsFor(s) {
    return s.order.filter((p) => s.players[p] && !s.players[p].out && !s.players[p].left && (s.stacks[p] || 0) > 0);
  }
  function nextDealer(s) {
    const seats = seatsFor(s);
    if (!seats.length) return null;
    if (!s.lastDealer || s.order.indexOf(s.lastDealer) < 0) return s.firstDealer && seats.includes(s.firstDealer) ? s.firstDealer : null;
    const i = s.order.indexOf(s.lastDealer);
    for (let k = 1; k <= s.order.length; k++) { const p = s.order[(i + k) % s.order.length]; if (seats.includes(p)) return p; }
    return null;
  }
  function capsPending(s) {
    const N = (s.handNo || 0) + 1;
    const got = s.capRound && s.capRound.no === N ? s.capRound.caps : {};
    return seatsFor(s).filter((p) => !(p in got) && !s.players[p].offline);
  }
  function canChooseGame() {
    const s = S.session;
    const d = nextDealer(s);
    return isAdmin() || (d && d === S.me.id);
  }
  async function saveSettings(patch) {
    await mutateSession((s) => { s.settings = { ...s.settings, ...patch }; });
  }

  /* ---------- hand lifecycle ---------- */
  // Online cards: only the admin's phone may hold the deck, so a dealer who isn't
  // admin sends a "please deal" request and the admin's phone deals it.
  async function requestDeal() { await dealHand(); }
  // Offline players' cards: only the admin plays for them, so only the admin reads these.
  const offFetching = {};
  async function fetchOffHole(pid, no) {
    if (offFetching[pid] === no) return;
    offFetching[pid] = no;
    try { const d = await S.store.get(holePath(pid)); if (d && d.no === no) { S.offHoles = { ...(S.offHoles || {}), [pid]: d }; render(); } } catch (e) {}
  }
  let dealingNow = false;
  async function dealHand() {
    const cur = await S.store.get(handPath());
    if (cur && cur.status !== 'done') throw new Error('A hand is already running');
    // Repair: a finished hand that never got settled → settle it now.
    if (cur && cur.status === 'done' && (S.session.appliedHand || 0) < cur.no) await applyResult(cur);
    const curNo = cur ? cur.no : 0;
    let hand, prevDealer, topped = [];
    await mutateSession((s) => {
      // Repair: a deal that failed halfway (hand number moved on but no hand was created).
      if ((s.appliedHand || 0) < (s.handNo || 0) && curNo < s.handNo) { s.handNo = Math.max(curNo, s.appliedHand || 0); }
      if ((s.appliedHand || 0) < (s.handNo || 0)) throw new Error('Last hand is still being settled — wait a second');
      prevDealer = s.lastDealer || null;
      s.dealRequest = null;
      topped = autoTopUp(s); // anyone below ₹1,000 gets ₹2,000 before the deal
      const seats = seatsFor(s);
      if (seats.length < 2) throw new Error('Need at least 2 players with chips (bank gives chips in Players)');
      const dealer = nextDealer(s) || seats[Math.floor(Math.random() * seats.length)];
      const st = s.settings;
      const N = (s.handNo || 0) + 1;
      const game = st.game === 'allin' ? 'holdem' : st.game;
      const handMax = game === 'limit' ? (st.maxVariation || 700) : (st.maxHoldem || 1000);
      let caps = {};
      if (game === 'allin') {
        const waiting = capsPending(s);
        if (waiting.length) throw new Error('Waiting for all-in limits from: ' + waiting.map((p) => s.players[p].name).join(', '));
        caps = (s.capRound && s.capRound.no === N && s.capRound.caps) || {};
      }
      hand = E.startHand({
        no: N, game, mode: st.mode, seats, dealer, handMax,
        stacks: s.stacks, caps, limitStructure: st.limitStructure, lastLimit: st.lastLimit,
      });
      s.handNo = hand.no; s.lastDealer = dealer;
    });
    if (topped.length) toast('🏦 Auto top-up ' + rs(TOPUP_AMT) + ': ' + topped.map((p) => nm(p)).join(', '));
    try {
      if (split() && hand.mode === 'online') {
        // The deck is split into sealed pieces: each player's own cards, and one piece per table round.
        // Firebase only opens a round's cards once the game reaches that round, so ANY phone can deal them.
        const sec = E.unseal(hand.secret, hand.key);
        const g = E.GAMES[hand.game];
        const deck = sec.deck.slice();
        const pieces = [1, 2, 3].map((st) => ({ st, cards: deck.splice(0, g.board[st]) }));
        await Promise.all([
          ...hand.seats.map((p) => S.store.set(holePath(p), {
            uid: S.session.players[p] && !S.session.players[p].offline ? p : 'host', pid: p, cards: sec.holes[p], no: hand.no,
          })),
          ...pieces.map((x) => S.store.set(boardPath(x.st), { no: hand.no, street: x.st, cards: x.cards })),
        ]);
      }
      hand.turnAt = Date.now(); hand.turnTo = hand.toAct;
      await S.store.set(handPath(), strip(hand));
    } catch (e) {
      // Undo the half-done deal so the table isn't stuck.
      await mutateSession((s) => { if (s.handNo === hand.no && (s.appliedHand || 0) < hand.no) { s.handNo = hand.no - 1; s.lastDealer = prevDealer; } else return false; });
      throw new Error('Could not deal — try again');
    }
    S.ui.raise = 0;
    if (hand.status === 'done') await applyResult(hand);
  }

  async function handAction(fn, opts) {
    let after;
    const seenV = S.hand && S.hand.v;
    const useSecret = false; // the deck is no longer kept on one phone
    const sec = useSecret ? await S.store.get(secretPath()) : null;
    const step = (h) => {
      if (!h) throw new Error('No hand running');
      if (seenV && h.v !== seenV && !(opts && opts.ignoreV)) throw new Error('Table just changed — look again');
      after = fn(attach(h, sec));
      if (after && after.toAct && (after.toAct !== h.toAct || after.street !== h.street || after.log.length !== h.log.length || !h.turnAt)) {
        after.turnAt = Date.now(); after.turnTo = after.toAct;
      }
      return strip(after);
    };
    if (S.store.mutate) await S.store.mutate(handPath(), step);
    else await S.store.lock(handPath(), async () => { const h = await S.store.get(handPath()); await S.store.set(handPath(), step(h)); });
    if (useSecret && after && sec && after.secret && after.secret !== sec.secret) {
      await S.store.set(secretPath(), { secret: after.secret, key: after.key, no: after.no });
    }
    S.ui.raise = 0;
    if (after && after.status === 'done') await applyResult(after);
  }
  let resuming = false;
  // Any phone can deal the next table cards or finish a showdown once the game reaches that point.
  async function hostResume() {
    if (resuming) return;
    resuming = true;
    try {
      const h = await S.store.get(handPath());
      if (!h || (h.status !== 'dealing' && h.status !== 'reveal')) return;
      const g = E.GAMES[h.game];
      const pieces = await Promise.all([1, 2, 3].filter((st) => st <= h.street).map((st) => S.store.get(boardPath(st))));
      const board = [];
      for (const pc of pieces) { if (!pc || pc.no !== h.no) throw new Error('Cards not ready yet'); board.push(...pc.cards); }
      const holes = {};
      if (h.status === 'reveal') {
        for (const p of h.seats.filter((q) => !h.folded[q])) {
          const d = await S.store.get(holePath(p));
          if (!d || d.no !== h.no) throw new Error('Cards not ready yet');
          holes[p] = d.cards;
        }
      }
      await handAction((cur) => {
        if (cur.no !== h.no || cur.v !== h.v) throw new Error('skip');
        const x = JSON.parse(JSON.stringify(cur));
        x.board = board.slice(0, g.board.slice(1, x.street + 1).reduce((a, b) => a + b, 0));
        x.owed = 0;
        x.key = 'k' + x.no; x.secret = E.seal({ deck: [], holes }, x.key);
        return E.resume(x);
      }, { ignoreV: true });
    } catch (e) {
      if (e.message !== 'skip') { console.warn(e); setTimeout(() => { resuming = false; run(hostResume); }, 1500); }
    } finally { resuming = false; }
  }
  let holeFetch = null;
  async function fetchMyHole(no) {
    if (holeFetch === no) return;
    holeFetch = no;
    // Keep trying while this hand is running (weak network / slow phone).
    for (let i = 0; i < 60; i++) {
      if (!S.hand || S.hand.no !== no || S.hand.status === 'done') break;
      try {
        const d = await S.store.get(holePath(S.me.id));
        if (d && d.no === no) { S.myHole = d; render(); holeFetch = null; return; }
      } catch (e) {}
      await new Promise((r) => setTimeout(r, i < 5 ? 800 : 2000));
    }
    holeFetch = null;
  }
  function needMyHole() {
    const d = S.hand;
    return d && split() && d.mode === 'online' && d.seats.includes(S.me.id) && d.status !== 'done' && !(S.myHole && S.myHole.no === d.no);
  }

  // Auto top-up: anyone at the table who drops below ₹1,000 gets ₹2,000 from the bank automatically.
  const TOPUP_BELOW = 1000, TOPUP_AMT = 2000;
  function autoTopUp(s, only) {
    const done = [];
    for (const p of s.order || []) {
      const pl = s.players[p];
      if (!pl || pl.left || pl.out || (only && !only.includes(p))) continue;
      if ((s.stacks[p] || 0) < TOPUP_BELOW) {
        s.stacks[p] = (s.stacks[p] || 0) + TOPUP_AMT;
        s.issued[p] = (s.issued[p] || 0) + TOPUP_AMT;
        logEntry(s, { t: 'issue', p, a: TOPUP_AMT, auto: true });
        done.push(p);
      }
    }
    return done;
  }
  async function applyResult(h) {
    let applied = false, topped = [];
    await mutateSession((s) => {
      if ((s.appliedHand || 0) >= h.no || s.handNo !== h.no) return false;
      for (const p in h.result.delta) s.stacks[p] = (s.stacks[p] || 0) + h.result.delta[p];
      if (!s.played) { // start counting per player; existing players keep tonight's hands so far
        s.played = {};
        for (const q of s.order || []) s.played[q] = s.appliedHand || 0;
      }
      for (const q of h.seats) s.played[q] = (s.played[q] || 0) + 1;
      s.appliedHand = h.no;
      applied = true;
      topped = autoTopUp(s);
    });
    if (topped.length) toast('🏦 Auto top-up ' + rs(TOPUP_AMT) + ': ' + topped.map((p) => nm(p)).join(', '));
    if (!applied) return;
    const names = {};
    h.seats.forEach((p) => (names[p] = nm(p)));
    await S.store.set(sessPath() + '/hands/h' + String(h.no).padStart(5, '0'), {
      no: h.no, ts: Date.now(), game: h.game, mode: h.mode, dealer: h.dealer, board: h.board || [],
      pots: h.result.pots.map((p) => ({ amt: p.amt, winners: p.winners })), delta: h.result.delta,
      how: h.result.how, names,
      shown: h.shown ? Object.fromEntries(Object.entries(h.shown).map(([p, v]) => [p, { cards: v.cards, name: v.name }])) : null,
    });
  }

  function actorPid() {
    const h = S.hand;
    if (!h || h.status !== 'betting') return null;
    if (h.toAct === S.me.id) return S.me.id;
    const pl = S.session.players[h.toAct];
    if (isAdmin() && pl && pl.offline) return h.toAct;
    return null;
  }

  /**
   * Final result with the early-leaver rule: anyone who left (or ended the night) while in profit
   * before the minimum hands gives up that profit; it goes to the player who lost the most.
   */
  /**
   * Final result. Rule: any player who played fewer than the minimum hands (60 / 45 / 35, by how many
   * players were at the table at the end) cannot finish in profit — their profit goes to the biggest loser.
   * Always worked out fresh from the night's chips, so recalculating any number of times gives the same answer.
   * counts: optional {player: hands played} (e.g. counted from the night's hand history).
   */
  function finalRows(s, ids, ender, counts) {
    const rows = E.ledger(s, ids);
    const forfeits = [];
    const atEnd = ids.filter((q) => !s.players[q].left).length || ids.length;
    const need = minHands(atEnd);
    const played = (p) => (counts && counts[p] != null ? counts[p] : (counts ? 0 : handsPlayed(s, p)));
    for (const p of ids) rows[p].hands = played(p);
    const short = (p) => {
      const pl = s.players[p];
      if (!pl) return false;
      if (pl.earlyProfit) return true;
      return played(p) < need;
    };
    let surplus = 0;
    for (const p of ids) {
      if (rows[p].net > 0 && short(p)) { forfeits.push({ from: p, amt: rows[p].net, hands: played(p), need }); surplus += rows[p].net; rows[p].forfeit = rows[p].net; rows[p].net = 0; }
    }
    if (surplus > 0) {
      const losers = ids.filter((p) => !rows[p].forfeit && rows[p].net < 0).sort((a, b) => rows[a].net - rows[b].net);
      if (losers.length) {
        const to = losers[0];
        rows[to].bonus = surplus; rows[to].net += surplus;
        forfeits.forEach((f) => (f.to = to));
      } else {
        for (const f of forfeits) { rows[f.from].net += f.amt; delete rows[f.from].forfeit; }
        forfeits.length = 0;
      }
    }
    return { rows, forfeits, need };
  }
  // Hands each player was dealt into, counted from a night's hand history (each saved hand lists its players).
  function countsFromHistory(rows) {
    if (!rows || !rows.length) return null;
    const c = {};
    for (const r of rows) for (const p of Object.keys(r.names || r.delta || {})) c[p] = (c[p] || 0) + 1;
    return c;
  }
  async function endNight() {
    if (!isAdmin() && isPlayer() && !leaveCheck(S.me.id).ok) return;
    // A hand in progress is cancelled: everyone gets back what they put in (dabba included).
    const cur = await S.store.get(handPath());
    let voided = null;
    if (cur && cur.status !== 'done') {
      voided = cur.no;
      const zero = {}; cur.seats.forEach((p) => (zero[p] = 0));
      await mutate(handPath(), (h) => {
        if (!h || h.status === 'done') return false;
        return { ...h, status: 'done', toAct: null, undo: null, lastActor: null, v: (h.v || 0) + 1,
          result: { how: 'void', pots: [], payout: zero, delta: zero }, refunded: { ...h.contrib } };
      });
    }
    const ids = pids();
    await mutateSession((s) => {
      if (voided && (s.appliedHand || 0) < voided) { s.appliedHand = voided; logEntry(s, { t: 'void', no: voided }); }
      const { rows, forfeits } = finalRows(s, ids, isPlayer() ? S.me.id : null);
      s.final = { rows, pays: E.settleUp(rows), forfeits, forfeitChecked: true, at: Date.now() };
      s.status = 'closed'; s.endedBy = S.me.id;
    });
    await mutate('config/main', (c) => ({ ...(c || {}), activeSessionId: null }));
  }

  async function sendChat() {
    const text = (S.ui.chat || '').trim();
    if (!text) return;
    S.ui.chat = '';
    await S.store.add(sessPath() + '/chat', { by: S.me.id, name: nm(S.me.id), text: text.slice(0, 500), ts: Date.now() });
  }

  /* ---------- turn alert: beep + vibration + voice ---------- */
  let soundOn = true, audioCtx = null;
  try { soundOn = localStorage.getItem('poker-sound') !== 'off'; } catch (e) {}
  function unlockAudio() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      if (window.speechSynthesis && !unlockAudio.spoke) { const u = new SpeechSynthesisUtterance(''); speechSynthesis.speak(u); unlockAudio.spoke = true; }
    } catch (e) {}
  }
  document.addEventListener('click', unlockAudio, true);
  document.addEventListener('touchstart', unlockAudio, { capture: true, passive: true });
  function beep() {
    if (!audioCtx) return;
    try {
      const t = audioCtx.currentTime;
      [0, 0.18].forEach((off, i) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = i ? 1046 : 784;
        g.gain.setValueAtTime(0.0001, t + off); g.gain.exponentialRampToValueAtTime(0.35, t + off + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.16);
        o.connect(g); g.connect(audioCtx.destination); o.start(t + off); o.stop(t + off + 0.17);
      });
    } catch (e) {}
  }
  function alertMe(text) {
    try { navigator.vibrate && navigator.vibrate([150, 80, 150]); } catch (e) {}
    if (!soundOn) return;
    beep();
    try { if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(text); u.lang = 'en-IN'; setTimeout(() => speechSynthesis.speak(u), 400); } } catch (e) {}
  }
  function limitPendingForMe() {
    const s = S.session;
    if (!s || s.status !== 'open' || !s.settings || s.settings.game !== 'allin') return false;
    if (handLive()) return false;
    // the last hand must be fully loaded and finished on this phone (avoids a false pop-up right after a deal)
    if (s.handNo && (!S.hand || S.hand.no !== s.handNo || S.hand.status !== 'done')) return false;
    if (!isPlayer() || !seatsFor(s).includes(S.me.id)) return false;
    return capsPending(s).includes(S.me.id);
  }
  function notifyTurn(pid) {
    S.turnFlash = Date.now();
    try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) {}
    if (!soundOn) return;
    beep();
    try {
      if (window.speechSynthesis) {
        speechSynthesis.cancel();
        const who = nm(pid);
        const u = new SpeechSynthesisUtterance(pid === S.me.id ? 'Your turn, ' + who : who + "'s turn");
        u.lang = 'en-IN'; u.rate = 1;
        setTimeout(() => speechSynthesis.speak(u), 400);
      }
    } catch (e) {}
  }

  /* ---------- voice notes (own hosting) ---------- */
  let rec = null, recChunks = [], recTimer = null, recStart = 0, recTick = null;
  const blobToDataURL = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });
  async function toggleRecord() {
    if (rec) { rec.stop(); return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) throw new Error('Voice notes are not supported in this browser');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { throw new Error('Microphone blocked — allow it in your browser settings'); }
    const types = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
    const mime = types.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
    const r = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 24000 } : { audioBitsPerSecond: 24000 });
    recChunks = [];
    r.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
    r.onstop = () => run(async () => {
      stream.getTracks().forEach((t) => t.stop());
      clearTimeout(recTimer); clearInterval(recTick);
      const dur = Math.round((Date.now() - recStart) / 1000);
      const blob = new Blob(recChunks, { type: r.mimeType || mime || 'audio/webm' });
      rec = null; render();
      if (dur < 1 || !blob.size) return;
      const url = await blobToDataURL(blob);
      if (url.length > 900000) throw new Error('Voice note too long');
      await S.store.add(sessPath() + '/chat', { by: S.me.id, name: nm(S.me.id), audio: url, dur, ts: Date.now() });
    });
    rec = r;
    r.start();
    recStart = Date.now();
    recTimer = setTimeout(() => { if (rec) rec.stop(); }, 30000);
    recTick = setInterval(render, 1000);
    render();
  }

  /* ---------- dictation (voice → text) ---------- */
  let dictState = 'idle';
  async function setupDictation() {
    if (S.store.dictationReady) S.store.dictation = await S.store.dictationReady;
    const d = S.store.dictation;
    if (!d) return;
    render();
    d.onPartial(({ text }) => { S.ui.partial = text; render(); });
    d.onFinal(({ text }) => {
      S.ui.chat = (S.ui.chat ? S.ui.chat + text : text.replace(/^\s+/, ''));
      S.ui.partial = ''; render();
    });
    d.onState(({ state, reason }) => {
      dictState = state;
      if (state === 'idle' && reason === 'not_granted') toast('Microphone not allowed — use your keyboard mic', true);
      render();
    });
  }
  function toggleMic() {
    const d = S.store.dictation;
    if (!d) return;
    if (d.active()) { d.stop(); return; }
    d.start().catch((e) => { if (e && e.code !== 'stopped') toast('Voice not available here — use your keyboard mic', true); });
  }

  /* ---------- subscriptions ---------- */
  function subscribeSession(sid) {
    S.unsub.forEach((u) => { try { u(); } catch (e) {} });
    S.unsub = [];
    S.sid = sid; S.session = null; S.hand = null; S.history = []; S.chat = [];
    S.secretSub = null; S.secret = null; S.myHole = null; holeFetch = null;
    if (!sid) { render(); return; }
    S.unsub.push(S.store.onDoc('sessions/' + sid, (d) => {
      S.lastLive = Date.now();
      const wasPending = limitPendingForMe();
      S.session = d;
      if (d && S.announceNight === d.id) {
        S.announceNight = null;
        if (d.adminId !== S.me.id) {
          const host = (d.players[d.adminId] && d.players[d.adminId].name) || 'A friend';
          toast('🎲 ' + host + ' started "' + d.name + '" — join now!');
          alertMe(host + ' started a poker night');
        }
      }
      const nudged = d && d.nudge && d.nudge.at > (S.lastNudge || 0) && S.cfgSeen;
      if (d && d.nudge) S.lastNudge = Math.max(S.lastNudge || 0, d.nudge.at);
      if (limitPendingForMe() && (!wasPending || nudged)) {
        alertMe(nudged ? (nm(d.nudge.by) + ' is waiting. Set your all-in limit') : 'Set your all-in limit');
        if (!S.ui.modal || S.ui.modal.type !== 'cap') { S.ui.modal = { type: 'cap' }; S.ui.cap = null; } // pop-up opens by itself
      }
      if (S.ui.modal && S.ui.modal.type === 'cap' && !limitPendingForMe() && !S.ui.capEditing) S.ui.modal = null;
      if (d && d.dealRequest && d.dealRequest.forHand === (d.handNo || 0) + 1 && isAdmin() && !dealingNow) {
        dealingNow = true;
        setTimeout(() => run(async () => {
          try { await dealHand(); }
          catch (e) { await mutateSession((s) => { s.dealRequest = null; }); throw e; }
        }).finally(() => { dealingNow = false; }), 200);
      }
      render();
    }, onErr));
    S.unsub.push(S.store.onDoc('sessions/' + sid + '/live/hand', onHand, onErr));
    S.histUnsub = null;
    if (S.tab === 'hands') watchHistory(true);
    S.unsub.push(S.store.onQuery('sessions/' + sid + '/chat', { orderBy: 'ts', dir: 'desc', limit: 30 }, (rows) => { S.chat = rows.reverse(); render(); }, onErr));
  }
  // Reads are counted by Firebase's free daily limit, so heavy lists load only when someone looks at them.
  function watchHistory(on) {
    if (on && !S.histUnsub && S.sid) {
      S.histUnsub = S.store.onQuery('sessions/' + S.sid + '/hands', { orderBy: 'no', dir: 'desc', limit: 60 }, (rows) => { S.history = rows; render(); }, onErr);
    } else if (!on && S.histUnsub) { try { S.histUnsub(); } catch (e) {} S.histUnsub = null; }
  }
  function watchNights(on) {
    if (on && !S.nightsUnsub) subscribeNights();
    else if (!on && S.nightsUnsub) { try { S.nightsUnsub(); } catch (e) {} S.nightsUnsub = null; }
  }
  function onHand(d, fromPoll) {
      if (!fromPoll) S.lastLive = Date.now();
      if (d && d.status === 'betting' && d.toAct) {
        const key = d.no + ':' + d.v + ':' + d.toAct;
        // When the turn started is saved with the hand, so a refresh doesn't restart the 30 seconds.
        const now = Date.now();
        const at = d.turnAt && d.turnTo === d.toAct && Math.abs(now - d.turnAt) < 10 * 60000 ? Math.min(d.turnAt, now) : now;
        if (!S.turnSeen || S.turnSeen.key !== key) S.turnSeen = { key, at, p: d.toAct, warned: false, fired: false };
        else if (at < S.turnSeen.at) S.turnSeen.at = at;
      } else S.turnSeen = null;
      const wasActor = actorPid();
      const prevKey = S.hand && S.hand.no + ':' + S.hand.toAct;
      S.hand = d;
      const nowActor = actorPid();
      if (nowActor && (nowActor !== wasActor || prevKey !== d.no + ':' + d.toAct)) notifyTurn(nowActor);
      // Fallback: if a finished hand wasn't settled (someone's phone dropped), the admin settles it.
      if (needMyHole()) fetchMyHole(d.no);
      // Any phone moves the game on — nobody's phone (not even the admin's) has to stay open.
      if (d && split() && (d.status === 'dealing' || d.status === 'reveal')) setTimeout(() => run(hostResume), 200 + Math.random() * 600);
      clearTimeout(S.applyTimer);
      if (d && d.status === 'done' && S.session && (S.session.appliedHand || 0) < d.no) {
        S.applyTimer = setTimeout(() => run(() => applyResult(d)), 1500 + Math.random() * 2500);
      }
      render();
  }
  // Safety net: if live updates stall (Safari, weak network), check the table every few seconds.
  async function pollTable() {
    if (!S.sid || document.hidden || !S.store || S.store.kind !== 'firebase') return;
    try {
      const d = await S.store.get(handPath());
      if (d && (!S.hand || d.no !== S.hand.no || d.v !== S.hand.v || d.status !== S.hand.status)) {
        S.stalls = (S.stalls || 0) + 1;
        onHand(d, true);
        if (S.stalls >= 2) { S.stalls = 0; resubscribe(); } // live updates stuck on this phone → reconnect
      } else S.stalls = 0;
    } catch (e) {}
    if (needMyHole()) fetchMyHole(S.hand.no);
  }
  function resubscribe() {
    const sid = S.sid; if (!sid) return;
    const keepHole = S.myHole;
    subscribeSession(sid);
    S.myHole = keepHole;
  }
  async function hardRefresh() {
    toast('Refreshing…');
    resubscribe();
    await refreshAll();
    const d = S.hand; if (d && needMyHole()) { holeFetch = null; fetchMyHole(d.no); }
  }
  // Automatic refresh every 10 seconds: re-reads the table, players and your cards
  // in the background (no page reload, so nothing you're typing is lost).
  async function autoRefresh() {
    if (!S.sid || document.hidden || !S.store || S.store.kind !== 'firebase') return;
    // Only when live updates have gone quiet on this phone — saves the free daily quota.
    if (Date.now() - (S.lastLive || 0) < 20000 && !needMyHole()) return;
    try {
      const sd = await S.store.get(sessPath());
      if (sd && JSON.stringify(sd) !== JSON.stringify(S.session)) { S.session = sd; render(); }
    } catch (e) {}
    await pollTable();
  }
  setInterval(autoRefresh, 10000);

  /* ---------- 30-second turn timer ---------- */
  function secsLeft() {
    if (!S.turnSeen || !S.hand || S.hand.status !== 'betting') return null;
    return Math.max(0, TURN_SECS - Math.floor((Date.now() - S.turnSeen.at) / 1000));
  }
  setInterval(() => {
    const t = secsLeft();
    if (t == null) return;
    document.querySelectorAll('[data-tmr]').forEach((el) => { el.textContent = t; el.parentElement.classList.toggle('hurry', t <= 10); });
    document.querySelectorAll('[data-forcemove]').forEach((el) => { el.style.display = t > 0 ? 'none' : ''; }); // admin button only after time is up
    const ts = S.turnSeen;
    if (t <= 10 && !ts.warned && actorPid()) { ts.warned = true; beep(); }
    const over = (Date.now() - ts.at) / 1000;
    // The admin's phone enforces at 30s; any other phone steps in at 45s if the admin's phone is away.
    if (ts.jitter == null) ts.jitter = Math.random() * 2;
    if (!ts.fired && over >= TURN_SECS + ts.jitter) { // every phone watches the clock, so the game never waits for one phone
      ts.fired = true;
      timeoutTurn(ts.key, ts.p).catch((e) => console.warn(e)).finally(() => {
        // Still the same turn after trying? Fetch a fresh copy of the table and try again in 3 seconds.
        if (S.turnSeen === ts) setTimeout(() => { pollTable(); if (S.turnSeen === ts) ts.fired = false; }, 3000);
      });
    }
  }, 1000);
  async function timeoutTurn(key, p) {
    const misses = ((S.session && S.session.misses) || {})[p] || 0;
    let did = null;
    try {
      await handAction((h) => {
        if (h.no + ':' + h.v + ':' + h.toAct !== key) throw new Error('skip');
        const o = E.options(h, p);
        did = misses === 0 && o && o.canCheck ? 'check' : 'fold';
        const x = E.act(h, p, { type: did });
        const last = x.log[x.log.length - 1]; if (last) last.auto = true;
        x.undo = null; x.lastActor = null;
        return x;
      });
    } catch (e) {
      if (e.message === 'skip' || /changed/.test(e.message)) { await pollTable(); return; }
      throw e;
    }
    await mutateSession((s) => { s.misses = s.misses || {}; s.misses[p] = misses + 1; });
    toast('⏱ ' + nm(p) + ' ran out of time — ' + (did === 'check' ? 'auto-checked' : 'folded'));
  }
  async function clearMisses(p) {
    if (((S.session && S.session.misses) || {})[p]) await mutateSession((s) => { if (s.misses && s.misses[p]) { s.misses[p] = 0; } else return false; });
  }
  async function refreshAll() {
    if (!S.sid || !S.store || S.store.kind !== 'firebase') return;
    try {
      const sd = await S.store.get(sessPath()); if (sd) { S.session = sd; render(); }
    } catch (e) {}
    pollTable();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAll(); });
  window.addEventListener('online', refreshAll);
  window.addEventListener('pageshow', refreshAll);
  function onErr(e) {
    console.warn('store error', e);
    S.connErr = (e && (e.code || e.message)) || 'error';
    render();
  }

  /* ---------- rendering ---------- */
  function render() {
    const playing = [...document.querySelectorAll('audio')].some((a) => !a.paused);
    if (playing && S.tab === 'chat') { clearTimeout(S.rerender); S.rerender = setTimeout(render, 800); return; }
    if (!S.ready) { $app.innerHTML = `<div class="empty" style="padding-top:40vh">Shuffling the deck…</div>`; return; }
    const ae = document.activeElement;
    const focusKey = ae && ae.dataset && ae.dataset.bind;
    const selStart = ae && ae.selectionStart;
    const scrollMsgs = document.querySelector('.msgs');
    const atBottom = scrollMsgs ? scrollMsgs.scrollHeight - scrollMsgs.scrollTop - scrollMsgs.clientHeight < 40 : true;

    let body = '';
    const banners = [];
    if (S.store.kind === 'memory') banners.push(`<div class="banner info">Preview mode — data stays on this device only. Open the shared link signed in to play with friends.</div>`);
    if (S.connErr) banners.push(/resource|quota|exhausted/i.test(S.connErr)
      ? `<div class="banner">The game's free daily limit on Firebase is used up. It resets at about 1:30 pm (India time). (${esc(S.connErr)})</div>`
      : `<div class="banner">Connection problem (${esc(S.connErr)}). Close the page and open the link again in a minute.</div>`);
    if (S.store.canWrite === false) banners.push(`<div class="banner">You can watch but not play. Ask the host to invite you as an <b>Editor</b>.</div>`);

    if (!S.session || S.session.status === 'closed') body = lobbyView();
    else if (!isPlayer() && !isAdmin()) body = joinView();
    else if (S.tab === 'table') body = tableView();
    else if (S.tab === 'players') body = playersView();
    else if (S.tab === 'hands') body = handsView();
    else if (S.tab === 'chat') body = chatView();
    else if (S.tab === 'settle') body = settleView();

    const compact = S.tab === 'table' && handLive();
    const top = compact
      ? `<div class="top compact"><div class="brand">♠ Poker <b>Night</b></div><button class="btn sm ghost" data-act="sound" title="Turn alerts">${soundOn ? '🔊' : '🔇'}</button><button class="btn sm ghost" data-act="refresh" title="Refresh table">↻</button><div class="sub gameinfo">${gameInfo(S.hand)}</div></div>`
      : `<div class="top"><div class="brand">♠ Poker <b>Night</b></div><button class="btn sm ghost" data-act="sound" title="Turn alerts">${soundOn ? '🔊' : '🔇'}</button>${S.sid ? '<button class="btn sm ghost" data-act="refresh" title="Refresh table">↻</button>' : ''}<div class="sub">${S.session && S.session.status === 'open' ? esc(S.session.name) + ' · ' + (S.session.settings.mode === 'online' ? 'online' : 'real cards') + '<br>' + hostLine(S.session) + '<br>' : ''}${esc(S.me.name || '')}${S.session && isAdmin() ? ' · admin' : ''}</div></div>`;
    const showNav = S.session && S.session.status === 'open' && (isPlayer() || isAdmin());
    const unread = S.chat.length && S.chat[S.chat.length - 1].ts > S.lastSeenChat && S.tab !== 'chat' && S.chat[S.chat.length - 1].by !== S.me.id;
    const myTurn = S.hand && S.hand.status === 'betting' && actorPid();
    const nav = showNav ? `<div class="nav"><div class="in">
      ${navBtn('table', '🂡', 'Table', myTurn && S.tab !== 'table')}
      ${navBtn('players', '👥', 'Players', isAdmin() && S.session.requests && Object.keys(S.session.requests).length)}
      ${navBtn('hands', '📜', 'Hands')}
      ${navBtn('chat', '💬', 'Chat', unread)}
      ${navBtn('settle', '🧮', 'Settle')}
    </div></div>` : '';
    if (!myTurn && S.session && limitPendingForMe()) banners.unshift(`<div class="yourturn" data-act="modal" data-m="cap">🔔 SET YOUR ALL-IN LIMIT · HAND #${(S.session.handNo || 0) + 1}</div>`);
    if (myTurn && !(S.tab === 'table' && handLive())) banners.unshift(`<div class="yourturn" data-act="tab" data-v="table">🔔 ${actorPid() === S.me.id ? 'YOUR TURN' : esc(nm(actorPid())) + "'S TURN (you play for them)"}</div>`);
    const inLobby = !S.session || S.session.status === 'closed';
    const strip = window.WA_LOGO && !inLobby ? `<div class="wa-strip"><img src="${window.WA_LOGO}" alt="Webapprise"></div>` : '';
    $app.innerHTML = strip + top + banners.join('') + `<div class="wrap">${body}</div>` + nav + modalView();

    if (focusKey) {
      const el = $app.querySelector(`[data-bind="${focusKey}"]`);
      if (el) { el.focus(); try { if (selStart != null) el.setSelectionRange(selStart, selStart); } catch (e) {} }
    }
    const m = document.querySelector('.msgs');
    if (m && atBottom) m.scrollTop = m.scrollHeight;
    if (S.tab === 'chat' && S.chat.length) S.lastSeenChat = S.chat[S.chat.length - 1].ts;
    document.title = (myTurn ? '🔔 Your turn · ' : '') + 'Poker Night';
  }
  const navBtn = (t, i, l, dot) => `<button data-act="tab" data-v="${t}" class="${S.tab === t ? 'on' : ''}"><span class="i">${i}</span>${l}${dot ? '<span class="dot"></span>' : ''}</button>`;

  function lobbyView() {
    let h = window.WA_LOGO ? `<div class="wa-hero"><div class="small">Presented by</div><img src="${window.WA_LOGO}" alt="Webapprise — Get it done"></div>` : '';
    if (S.store.canWrite !== false) {
      h += `<div class="card"><h3>Start a new night</h3>
        <div class="small mute" style="margin-bottom:6px">No game is running. Whoever starts the night becomes its admin, and everyone else who opens the link joins it.</div>
        <label class="lb">Name for tonight (optional)</label>
        <input class="in" data-bind="newNight" placeholder="Friday game" value="${esc(S.ui.newNight)}">
        <label class="lb">Your name at the table</label>
        <input class="in" data-bind="nick" placeholder="${esc(S.me.name || 'Host')}" value="${esc(S.ui.nick)}">
        <label class="lb">Cards for the whole night</label>
        <div class="seg"><button class="${S.ui.newMode !== 'online' ? 'on' : ''}" data-act="newMode" data-v="physical">Real cards</button><button class="${S.ui.newMode === 'online' ? 'on' : ''}" data-act="newMode" data-v="online">Online (app deals)</button></div>
        <div class="small mute" style="margin-top:6px">${S.ui.newMode === 'online' ? 'The app shuffles and deals. Everyone sees their cards on their phone.' : 'You deal real cards. The app handles chips, bets and accounts.'} This can't be changed once the night starts.</div>
        <div style="height:10px"></div>
        <button class="btn gold full" data-act="startNight">Start night</button></div>`;
    } else {
      h += `<div class="card empty">No game running right now.<br>The host will start one — keep this page open.</div>`;
    }
    h += pastNightsView();
    return h;
  }

  function hostLine(s) {
    if (!s) return '';
    const pl = s.players && s.players[s.adminId];
    const who = s.adminId === S.me.id ? 'you' : (pl && pl.name) || 'someone';
    const at = s.createdAt ? new Date(s.createdAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '';
    return `Started by <b style="color:var(--ink)">${esc(who)}</b>${at ? ' at ' + at : ''}`;
  }

  function joinView() {
    const s = S.session;
    const req = s.requests && s.requests[S.me.id];
    return `<div class="card"><h3>${esc(s.name)}</h3>
      <div class="small mute" style="margin-bottom:8px">${hostLine(s)}</div>
      ${req ? `<div class="empty">Waiting for ${esc((s.players[s.adminId] && s.players[s.adminId].name) || 'the host')} to add you…</div>` : `
      <label class="lb">Your name at the table</label>
      <input class="in" data-bind="nick" placeholder="${esc(S.me.name || 'Your name')}" value="${esc(S.ui.nick)}">
      <div style="height:10px"></div><button class="btn gold full" data-act="join">Ask to join</button>`}
      <div class="small mute" style="margin-top:10px">${pids().length} player(s) at the table</div></div>`;
  }

  function tableView() {
    const s = S.session, h = S.hand;
    let out = '';
    const handActive = h && h.no === s.handNo;
    if (!handActive || h.status === 'done') {
      if (handActive && h.status === 'done') out += resultCard(h);
      out += setupCard();

      out += seatsPreview();
      return out;
    }
    return liveTable(h);
  }

  /* ---------- Live hand: oval table + gold turn bar + bottom dock (no scrolling) ---------- */
  // Array.from keeps emoji whole (e.g. "CK 😎"); letters-only words are used for short names/initials.
  const isWord = (w) => /[A-Za-z0-9\u0900-\u097F]/.test(w);
  const shortName = (p) => {
    const w = String(nm(p)).trim().split(/\s+/);
    if (w.length < 2) return w[0];
    if (!isWord(w[1])) return w.join(' '); // keep emoji as is: "CK 😎"
    return w[0] + ' ' + Array.from(w[1])[0].toUpperCase() + '.';
  };
  const initials = (p) => {
    const w = String(nm(p)).trim().split(/\s+/).filter(isWord);
    const a = Array.from(w[0] || '?'), b = w[1] ? Array.from(w[1]) : [];
    return (a[0] + (b[0] || a[1] || '')).toUpperCase();
  };
  function lastMove(h, p) { return [...h.log].reverse().find((e) => e.p === p && e.t !== 'dabba' && e.s === h.street); }
  // e.g. "Variation · 100-100-100-400 · max ₹700" or "Hold'em · 5 cards · max ₹1,000"
  function gameInfo(h) {
    if (!h) return '';
    const pat = h.limits ? h.limits.join('-') : '5 cards';
    const name = h.game === 'limit' ? 'Variation' : E.GAMES[h.game].short;
    return `<b style="color:var(--gold)">${esc(name)} · ${pat}</b>${h.handMax ? '<br>max ' + rs(h.handMax) + '/hand' : ''}`;
  }
  function liveTable(h) {
    const g = E.GAMES[h.game];
    const pot = E.potTotal(h);
    const actor = h.status === 'betting' ? actorPid() : null;
    const street = h.status === 'showdown' || h.status === 'reveal' ? 'Showdown' : E.STREETS[h.street];
    const roundMax = h.status !== 'betting' ? '' : h.limits ? ' · round max ' + rs(h.limits[h.street] || 0) : (h.handMax ? ' · hand max ' + rs(h.handMax) : '');
    const lastBet = [...h.log].reverse().find((e) => (e.t === 'bet' || e.t === 'raise') && e.s === h.street);
    const betLine = lastBet ? `${esc(shortName(lastBet.p))} ${lastBet.t === 'raise' ? 'raised to' : 'bet'} ${rs(lastBet.a)}` : 'No bet yet';
    // 1. gold turn bar
    let bar;
    if (h.status === 'betting' && actor) {
      bar = `<div class="tbar mine"><div class="tsec"><span data-tmr>${secsLeft() ?? TURN_SECS}</span>s</div><div><div class="tbig">${actor === S.me.id ? 'YOUR TURN' : 'PLAY FOR ' + esc(shortName(actor)).toUpperCase()}</div><div class="tsub">${betLine} · ${street}${roundMax}</div></div></div>`;
    } else if (h.status === 'betting') {
      bar = `<div class="tbar"><div class="tsec"><span data-tmr>${secsLeft() ?? TURN_SECS}</span>s</div><div><div class="tbig">${esc(shortName(h.toAct))}'s turn</div><div class="tsub">${betLine} · ${street}${roundMax}</div></div></div>`;
    } else if (h.status === 'dealing' || h.status === 'reveal') {
      bar = `<div class="tbar"><div><div class="tbig">Dealing…</div><div class="tsub">The host's phone deals the cards — keep it open</div></div></div>`;
    } else {
      bar = `<div class="tbar"><div><div class="tbig">Showdown</div><div class="tsub">${isAdmin() ? 'Pick the winner below' : 'Show your cards — the host picks the winner'}</div></div></div>`;
    }
    // 2. seats around the oval, you at the bottom centre
    const seats = h.seats.slice();
    const meIdx = seats.indexOf(S.me.id);
    const ordered = meIdx >= 0 ? seats.slice(meIdx).concat(seats.slice(0, meIdx)) : seats;
    const n = Math.max(ordered.length, 2);
    const seatHTML = ordered.map((p, i) => {
      const ang = (90 + (i * 360) / n) * Math.PI / 180;
      const c = Math.cos(ang).toFixed(3), sn = Math.sin(ang).toFixed(3);
      const turn = h.status === 'betting' && h.toAct === p;
      const me = p === S.me.id;
      const lm = lastMove(h, p);
      let tag;
      if (h.folded[p]) tag = `<div class="stag">${lm && lm.auto ? '⏱ timed out' : 'folded'}</div>`;
      else if (h.allin[p]) tag = `<div class="spill red">${h.handMax && h.capped && h.capped[p] ? 'MAX ' + rs(h.contrib[p] - (p === h.dealer ? h.dabba : 0)) : 'ALL-IN'}</div>`;
      else if (h.roundBet[p]) tag = `<div class="spill">${rs(h.roundBet[p])}</div>`;
      else if (lm && lm.t === 'check') tag = `<div class="stag">${lm.auto ? '⏱ ' : ''}check</div>`;
      else tag = `<div class="stag">&nbsp;</div>`;
      const shown = h.shown && h.shown[p] ? `<div class="row" style="gap:2px;justify-content:center;margin-top:2px">${h.shown[p].cards.map((x) => cardHTML(x, 'xs')).join('')}</div>` : '';
      return `<button class="seat2 ${turn ? 'turn' : ''} ${h.folded[p] ? 'fold' : ''}" style="left:calc(50% + ${c} * (50% - 38px) - 38px);top:calc(50% + ${sn} * (50% - 50px) - 50px)" data-act="modal" data-m="seat" data-v="${esc(p)}" aria-label="${esc(nm(p))} details">
        <div class="av ${me ? 'me' : ''}">${me ? 'YOU' : esc(initials(p))}${turn ? `<span class="avt"><span data-tmr>${secsLeft() ?? TURN_SECS}</span>s</span>` : ''}${p === h.dealer ? '<span class="avd">D</span>' : ''}</div>
        <div class="snm">${me ? esc(shortName(p)) : esc(shortName(p))}</div>
        <div class="sch">${rs(h.behind[p])}</div>${tag}${shown}</button>`;
    }).join('');
    let center;
    if (h.mode === 'online') center = `<div class="row" style="gap:2px;justify-content:center;flex-wrap:nowrap">${boardHTML(h.board, h.game, 'mid', true)}</div>`;
    else {
      const say = h.status === 'showdown' ? 'Show your cards!' : ['Deal ' + g.hole + ' cards each', 'Deal the flop (3)', 'Deal the turn (1)', 'Deal the river (' + g.board[3] + ')'][h.street];
      center = `<div class="small" style="color:#d8efe6">🃏 ${say}</div>`;
    }
    const table = `<div class="oval"><div class="ovfelt"></div>
      <div class="ovmid"><div class="olbl">POT · ${esc(street)}</div><div class="opot">${rs(pot)}</div>${center}<div class="olbl" style="margin-top:4px">Hand #${h.no} · ${esc(g.short)}</div></div>
      ${seatHTML}</div>`;
    let out = bar + table;
    if (h.status === 'showdown') out += showdownPicker(h);
    out += dock(h, actor);
    return out;
  }

  function dock(h, actor) {
    const showFor = actor || S.me.id;
    // How much this player has put into this hand so far (dabba shown separately)
    const inHand = (p) => {
      if (h.contrib[p] == null) return '';
      const dab = p === h.dealer ? (h.dabba || 0) : 0;
      return `<div class="small" style="color:#d8efe6;white-space:nowrap">In hand <b style="color:var(--gold)">${rs(h.contrib[p])}</b>${dab ? ` <span class="mute">(+dabba)</span>` : ''}</div>`;
    };
    const cards = h.mode === 'online' ? (cardsOf(showFor) || []) : [];
    let handName = '';
    if (cards.length && h.board.length >= 3 && !h.folded[showFor]) handName = E.bestFor(h.game, cards, h.board).name;
    const label = actor && actor !== S.me.id ? esc(shortName(actor)) + "'s hand" : 'Your hand';
    let top = h.mode === 'online'
      ? `<div class="row" style="gap:5px">${cards.length ? cards.map((c) => cardHTML(c, 'dk')).join('') : (h.seats.includes(S.me.id) ? '<span class="small mute">Getting your cards…</span>' : '<span class="small mute">Watching</span>')}
          <div style="margin-left:6px"><div class="small mute">${label}</div><div style="font-weight:700">${h.folded[showFor] ? 'Folded' : esc(handName || '—')}</div></div>`
      : `<div class="row" style="gap:5px"><div><div class="small mute">Real cards</div><div style="font-weight:700">${h.folded[S.me.id] ? 'Folded' : 'Check your cards'}</div></div>`;
    let body = '';
    const change = E.canChange(h, S.me.id) || (isAdmin() && h.lastActor && S.session.players[h.lastActor]?.offline && E.canChange(h, h.lastActor));
    if (actor) {
      const o = E.options(h, actor);
      const key = h.no + ':' + h.v;
      if (S.ui.raiseFor !== key) { S.ui.raise = h.currentBet; S.ui.raiseFor = key; }
      const r = S.ui.raise;
      const raiseOk = o.canRaise && r > h.currentBet && r <= o.maxTotal;
      const isAllIn = r === o.roundBet + o.behind;
      const word = h.currentBet === 0 ? 'Bet' : 'Raise to';
      top += `<div style="margin-left:auto;text-align:right"><div class="small mute">${o.canRaise ? word : 'You have'}</div><div class="dkamt">${o.canRaise ? rs(r) : rs(o.behind)}</div>${inHand(actor)}</div></div>`;
      if (o.canRaise) body += `<div class="dkchips">${E.CHIPS.slice().reverse().map((c) => `<button class="dchip c${c}" data-act="rz" data-v="${c}">+${c}</button>`).join('')}<button class="dchip cmax" data-act="rz" data-v="${r > h.currentBet ? 'clear' : 'max'}">${r > h.currentBet ? 'Reset' : (h.game === 'allin' ? 'All-in' : 'Max')}</button></div>`;
      body += `<div class="dkbtns" style="grid-template-columns:repeat(${o.canRaise ? 3 : 2},minmax(0,1fr))">
        <button class="btn red" data-act="fold">Fold</button>
        ${o.canCheck ? `<button class="btn" data-act="check">Check</button>` : `<button class="btn" data-act="call">Call ${rs(o.callAmt)}${o.callAmt < o.toCall ? ' (all-in)' : ''}</button>`}
        ${o.canRaise ? `<button class="btn gold" data-act="raise" ${raiseOk ? '' : 'disabled'}>${raiseOk ? (isAllIn ? 'ALL-IN ' + rs(r) : (word === 'Bet' ? 'Bet ' : 'Raise ') + rs(r)) : (word === 'Bet' ? 'Bet' : 'Raise') + ' ▸ chips'}</button>` : ''}</div>`;
      if (((S.session.misses || {})[actor] || 0)) body += `<div class="small" style="color:var(--red);text-align:center">Missed last turn — next miss = fold</div>`;
    } else {
      const myBehind = h.behind[S.me.id];
      top += myBehind != null ? `<div style="margin-left:auto;text-align:right"><div class="small mute">You have</div><div class="dkamt">${rs(myBehind)}</div>${inHand(S.me.id)}</div></div>` : '</div>';
      if (h.status === 'betting') {
        body += `<div class="small mute" style="text-align:center">Waiting for <b style="color:var(--ink)">${esc(nm(h.toAct))}</b></div>`;
        if (isAdmin()) body += `<button class="btn sm full" data-forcemove="1" style="${(secsLeft() ?? 1) > 0 ? 'display:none' : ''}" data-act="forceMove">⏱ Time's up — auto-move for ${esc(shortName(h.toAct))}</button>`;
      }
    }
    if (change) body += `<button class="btn sm full" style="min-height:32px;padding:4px" data-act="change">↩︎ Change ${h.lastActor === S.me.id ? 'my' : esc(shortName(h.lastActor)) + "'s"} last move</button>`;
    return `<div class="dock">${top}${body}</div>`;
  }

  function seatRow(h, p) {
    const pl = S.session.players[p] || {};
    const turn = h.status === 'betting' && h.toAct === p;
    let badges = '';
    if (p === h.dealer) badges += '<span class="badge b-d">D</span>';
    if (p === S.session.bankId) badges += '<span class="badge b-b">BANK</span>';
    if (p === S.me.id) badges += '<span class="badge b-me">YOU</span>';
    if (pl.offline) badges += '<span class="badge b-off">OFFLINE</span>';
    if (h.allin[p] && !h.folded[p]) badges += '<span class="badge b-ai">ALL-IN</span>';
    let meta = `Behind ${rs(h.behind[p])} · in pot ${rs(h.contrib[p])}`;
    if (h.game === 'allin' && h.start[p] < (S.session.stacks[p] || 0)) meta += ` · limit ${rs(h.start[p])}`;
    const last = [...h.log].reverse().find((e) => e.p === p && e.t !== 'dabba' && e.s === h.street);
    let status = '';
    if (h.folded[p]) status = 'Folded';
    else if (turn) status = `<span class="tmrbox">⏱ <span data-tmr>${secsLeft() ?? TURN_SECS}</span>s</span>`;
    else if (last) status = (last.auto ? '⏱ ' : '') + ({ check: 'Check', call: 'Call', bet: 'Bet', raise: 'Raise', fold: 'Fold' }[last.t] || '');
    if (h.folded[p] && last && last.t === 'fold' && last.auto) status = '⏱ Timed out';
    let cards = '';
    if (h.mode === 'online') {
      if (h.shown && h.shown[p]) cards = `<div class="row" style="gap:3px">${h.shown[p].cards.map((c) => cardHTML(c, 'sm')).join('')}</div>`;
      else if (!h.folded[p] && p !== S.me.id) cards = `<div class="row" style="gap:3px">${Array(E.GAMES[h.game].hole).fill(cardHTML('??', 'sm')).join('')}</div>`;
    }
    return `<div class="seat ${turn ? 'turn' : ''} ${h.folded[p] ? 'fold' : ''}">
      <div class="grow"><div class="nm">${esc(pl.name)}${badges}</div><div class="meta">${meta}</div></div>
      ${cards}
      <div><div class="bet">${h.roundBet[p] ? rs(h.roundBet[p]) : ''}</div><div class="small mute" style="text-align:right">${status}</div></div>
    </div>`;
  }

  function actionPanel(h) {
    const actor = actorPid();
    if (!actor) {
      return `<div class="card small mute" style="text-align:center">Waiting for <b style="color:var(--ink)">${esc(nm(h.toAct))}</b>…
        ${isAdmin() ? `<button class="btn sm full" style="margin-top:8px" data-act="forceMove">⏱ Time's up — auto-move for ${esc(nm(h.toAct))}</button>` : ''}</div>`;
    }
    const o = E.options(h, actor);
    const key = h.no + ':' + h.v;
    if (S.ui.raiseFor !== key) { S.ui.raise = h.currentBet; S.ui.raiseFor = key; }
    const forWho = actor === S.me.id ? 'Your turn' : 'Acting for ' + esc(nm(actor));
    const theirs = actor !== S.me.id && h.mode === 'online' ? cardsOf(actor) : null;
    const r = S.ui.raise;
    const raiseOk = o.canRaise && r > h.currentBet && r <= o.maxTotal;
    const isAllIn = r === o.roundBet + o.behind;
    const word = h.currentBet === 0 ? 'Bet' : 'Raise to';
    return `<div class="act"><div class="card">
      ${theirs ? `<div class="mine" style="margin-bottom:6px">${theirs.map((c) => cardHTML(c, 'sm')).join('')}</div>` : ''}
      <div class="row" style="margin-bottom:6px"><span class="tmrbig">⏱ <span data-tmr>${secsLeft() ?? TURN_SECS}</span>s</span>
        <span class="small mute grow" style="margin-left:8px">${((S.session.misses || {})[actor] || 0) ? '<span style="color:var(--red)">Missed last turn — next miss = fold</span>' : 'Out of time: 1st = auto-check, 2nd = fold'}</span></div>
      <div class="row" style="margin-bottom:8px"><b class="grow" style="color:var(--gold)">${forWho}</b>
        <span class="small mute">You have ${rs(o.behind)}${o.roundBet ? ' · in ' + rs(o.roundBet) : ''}${isFinite(o.cap) ? ' · round max ' + rs(o.cap) : ''}</span></div>
      ${o.canRaise ? `
      <div class="raiseto"><div><div class="small mute">${word}${r <= h.currentBet ? ' · tap chips' : ''}</div><div class="v">${rs(r)}</div></div>
        <div class="row"><button class="btn sm" data-act="rz" data-v="clear">Reset</button><button class="btn sm" data-act="rz" data-v="max">${h.game === 'allin' ? 'All-in' : 'Max'}</button></div></div>
      <div class="chips">${E.CHIPS.slice().reverse().map((c) => `<button class="chip c${c}" data-act="rz" data-v="${c}"><span>+${c}</span></button>`).join('')}</div>` : ''}
      <div class="btns">
        <button class="btn red" data-act="fold">Fold</button>
        ${o.canCheck ? `<button class="btn" data-act="check">Check</button>` : `<button class="btn" data-act="call">Call ${rs(o.callAmt)}${o.callAmt < o.toCall ? ' (all-in)' : ''}</button>`}
        ${o.canRaise ? `<button class="btn gold" style="grid-column:1/3" data-act="raise" ${raiseOk ? '' : 'disabled'}>${isAllIn ? 'ALL-IN ' + rs(r) : word + ' ' + rs(r)}</button>` : ''}
      </div></div></div>`;
  }

  function showdownPicker(h) {
    if (!isAdmin()) return `<div class="card small mute" style="text-align:center">Show your cards — the host picks the winner.</div>`;
    const contested = h.pots.map((p, i) => ({ ...p, i })).filter((p) => p.eligible.length > 1);
    return `<div class="act"><div class="card"><h3>Who won?</h3>
      ${contested.map((p) => `<div style="margin-bottom:10px"><div class="small mute">${h.pots.length > 1 ? (p.i === 0 ? 'Main pot' : 'Side pot ' + p.i) + ' · ' : ''}${rs(p.amt)} — tap winner (tap 2+ to split)</div>
        <div class="row wrapr" style="margin-top:6px">${p.eligible.map((pid) => {
          const on = (S.ui.potPick[p.i] || []).includes(pid);
          return `<button class="btn sm ${on ? 'gold' : ''}" data-act="pick" data-pot="${p.i}" data-v="${esc(pid)}">${esc(nm(pid))}</button>`;
        }).join('')}</div></div>`).join('')}
      <button class="btn gold full" data-act="resolve">Confirm winner</button></div></div>`;
  }

  function resultCard(h) {
    const res = h.result;
    const winners = Object.entries(res.delta).filter(([, d]) => d > 0).sort((a, b) => b[1] - a[1]);
    let shown = '';
    if (h.shown) {
      shown = `<div class="seats" style="margin-top:10px">` + Object.entries(h.shown).map(([p, v]) => `<div class="seat"><div class="grow"><div class="nm">${esc(nm(p))}</div><div class="meta">${esc(v.name)}</div></div><div class="row" style="gap:3px">${v.cards.map((c) => cardHTML(c, 'sm' + (v.best.includes(c) ? ' hl' : ''))).join('')}</div></div>`).join('') + `</div>`;
    }
    return `<div class="felt result"><div class="hinfo"><span>Hand #${h.no} result</span><span>${res.how === 'fold' ? 'Others folded' : 'Showdown'}</span></div>
      ${h.board && h.board.length ? `<div class="board">${boardHTML(h.board, h.game, '')}</div>` : '<div style="height:8px"></div>'}
      ${(winners.length ? winners : Object.entries(res.payout).filter(([, x]) => x > 0)).map(([p, d]) => `<div class="w">🏆 ${esc(nm(p))} wins ${rs(res.payout[p])} <span class="small mute">(${sgn(res.delta[p])})</span></div>`).join('')}
      ${shown}
      ${isAdmin() && h.game === 'limit' && h.mode === 'online' && res.how === 'showdown' && !h.rejudged && h.no === S.session.handNo
        ? `<button class="btn gold full" style="margin-top:10px" data-act="rejudge">Re-check this hand (new rules)</button>` : ''}
      ${h.rejudged ? '<div class="small mute" style="margin-top:6px">✔ Re-checked with current rules</div>' : ''}</div>`;
  }
  async function rejudgeLast() {
    const cur = await S.store.get(handPath());
    const r = E.rejudge(cur);
    if (!r) throw new Error('Nothing to re-check');
    if (cur.rejudged) throw new Error('Already re-checked');
    const changed = Object.values(r.diff).some((d) => d);
    // fix balances first (only if the old result was already added)
    await mutateSession((s) => {
      if ((s.appliedHand || 0) < cur.no) return false;
      for (const p in r.diff) s.stacks[p] = (s.stacks[p] || 0) + r.diff[p];
      logEntry(s, { t: 'rejudge', no: cur.no, diff: r.diff });
    });
    await mutate(handPath(), (h) => (h && h.no === cur.no && !h.rejudged ? strip(r.hand) : false));
    const names = {}; r.hand.seats.forEach((p) => (names[p] = nm(p)));
    await S.store.set(sessPath() + '/hands/h' + String(cur.no).padStart(5, '0'), {
      no: cur.no, ts: Date.now(), game: cur.game, mode: cur.mode, dealer: cur.dealer, board: cur.board || [],
      pots: r.hand.result.pots.map((p) => ({ amt: p.amt, winners: p.winners })), delta: r.hand.result.delta, how: 'showdown', names, rejudged: true,
      shown: Object.fromEntries(Object.entries(r.hand.shown).map(([p, v]) => [p, { cards: v.cards, name: v.name }])),
    });
    toast(changed ? 'Result corrected — chips updated' : 'Checked — the winner stays the same');
  }

  function setupCard() {
    const s = S.session, st = s.settings;
    let h = '';
    const dealerNext = nextDealer(s);
    const dName = dealerNext ? esc(nm(dealerNext)) : 'the dealer';
    const gameNow = st.game === 'allin' ? 'holdem' : st.game;
    const structNow = E.STRUCTURES[st.limitStructure] ? st.limitStructure : (st.lastLimit === 400 ? 'f400' : 'f300');
    const handMaxNow = gameNow === 'limit' ? (st.maxVariation || 700) : (st.maxHoldem || 1000);
    if (canChooseGame()) {
      h += `<div class="card"><h3>Next hand${dealerNext ? ' · dealer ' + dName : ''}</h3>
        ${dealerNext === S.me.id ? '<div class="small" style="color:var(--gold);margin-bottom:6px">You\'re the dealer — choose the game.</div>' : ''}
        <label class="lb">Game</label>
        <div class="seg">${segBtn('game', 'holdem', "Hold'em · 5 cards", gameNow)}${segBtn('game', 'limit', 'Variation · extra card', gameNow)}</div>
        ${gameNow === 'limit' ? `<label class="lb">Round limits (pre-flop / flop / turn / river)</label>
          <div class="seg" style="flex-wrap:wrap">${['f300', 'f400', 'r2', 'r3'].map((k) => segBtn('limitStructure', k, E.STRUCTURES[k].join('·'), structNow)).join('')}</div>` : ''}
        <div class="small" style="margin-top:8px">Max per player this hand: <b style="color:var(--gold)">${rs(handMaxNow)}</b> <span class="mute">(set by admin · dabba not included)</span></div>
        <div class="small mute" style="margin:10px 0">Tonight: <b style="color:var(--ink)">${st.mode === 'online' ? 'online cards' : 'real cards'}</b>. Dealer puts ${rs(E.DABBA)} dabba. Dealer moves one seat each hand.</div>
        ${st.game === 'allin' && capsPending(s).length ? `<button class="btn full" disabled>Waiting for limits: ${esc(capsPending(s).map((p) => nm(p)).join(', '))}</button>` : `<button class="btn gold full" data-act="deal">Deal hand #${(s.handNo || 0) + 1}</button>`}</div>`;
    } else {
      h += `<div class="card empty">Waiting for <b style="color:var(--ink)">${dName}</b> (dealer) to choose and deal<br><span class="small">${esc(E.GAMES[gameNow].label)} · max ${rs(handMaxNow)} per player · ${st.mode === 'online' ? 'online cards' : 'real cards'}</span></div>`;
    }
    if (st.game === 'allin') {
      const N = (s.handNo || 0) + 1;
      const got = s.capRound && s.capRound.no === N ? s.capRound.caps : {};
      if (isPlayer() && seatsFor(s).includes(S.me.id)) {
        const mine = got[S.me.id];
        const last = (s.caps || {})[S.me.id] || 0;
        h += `<div class="card" style="${mine === undefined ? 'border-color:var(--gold)' : ''}"><h3>My all-in limit · hand #${N}</h3>
          ${mine === undefined ? `<div class="small" style="color:var(--gold)">Set your limit — the hand can't start until everyone has.</div>` : `<div class="small">Set: <b>${mine ? rs(mine) : 'No limit'}</b> — you can still change it.</div>`}
          <div class="small mute" style="margin-top:4px">You have ${rs(s.stacks[S.me.id] || 0)}. This is the most you'll risk this hand.</div>
          ${mine === undefined ? `<button class="btn gold full" style="margin-top:10px;font-size:16px" data-act="capSame" data-v="${last}">✔ Confirm ${last ? rs(last) : 'No limit'}${last || (s.caps && S.me.id in s.caps) ? ' (same as last)' : ''}</button>` : ''}
          <label class="lb">Or set a different amount</label>
          <div class="row"><input class="in grow" type="number" inputmode="numeric" step="10" min="0" placeholder="e.g. 2000" data-bind="cap" value="${esc(S.ui.cap != null ? S.ui.cap : (mine !== undefined ? (mine || '') : (last || '')))}">
          <button class="btn" data-act="setCap">Set</button></div>
          <div class="row" style="margin-top:6px"><button class="btn sm grow" data-act="capNone">No limit</button></div></div>`;
      }
      const list = seatsFor(s);
      const waitingN = capsPending(s).length;
      if (list.length) h += `<div class="card"><div class="row"><h3 class="grow" style="margin:0">Limits for hand #${N}</h3>${waitingN ? `<button class="btn sm gold" data-act="nudge">🔔 Remind ${waitingN}</button>` : '<span class="pill" style="background:#1f6b45">All set ✓</span>'}</div><div class="list" style="margin-top:8px">${list.map((p) => {
        const v = got[p]; const off = s.players[p].offline;
        return `<div class="li small"><div class="grow">${esc(nm(p))}</div><div>${v === undefined ? (off ? '<span class="mute">No limit (offline)</span>' : '<span style="color:var(--gold)">⏳ waiting</span>') : (v ? '<b>' + rs(v) + '</b>' : 'No limit')}</div></div>`;
      }).join('')}</div></div>`;
    }
    return h;
  }
  const segBtn = (k, v, l, cur) => `<button class="${String(cur) === String(v) ? 'on' : ''}" data-act="setting" data-k="${k}" data-v="${v}">${esc(l)}</button>`;

  function seatsPreview() {
    const s = S.session;
    const list = pids();
    if (!list.length) return '';
    return `<div class="card"><h3>At the table</h3><div class="list">${list.map((p) => {
      const pl = s.players[p];
      return `<div class="li"><div class="grow">${esc(pl.name)}${p === s.bankId ? '<span class="badge b-b">BANK</span>' : ''}${p === S.me.id ? '<span class="badge b-me">YOU</span>' : ''}${pl.out ? ' <span class="small mute">(sitting out)</span>' : ''}</div><div class="num">${rs(s.stacks[p] || 0)}</div></div>`;
    }).join('')}</div></div>`;
  }

  function playersView() {
    const s = S.session;
    let h = '';
    // Bank
    h += `<div class="card small mute" style="padding:10px 14px">🎲 ${esc(s.name)} · ${hostLine(s)}</div>`;
    if (isAdmin()) {
      const st = s.settings || {};
      h += `<div class="card"><h3>Night settings · admin</h3>
        <div class="small mute" style="margin-bottom:6px">Most one player can put into a single hand (dabba not included). Changes apply from the next hand.</div>
        <label class="lb">Variation · extra card</label>
        <div class="row"><input class="in grow" type="number" inputmode="numeric" step="10" min="100" data-bind="maxVariation" value="${esc(S.ui.maxVariation != null ? S.ui.maxVariation : (st.maxVariation || 700))}"></div>
        <label class="lb">Hold'em · 5 cards</label>
        <div class="row"><input class="in grow" type="number" inputmode="numeric" step="10" min="100" data-bind="maxHoldem" value="${esc(S.ui.maxHoldem != null ? S.ui.maxHoldem : (st.maxHoldem || 1000))}"></div>
        <button class="btn gold full" style="margin-top:10px" data-act="saveMax">Save max per hand</button></div>`;
    }
    h += `<div class="card small mute" style="padding:10px 14px">🏦 Bank is automatic: everyone gets ${rs(TOPUP_AMT)} on joining, and another ${rs(TOPUP_AMT)} whenever they drop below ${rs(TOPUP_BELOW)}.</div>`;
    // Requests
    const reqs = Object.entries(s.requests || {});
    if (isAdmin() && reqs.length) {
      const seated = pids().filter((p) => !s.players[p].left);
      h += `<div class="card"><h3>Want to join</h3><div class="list">${reqs.map(([uid, r]) => `<div class="li" style="flex-wrap:wrap"><div class="grow"><b>${esc(r.name)}</b></div><button class="btn sm" data-act="approve" data-v="${esc(uid)}" data-yes="0">Ignore</button><button class="btn sm gold" data-act="approve" data-v="${esc(uid)}" data-yes="1">Add as new</button>
        <div style="width:100%;margin-top:6px" class="small mute">Same person on a new phone? Link to their seat:</div>
        <div class="row wrapr" style="width:100%">${seated.map((p) => `<button class="btn sm ${s.players[p].name.toLowerCase() === r.name.toLowerCase() ? 'gold' : ''}" data-act="relink" data-v="${esc(uid)}" data-old="${esc(p)}">${esc(s.players[p].name)}</button>`).join('')}</div></div>`).join('')}</div></div>`;
    }
    // Players
    const canBank = isAdmin() || isBank();
    h += `<div class="card"><h3>Players</h3><div class="list">${pids().map((p) => {
      const pl = s.players[p];
      const btns = [];
      if (canBank) btns.push(`<button class="btn sm" data-act="modal" data-m="give" data-v="${esc(p)}">+ Chips</button>`);
      if (p !== S.me.id && isPlayer()) btns.push(`<button class="btn sm" data-act="modal" data-m="lend" data-v="${esc(p)}">Lend</button>`);
      if (!pl.left && (p === S.me.id || isAdmin())) btns.push(`<button class="btn sm ghost" data-act="out" data-v="${esc(p)}">${pl.out ? 'Sit in' : 'Sit out'}</button>`);
      if (!pl.left && isAdmin() && p !== S.me.id) btns.push(`<button class="btn sm red" data-act="modal" data-m="remove" data-v="${esc(p)}">Remove</button>`);
      if (!pl.left && p === S.me.id && leaveCheck(p).ok) btns.push(`<button class="btn sm red" data-act="modal" data-m="leave" data-v="${esc(p)}">Leave</button>`);
      if (pl.left) { btns.length = 0; btns.push('<span class="badge b-off">LEFT</span>'); }
      return `<div class="li" style="flex-wrap:wrap"><div class="grow"><div><b>${esc(pl.name)}</b>${p === s.bankId ? '<span class="badge b-b">BANK</span>' : ''}${p === S.me.id ? '<span class="badge b-me">YOU</span>' : ''}${pl.offline ? '<span class="badge b-off">OFFLINE</span>' : ''}</div>
        <div class="small mute">Chips ${rs(s.stacks[p] || 0)} · from bank ${rs((s.issued || {})[p] || 0)}${pl.out ? ' · sitting out' : ''}</div></div>
        <div class="row" style="gap:4px">${btns.join('')}</div></div>`;
    }).join('')}</div>
    ${isAdmin() ? `<label class="lb">Add a player without a phone (you'll play their moves)</label><div class="row"><input class="in grow" data-bind="offName" placeholder="Name" value="${esc(S.ui.offName)}"><button class="btn" data-act="addOffline">Add</button></div>` : ''}
    </div>`;
    // Loans
    const open = E.openLoans(s.loans);
    h += `<div class="card"><h3>Loans between players</h3>${open.length ? `<div class="list">${open.map((l) => `<div class="li"><div class="grow">${esc(nm(l.borrower))} owes ${esc(nm(l.lender))}</div><div class="num">${rs(l.amt)}</div>${l.borrower === S.me.id || isAdmin() ? `<button class="btn sm" data-act="repay" data-from="${esc(l.borrower)}" data-to="${esc(l.lender)}" data-v="${l.amt}">Repay</button>` : ''}</div>`).join('')}</div>` : '<div class="small mute">No loans</div>'}</div>`;
    // Money log
    const log = (s.moneyLog || []).slice(-12).reverse();
    if (log.length) {
      h += `<div class="card"><h3>Recent money moves</h3><div class="list">${log.map((e) => {
        let t = '';
        if (e.t === 'issue') t = `🏦 Bank → ${esc(nm(e.p))} <b>${rs(e.a)}</b>${e.auto ? ' <span class="mute">(auto top-up)</span>' : ''}`;
        else if (e.t === 'loan') t = `${esc(nm(e.from))} lent ${esc(nm(e.to))} <b>${rs(e.a)}</b>`;
        else if (e.t === 'repay') t = `${esc(nm(e.from))} repaid ${esc(nm(e.to))} <b>${rs(e.a)}</b>`;
        else if (e.t === 'removed') t = `🚫 ${esc(nm(e.p))} removed by admin (${sgn(e.net)})`;
        else if (e.t === 'left') t = `🚪 ${esc(nm(e.p))} left the table (${sgn(e.net)})`;
        else if (e.t === 'void') t = `↩️ Hand #${e.no} cancelled — everyone got their chips back`;
        else if (e.t === 'bank') t = `🎲 ${esc(nm(e.p))} picked as bank`;
        else if (e.t === 'rejudge') t = `🔁 Hand #${e.no} re-checked: ` + Object.entries(e.diff).filter(([, d]) => d).map(([p, d]) => `${esc(nm(p))} ${sgn(d)}`).join(', ');
        return `<div class="li small"><div class="grow">${t}</div><div class="mute">${new Date(e.ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div></div>`;
      }).join('')}</div></div>`;
    }
    return h;
  }

  // Re-check an earlier hand of tonight with the current rules and fix chips by the difference.
  async function rejudgeHistory(no) {
    const r = S.history.find((x) => x.no === no);
    if (!r) throw new Error('Hand not found');
    if (r.rejudged) throw new Error('Already re-checked');
    if (!r.shown || r.how !== 'showdown') throw new Error('Nothing to re-check (no showdown)');
    if ((r.pots || []).length !== 1) throw new Error('This hand had side pots — tell Claude the hand number to fix it');
    const players = Object.keys(r.shown);
    const val = {};
    for (const p of players) { const b = E.bestFor(r.game, r.shown[p].cards, r.board || []); val[p] = b; }
    let best = null, winners = [];
    for (const p of players) { const c = best ? E.cmp(val[p].value, best) : 1; if (c > 0) { best = val[p].value; winners = [p]; } else if (c === 0) winners.push(p); }
    const seats = Object.keys(r.delta);
    const pot = r.pots[0];
    const oldPay = E.splitPot(pot.amt, pot.winners, seats);
    const newPay = E.splitPot(pot.amt, winners, seats);
    const diff = {}, newDelta = {};
    for (const p of seats) {
      const contrib = (oldPay[p] || 0) - (r.delta[p] || 0);
      newDelta[p] = (newPay[p] || 0) - contrib;
      diff[p] = newDelta[p] - (r.delta[p] || 0);
    }
    const changed = Object.values(diff).some((d) => d);
    if (changed) {
      await mutateSession((s) => {
        for (const p in diff) s.stacks[p] = (s.stacks[p] || 0) + diff[p];
        logEntry(s, { t: 'rejudge', no, diff });
      });
    }
    await S.store.set(sessPath() + '/hands/h' + String(no).padStart(5, '0'), {
      ...r, id: undefined, delta: newDelta, pots: [{ amt: pot.amt, winners }], rejudged: true,
      shown: Object.fromEntries(players.map((p) => [p, { cards: r.shown[p].cards, name: val[p].name }])),
    });
    if (S.hand && S.hand.no === no && S.hand.status === 'done') {
      await mutate(handPath(), (h) => (h && h.no === no ? { ...h, rejudged: true } : false));
    }
    toast(changed ? 'Hand #' + no + ' corrected — chips updated' : 'Hand #' + no + ' checked — winner stays the same');
  }

  function handRows(rows, nameFn, canFix) {
    return rows.map((r) => {
      const ws = Object.entries(r.delta || {}).filter(([, d]) => d > 0);
      const name = (p) => (r.names && r.names[p]) || nameFn(p);
      const shown = r.shown ? `<div class="small mute" style="margin-top:2px">${Object.entries(r.shown).map(([p, v]) => `${esc(name(p))}: ${(v.cards || []).map((c) => c[0].replace('T', '10') + { s: '♠', h: '♥', d: '♦', c: '♣' }[c[1]]).join(' ')} (${esc(v.name)})`).join(' · ')}</div>` : '';
      return `<div class="li" style="flex-wrap:wrap"><div class="grow"><div><b>#${r.no}</b> <span class="small mute">${esc((E.GAMES[r.game] || {}).short || '')} · ${r.how === 'fold' ? 'won uncontested' : 'showdown'}${r.rejudged ? ' · re-checked' : ''}</span></div>
        <div class="small">${ws.length ? ws.map(([p, d]) => `🏆 ${esc(name(p))} <span class="pos">${sgn(d)}</span>`).join(' · ')
          : [...new Set((r.pots || []).flatMap((x) => x.winners || []))].map((p) => `🏆 ${esc(name(p))} <span class="mute">won the pot back (₹0)</span>`).join(' · ')}</div>
        <div class="small mute">${Object.entries(r.delta || {}).filter(([, d]) => d < 0).map(([p, d]) => `${esc(name(p))} <span class="neg">${sgn(d)}</span>`).join(' · ')}</div>${shown}</div>
        ${r.board && r.board.length ? `<div class="row" style="gap:2px">${boardHTML(r.board, r.game, 'sm')}</div>` : ''}
        ${canFix && r.how === 'showdown' && r.shown && r.game === 'limit' && !r.rejudged ? `<button class="btn sm" style="width:100%;margin-top:6px" data-act="rejudgeNo" data-v="${r.no}">Re-check hand #${r.no} (new rules)</button>` : ''}</div>`;
    }).join('');
  }

  // Past nights: last 10 finished nights, with results and every hand.
  function openNight(id) {
    S.ui.viewNight = id;
    if (S.pastUnsub) { try { S.pastUnsub(); } catch (e) {} S.pastUnsub = null; }
    S.pastHands = null;
    if (id) {
      S.pastUnsub = S.store.onQuery('sessions/' + id + '/hands', { orderBy: 'no', dir: 'desc', limit: 300 }, (rows) => { S.pastHands = rows; render(); }, onErr);
    }
    render(); window.scrollTo(0, 0);
  }
  const payKey = (p) => p.from + '>' + p.to + ':' + p.amt;
  function swBadge(x) {
    const pays = (x.final && x.final.pays) || [];
    if (!pays.length) return '';
    const sw = x.final.splitwise || {};
    const left = pays.filter((p) => !sw[payKey(p)]).length;
    return left ? ` · <span style="color:var(--gold)">${left} not in Splitwise</span>` : ' · <span class="pos">✓ Splitwise</span>';
  }
  async function toggleSplitwise(nightId, key) {
    await mutate('sessions/' + nightId, (n) => {
      if (!n || !n.final) return false;
      n.final.splitwise = n.final.splitwise || {};
      if (n.final.splitwise[key]) delete n.final.splitwise[key];
      else n.final.splitwise[key] = { by: S.me.id, at: Date.now() };
    });
  }
  function pastNightsView() {
    const cutoff = Date.now() - 92 * 24 * 3600 * 1000; // about 3 months
    const all = S.nights.filter((n) => n.status === 'closed' && (n.createdAt || 0) >= cutoff);
    const showN = S.ui.pastShow || 10;
    const past = all.slice(0, showN);
    const oldest = S.nights.length ? S.nights[S.nights.length - 1].createdAt || 0 : 0;
    const maybeMore = all.length > showN || (S.nights.length >= S.nightsLimit && oldest >= cutoff);
    const n = S.ui.viewNight && all.find((x) => x.id === S.ui.viewNight);
    if (n) {
      const pname = (p) => (n.players && n.players[p] && n.players[p].name) || 'Player';
      let h = `<div class="card"><div class="row"><button class="btn sm" data-act="viewNight" data-v="">← All nights</button><div class="grow"></div></div>
        <h3 style="margin-top:10px">${esc(n.name)}</h3>
        <div class="small mute">${new Date(n.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · ${n.handNo || 0} hands${n.adminId ? ' · started by ' + esc(pname(n.adminId)) : ''}${n.endedBy ? ' · ended by ' + esc(pname(n.endedBy)) : ''}</div></div>`;
      if (n.final) {
        const sw = n.final.splitwise || {};
        const done = n.final.pays.filter((p) => sw[payKey(p)]).length;
        h += `<div class="card"><h3>Final result</h3>${finalTable(n.final.rows, n.players)}</div>`;
        h += `<div class="card"><div class="row"><h3 class="grow" style="margin:0">Payments · Splitwise</h3>${n.final.pays.length ? `<span class="pill" style="${done === n.final.pays.length ? 'background:#1f6b45' : ''}">${done}/${n.final.pays.length} added</span>` : ''}</div>
          <div class="small mute" style="margin:4px 0 8px">Tap the box once a payment has been entered in Splitwise.</div>
          ${n.final.pays.length ? n.final.pays.map((p) => {
            const k = payKey(p), t = sw[k];
            return `<div class="li" data-act="swToggle" data-night="${esc(n.id)}" data-v="${esc(k)}" style="cursor:pointer">
              <div class="swbox ${t ? 'on' : ''}">${t ? '✓' : ''}</div>
              <div class="grow"><div>${esc(pname(p.from))} pays <b>${esc(pname(p.to))}</b></div>
              ${t ? `<div class="small pos">Added to Splitwise by ${esc(pname(t.by))} · ${new Date(t.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</div>` : '<div class="small" style="color:var(--gold)">Not yet in Splitwise</div>'}</div>
              <div class="num">${rs(p.amt)}</div></div>`;
          }).join('') : '<div class="small mute">Everyone was square</div>'}</div>`;
      }
      if (n.final && (n.adminId === S.me.id || S.store.isOwner)) {
        h += `<button class="btn gold full" style="margin:6px 0" data-act="recheckNight" data-v="${esc(n.id)}" ${S.pastHands == null ? 'disabled' : ''}>↻ Recalculate final result</button>`;
      }
      if (n.final && n.final.forfeits && n.final.forfeits.length) {
        h += `<div class="card small">${n.final.forfeits.map((f) => `↪️ ${esc(pname(f.from))} played ${f.hands != null ? f.hands + ' of ' + f.need + ' minimum hands' : 'under the minimum hands'} — profit ${rs(f.amt)} moved to ${esc(pname(f.to))}`).join('<br>')}</div>`;
      }
      h += `<div class="card"><h3>Hand by hand</h3>${S.pastHands == null ? '<div class="empty">Loading…</div>' : S.pastHands.length ? `<div class="list">${handRows(S.pastHands, pname)}</div>` : '<div class="small mute">No hands were played</div>'}</div>`;
      return h;
    }
    if (!past.length) return `<div class="card empty">No finished nights in the last 3 months</div>`;
    return `<div class="card"><h3>Past nights · last 3 months</h3><div class="list">` + past.map((x) => {
      const me = x.final && x.final.rows && x.final.rows[S.me.id];
      return `<div class="li"><div class="grow"><div><b>${esc(x.name)}</b></div><div class="small mute">${new Date(x.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · ${x.handNo || 0} hands${me ? ` · you <span class="${me.net > 0 ? 'pos' : me.net < 0 ? 'neg' : ''}">${sgn(me.net)}</span>` : ''}${swBadge(x)}</div></div>
        <button class="btn sm" data-act="viewNight" data-v="${esc(x.id)}">Open</button></div>`;
    }).join('') + `</div>${maybeMore ? `<button class="btn full" style="margin-top:10px" data-act="moreNights">Load more</button>` : `<div class="small mute" style="margin-top:8px;text-align:center">Showing all nights from the last 3 months</div>`}</div>`;
  }

  function handsView() {
    const tab = S.ui.handsTab || 'tonight';
    let h = `<div class="seg" style="margin-top:10px"><button class="${tab === 'tonight' ? 'on' : ''}" data-act="handsTab" data-v="tonight">Tonight</button><button class="${tab === 'past' ? 'on' : ''}" data-act="handsTab" data-v="past">Past nights</button></div>`;
    if (tab === 'past') return h + pastNightsView();
    if (!S.history.length) return h + `<div class="card empty">No hands played yet</div>`;
    return h + `<div class="card"><h3>Hand history</h3><div class="list">${handRows(S.history, nm, isAdmin())}</div></div>`;
  }

  function chatView() {
    const msgs = S.chat.map((m) => `<div class="msg ${m.by === S.me.id ? 'me' : ''}">${m.by !== S.me.id ? `<div class="w">${esc(m.name)}</div>` : ''}${m.audio
      ? `<audio controls preload="none" src="${esc(m.audio)}" style="max-width:220px;height:36px"></audio><div class="small mute">🎙 ${m.dur || ''}s</div>`
      : esc(m.text)}</div>`).join('');
    const canVoice = S.store.voiceNotes && navigator.mediaDevices && window.MediaRecorder;
    const recBtn = canVoice ? `<button class="btn mic ${rec ? 'on' : ''}" data-act="rec" title="Voice note">${rec ? '■ ' + Math.round((Date.now() - recStart) / 1000) + 's' : '🎙'}</button>` : '';
    const d = S.store.dictation;
    const mic = d ? `<button class="btn mic ${dictState !== 'idle' ? 'on' : ''}" data-act="mic" title="Voice">${dictState !== 'idle' ? '■' : '🎤'}</button>` : '';
    return `<div class="card" style="padding:10px"><div class="msgs">${msgs || '<div class="msg sys">Say hi 👋</div>'}</div>
      ${S.ui.partial ? `<div class="small mute">🎤 ${esc(S.ui.partial)}</div>` : ''}
      ${rec ? '<div class="small" style="color:var(--red)">● Recording… tap ■ to send (max 30s)</div>' : ''}
      <div class="composer">${recBtn}${mic}<input class="in grow" data-bind="chat" placeholder="Message…" value="${esc(S.ui.chat)}" enterkeyhint="send"><button class="btn gold" data-act="send">Send</button></div>
      <div class="small mute">${canVoice ? 'Tap 🎙 to record a voice note, tap again to send.' : 'Tip: tap the 🎤 on your phone keyboard to speak your message.'}</div></div>`;
  }

  function finalTable(rows, players) {
    const name = (p) => (players && players[p] && players[p].name) || nm(p);
    return `<table class="t"><tr><th>Player</th><th>Chips</th><th>Bank</th><th>Loans</th><th>Net</th></tr>${Object.entries(rows).map(([p, r]) =>
      `<tr><td>${esc(name(p))}</td><td>${rs(r.stack)}</td><td>−${rs(r.issued)}</td><td>${sgn(r.lent - r.borrowed)}</td><td class="${r.net > 0 ? 'pos' : r.net < 0 ? 'neg' : ''}"><b>${sgn(r.net)}</b>${r.forfeit ? `<div class="small mute">gave up ${rs(r.forfeit)}</div>` : ''}${r.bonus ? `<div class="small pos">+${rs(r.bonus)} from early leaver</div>` : ''}</td></tr>`).join('')}</table>`;
  }

  function settleView() {
    const s = S.session;
    const rows = E.ledger(s, pids()); // plain running totals; the minimum-hands adjustment happens only when the night ends
    const pays = E.settleUp(rows);
    let h = `<div class="card"><h3>Where everyone stands</h3>${finalTable(rows, s.players)}
      <div class="small mute" style="margin-top:8px">Net = chips now − taken from bank − borrowed + lent.</div></div>`;
    h += `<div class="card"><h3>If we stopped now</h3>${pays.length ? `<div class="list">${pays.map((p) => `<div class="li"><div class="grow">${esc(nm(p.from))} pays <b>${esc(nm(p.to))}</b></div><div class="num">${rs(p.amt)}</div></div>`).join('')}</div>` : '<div class="small mute">Everyone is square</div>'}</div>`;
    if (isAdmin() || (isPlayer() && leaveCheck(S.me.id).ok)) h += `<button class="btn red full" data-act="modal" data-m="end">End the night & see final result</button>`;
    return h;
  }

  function modalView() {
    const m = S.ui.modal;
    if (!m) return '';
    let inner = '';
    const amtPicker = () => `<div class="raiseto" style="margin:10px 0"><div class="v">${rs(S.ui.amt)}</div><button class="btn sm" data-act="amt" data-v="clear">Reset</button></div>
      <div class="row wrapr">${[100, 500, 1000, 2000, 5000].map((a) => `<button class="btn sm" data-act="amt" data-v="${a}">+${a}</button>`).join('')}</div>
      <div class="chips">${E.CHIPS.slice().reverse().map((c) => `<button class="chip c${c}" data-act="amt" data-v="${c}"><span>+${c}</span></button>`).join('')}</div>`;
    if (m.type === 'seat') {
      const h = S.hand, sp = m.pid, s2 = S.session;
      const loans = E.openLoans(s2.loans).filter((l) => l.lender === sp || l.borrower === sp);
      const capTxt = h && h.capped && h.capped[sp] ? rs(h.start[sp]) : 'No limit';
      inner = `<h2>${esc(nm(sp))}${sp === S.me.id ? ' (you)' : ''}</h2>
        <table class="t" style="margin:8px 0">
          ${h && h.seats.includes(sp) ? `<tr><td>Behind (can still bet)</td><td><b>${rs(h.behind[sp])}</b></td></tr>
          <tr><td>In the pot this hand</td><td><b>${rs(h.contrib[sp])}</b></td></tr>
          <tr><td>This round</td><td>${rs(h.roundBet[sp])}</td></tr>
          ${h.game === 'allin' ? `<tr><td>All-in limit</td><td>${capTxt}</td></tr>` : ''}` : ''}
          <tr><td>Total chips (before this hand)</td><td>${rs((s2.stacks || {})[sp] || 0)}</td></tr>
          <tr><td>Taken from bank</td><td>${rs((s2.issued || {})[sp] || 0)}</td></tr>
        </table>
        ${loans.length ? `<div class="small">${loans.map((l) => l.borrower === sp ? `Owes ${esc(nm(l.lender))} ${rs(l.amt)}` : `${esc(nm(l.borrower))} owes them ${rs(l.amt)}`).join('<br>')}</div>` : '<div class="small mute">No loans</div>'}`;
    } else if (m.type === 'recheck') {
      const n = S.nights.find((x) => x.id === m.pid);
      const ids = n.order.filter((p) => n.players[p]);
      const { rows, forfeits, need } = finalRows(n, ids, null, countsFromHistory(S.pastHands));
      const pname = (p) => (n.players[p] && n.players[p].name) || 'Player';
      inner = `<h2>Recalculate "${esc(n.name)}"</h2>
        <div class="small mute" style="margin:4px 0 8px">Rule: a player who played fewer than <b>${need}</b> hands can't finish in profit; that profit goes to the biggest loser. Worked out fresh each time.</div>
        <table class="t"><tr><th>Player</th><th>Hands</th><th>Now</th><th>New</th></tr>${ids.map((p) => {
          const before = n.final.rows[p] ? n.final.rows[p].net : 0, after = rows[p].net;
          return `<tr><td>${esc(pname(p))}</td><td style="${rows[p].hands < need ? 'color:var(--gold)' : ''}">${rows[p].hands}</td><td>${sgn(before)}</td><td><b class="${after !== before ? 'pos' : ''}">${sgn(after)}</b></td></tr>`;
        }).join('')}</table>
        ${forfeits.length ? `<div class="small" style="margin:8px 0">${forfeits.map((f) => `${esc(pname(f.from))} (${f.hands} hands) → ${rs(f.amt)} to <b>${esc(pname(f.to))}</b>`).join('<br>')}</div>` : '<div class="small" style="margin:8px 0">Nobody under the minimum finished in profit.</div>'}
        <button class="btn gold full" data-act="doRecheck" data-v="${esc(n.id)}">Save this result</button>`;
    } else if (m.type === 'remove') {
      const inHand = handLive() && S.hand.seats.includes(m.pid) && !S.hand.folded[m.pid];
      inner = `<h2>Remove ${esc(nm(m.pid))} from the night?</h2><div class="small mute" style="margin-bottom:12px">They won't be dealt any more hands. Their chips and loans stay in tonight's settlement.${inHand ? ' <b>They are in the current hand and will fold now</b> — chips already in the pot stay there.' : ''} This can't be undone.</div>
        <button class="btn red full" data-act="doRemove" data-v="${esc(m.pid)}">Yes, remove</button>`;
    } else if (m.type === 'leave') {
      const c = leaveCheck(m.pid);
      inner = c.ok
        ? `<h2>Leave the table?</h2><div class="small mute" style="margin-bottom:12px">${esc(nm(m.pid))} is at ${sgn(c.net)} and won't be dealt any more hands tonight. Their result stays in tonight's settlement. This can't be undone.</div>
           <button class="btn red full" data-act="doLeave" data-v="${esc(m.pid)}">Yes, leave</button>`
        : '';
    } else if (m.type === 'cap') {
      const s = S.session;
      const last = (s.caps || {})[S.me.id] || 0;
      const N = (s.handNo || 0) + 1;
      inner = `<h2>Your all-in limit · hand #${N}</h2><div class="small mute">You have ${rs(s.stacks[S.me.id] || 0)}. This is the most you'll risk this hand.</div>
        <button class="btn gold full" style="margin:14px 0 8px;font-size:17px;min-height:54px" data-act="capSameClose" data-v="${last}">✔ ${last ? rs(last) : 'No limit'}${last ? ' (same as last)' : ''}</button>
        <label class="lb">Or type a different amount</label>
        <div class="row"><input class="in grow" type="number" inputmode="numeric" step="10" min="0" data-bind="cap" value="${esc(S.ui.cap != null ? S.ui.cap : (last || ''))}"><button class="btn" data-act="setCapClose">Set</button></div>
        <button class="btn full" style="margin-top:8px" data-act="capNoneClose">No limit</button>`;
    } else if (m.type === 'give') {
      inner = `<h2>🏦 Bank gives chips to ${esc(nm(m.pid))}</h2><div class="small mute">${esc(nm(m.pid))} will owe the bank this amount.</div>${amtPicker()}
        <button class="btn gold full" data-act="doGive">Give ${rs(S.ui.amt)}</button>`;
    } else if (m.type === 'lend') {
      inner = `<h2>Lend to ${esc(nm(m.pid))}</h2><div class="small mute">From your chips (${rs(S.session.stacks[S.me.id] || 0)}). ${esc(nm(m.pid))} will owe you.</div>${amtPicker()}
        <button class="btn gold full" data-act="doLend">Lend ${rs(S.ui.amt)}</button>`;
    } else if (m.type === 'end') {
      inner = `<h2>End the night for everyone?</h2><div class="small mute" style="margin-bottom:12px">The table closes for all players and the final result is saved. This can't be undone.${handLive() ? ' <b>The hand in progress will be cancelled and everyone gets back what they put in the pot.</b>' : ''} (To just peek at standings, the Settle tab already shows them live.)</div>
        <button class="btn red full" data-act="doEnd">Yes, end and save results</button>`;
    }
    return `<div class="modal" data-act="closeModal"><div class="sheet" data-stop="1">${inner}<div style="height:8px"></div><button class="btn ghost full" data-act="closeModal">Cancel</button></div></div>`;
  }

  /* ---------- events ---------- */
  document.addEventListener('input', (e) => {
    const k = e.target.dataset && e.target.dataset.bind;
    if (k) S.ui[k] = e.target.value;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.bind === 'chat') { e.preventDefault(); run(sendChat); }
  });
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    if (el.dataset.act === 'closeModal' && e.target.closest('[data-stop]') && !e.target.closest('button')) return;
    const a = el.dataset.act, v = el.dataset.v;
    const h = S.hand;
    switch (a) {
      case 'refresh': return run(hardRefresh);
      case 'forceMove': return run(async () => {
        await pollTable();
        const h = S.hand; if (!h || h.status !== 'betting') return;
        if (secsLeft() > 0) throw new Error('Their 30 seconds are not up yet');
        await timeoutTurn(h.no + ':' + h.v + ':' + h.toAct, h.toAct);
      });
      case 'mic': toggleMic(); return; // must run synchronously in the click
      case 'sound': soundOn = !soundOn; try { localStorage.setItem('poker-sound', soundOn ? 'on' : 'off'); } catch (e) {} toast(soundOn ? 'Turn alerts on 🔊' : 'Turn alerts muted (vibration only)'); if (soundOn) { unlockAudio(); beep(); } render(); return;
      case 'rec': return run(toggleRecord);
      case 'tab': S.tab = v; watchHistory(v === 'hands'); watchNights(v === 'hands' && S.ui.handsTab === 'past'); render(); window.scrollTo(0, 0); return;
      case 'startNight': return run(startNight);
      case 'newMode': S.ui.newMode = v; render(); return;
      case 'join': return run(requestJoin);
      case 'relink': return run(() => relink(v, el.dataset.old));
      case 'approve': return run(() => approve(v, el.dataset.yes === '1'));
      case 'addOffline': return run(addOffline);
      case 'out': return run(() => toggleOut(v));
      case 'pickBank': return run(pickBank);
      case 'setCap': return run(async () => { await setCap(S.ui.cap); S.ui.cap = null; });
      case 'capNone': return run(async () => { await setCap(0); S.ui.cap = null; });
      case 'capSameClose': return run(async () => { await setCap(Number(v)); S.ui.cap = null; S.ui.modal = null; render(); });
      case 'setCapClose': return run(async () => { await setCap(S.ui.cap); S.ui.cap = null; S.ui.modal = null; render(); });
      case 'capNoneClose': return run(async () => { await setCap(0); S.ui.cap = null; S.ui.modal = null; render(); });
      case 'capSame': return run(async () => { await setCap(Number(v)); S.ui.cap = null; });
      case 'setting': if (el.dataset.k === 'mode') return; return run(() => saveSettings({ [el.dataset.k]: el.dataset.k === 'lastLimit' ? Number(v) : v }));
      case 'deal': return run(requestDeal);
      case 'rejudge': return run(rejudgeLast);
      case 'rejudgeNo': return run(() => rejudgeHistory(Number(v)));
      case 'rz': {
        const o = E.options(h, actorPid());
        if (!o) return;
        if (v === 'clear') S.ui.raise = h.currentBet;
        else if (v === 'max') S.ui.raise = o.maxTotal;
        else {
          const base = S.ui.raise <= h.currentBet ? h.currentBet : S.ui.raise;
          S.ui.raise = Math.min(o.maxTotal, base + Number(v));
        }
        render(); return;
      }
      case 'fold': case 'check': case 'call': case 'raise': {
        const who = actorPid(); const t = S.ui.raise;
        return run(async () => {
          await handAction((x) => E.act(x, who, a === 'raise' ? { type: 'raise', total: t } : { type: a }));
          await clearMisses(who);
        });
      }
      case 'change': {
        const who = E.canChange(h, S.me.id) ? S.me.id : h.lastActor;
        return run(() => handAction((x) => E.changeBet(x, who)));
      }
      case 'pick': {
        const i = Number(el.dataset.pot);
        const cur = S.ui.potPick[i] || [];
        S.ui.potPick[i] = cur.includes(v) ? cur.filter((x) => x !== v) : cur.concat(v);
        render(); return;
      }
      case 'resolve': {
        const picks = h.pots.map((_, i) => S.ui.potPick[i] || []);
        return run(async () => { await handAction((x) => E.resolveShowdown(x, picks)); S.ui.potPick = {}; });
      }
      case 'repay': return run(() => lend(el.dataset.from, el.dataset.to, Number(v), 'repay'));
      case 'modal': S.ui.modal = { type: el.dataset.m, pid: v }; S.ui.amt = 0; render(); return;
      case 'swToggle': return run(() => toggleSplitwise(el.dataset.night, v));
      case 'saveMax': return run(async () => {
        const mv = Math.round(Number(S.ui.maxVariation ?? S.session.settings.maxVariation ?? 700));
        const mh = Math.round(Number(S.ui.maxHoldem ?? S.session.settings.maxHoldem ?? 1000));
        if (!(mv >= 100) || !(mh >= 100)) throw new Error('Enter at least ₹100');
        await saveSettings({ maxVariation: mv, maxHoldem: mh });
        S.ui.maxVariation = null; S.ui.maxHoldem = null;
        toast('Max per hand saved: Variation ' + rs(mv) + ' · Hold\'em ' + rs(mh));
      });
      case 'nudge': return run(async () => {
        await mutateSession((s) => { s.nudge = { at: Date.now(), by: S.me.id }; });
        toast('Reminder sent to everyone who hasn\'t set a limit');
      });
      case 'recheckNight': S.ui.modal = { type: 'recheck', pid: v }; render(); return;
      case 'doRecheck': return run(async () => {
        await mutate('sessions/' + v, (n) => {
          if (!n || !n.final) return false;
          const ids = n.order.filter((p) => n.players[p]);
          const { rows, forfeits } = finalRows(n, ids, null, countsFromHistory(S.pastHands));
          const keep = n.final.splitwise || {};
          n.final = { ...n.final, rows, forfeits, pays: E.settleUp(rows), forfeitChecked: true, recheckedAt: Date.now(), splitwise: keep };
        });
        S.ui.modal = null; toast('Night result updated'); render();
      });
      case 'doRemove': return run(async () => { await removePlayer(v); S.ui.modal = null; render(); });
      case 'doLeave': return run(async () => { await leaveTable(v); S.ui.modal = null; render(); });
      case 'closeModal': S.ui.modal = null; render(); return;
      case 'amt': S.ui.amt = v === 'clear' ? 0 : S.ui.amt + Number(v); render(); return;
      case 'doGive': return run(async () => { await giveChips(S.ui.modal.pid, S.ui.amt); S.ui.modal = null; render(); });
      case 'doLend': return run(async () => { await lend(S.me.id, S.ui.modal.pid, S.ui.amt); S.ui.modal = null; render(); });
      case 'doEnd': return run(async () => { const id = S.sid; await endNight(); S.ui.modal = null; S.tab = 'table'; S.ui.endedId = id; render(); });
      case 'send': return run(sendChat);
      case 'viewNight': openNight(v || null); return;
      case 'moreNights': {
        S.ui.pastShow = (S.ui.pastShow || 10) + 10;
        if (S.nightsLimit < S.ui.pastShow + 2) { S.nightsLimit = S.ui.pastShow + 11; subscribeNights(); }
        render(); return;
      }
      case 'handsTab': S.ui.handsTab = v; watchNights(v === 'past'); if (v === 'tonight') openNight(null); else render(); return;
    }
  });

  S.nightsLimit = 21;
  function subscribeNights() {
    if (S.nightsUnsub) { try { S.nightsUnsub(); } catch (e) {} }
    S.nightsUnsub = S.store.onQuery('sessions', { orderBy: 'createdAt', dir: 'desc', limit: S.nightsLimit }, (rows) => { S.nights = rows; render(); }, onErr);
  }

  /* ---------- chat with the phone keyboard open ---------- */
  function fitViewport() {
    const vv = window.visualViewport;
    const hgt = vv ? vv.height : window.innerHeight;
    document.documentElement.style.setProperty('--vvh', hgt + 'px');
    if (document.body.classList.contains('kb')) {
      const m = document.querySelector('.msgs'); if (m) m.scrollTop = m.scrollHeight;
      const c = document.querySelector('.composer'); if (c) c.scrollIntoView({ block: 'end' });
    }
  }
  if (window.visualViewport) { visualViewport.addEventListener('resize', fitViewport); visualViewport.addEventListener('scroll', fitViewport); }
  window.addEventListener('resize', fitViewport);
  document.addEventListener('focusin', (e) => { if (e.target.dataset && e.target.dataset.bind === 'chat') { document.body.classList.add('kb'); setTimeout(fitViewport, 300); } });
  document.addEventListener('focusout', (e) => { if (e.target.dataset && e.target.dataset.bind === 'chat') setTimeout(() => { if (!(document.activeElement && document.activeElement.dataset && document.activeElement.dataset.bind === 'chat')) document.body.classList.remove('kb'); }, 150); });
  fitViewport();

  /* ---------- boot ---------- */
  (async function boot() {
    render();
    S.store = await window.PokerStore.createStore();
    S.me = S.store.me;
    S.ready = true;
    if (S.store.kind === 'blocked') {
      $app.innerHTML = `<div class="top"><div class="brand">♠ Poker <b>Night</b></div></div><div class="wrap"><div class="card"><h3>Can't reach the table</h3>
        <p>This page couldn't connect to the shared game.</p>
        ${window.FIREBASE_CONFIG ? `<ol class="small" style="padding-left:18px;line-height:1.7"><li>Check your internet connection.</li><li>Open the link in Chrome or Safari, not inside WhatsApp or another app.</li><li>Close and open the link again.</li></ol>` : `<ol class="small" style="padding-left:18px;line-height:1.7"><li>Make sure you're signed in to Claude with the email the host invited.</li><li>Ask the host to check your access is <b>Editor</b>.</li><li>Open the link in Chrome or Safari, not inside another app.</li><li>Close and open the link again.</li></ol>`}
        <div class="small mute">Code: ${esc(S.store.reason)}</div>
        <button class="btn gold full" style="margin-top:12px" onclick="location.reload()">Try again</button></div></div>`;
      return;
    }
    setupDictation();
    S.store.onDoc('config/main', (c) => {
      S.config = c;
      const sid = c && c.activeSessionId;
      watchNights(!sid || (S.tab === 'hands' && S.ui.handsTab === 'past'));
      if (sid !== S.sid) {
        const ended = S.sid;
        if (sid && !ended && S.cfgSeen) S.announceNight = sid; // started while this page was open
        subscribeSession(sid);
        if (!sid && ended) openNight(ended); // night just ended → show its final result
      }
      else render();
      S.cfgSeen = true;
    }, onErr);
    // nights list is loaded by the config handler only when needed
    render();
  })();
})();
