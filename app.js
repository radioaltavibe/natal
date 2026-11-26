/* =====================================================================
   Bingo de Natal — lógica do site
   - Jogador: inscrição (nome + ID) → recebe cartela 5x5 (24 números + centro)
   - Admin (senha validada no banco): roleta 1–90 a cada 4,3 s, modo da cartela,
     controle de quem está com cartela, conferência de ganhadores.
   ===================================================================== */
(() => {
  'use strict';

  const CFG = window.BINGO_CONFIG || {};
  const DRAW_MS = 4300;          // intervalo entre bolas
  const SPIN_MS = 1500;          // duração do giro antes de revelar
  const POLL_MS = 3000;          // conferência de segurança (além do tempo real)
  const LETTERS = ['N', 'A', 'T', 'A', 'L'];
  const FREE = 12;               // índice do centro (bloqueado / grátis)
  const K_PID = 'bingoNatal.pid', K_NAME = 'bingoNatal.name', K_PASS = 'bingoNatal.pass';

  const ROWS = [0, 1, 2, 3, 4].map(r => [0, 1, 2, 3, 4].map(c => r * 5 + c));
  const COLS = [0, 1, 2, 3, 4].map(c => [0, 1, 2, 3, 4].map(r => r * 5 + c));
  const PATTERNS = {
    horizontal: { label: 'Horizontal', desc: 'Qualquer linha completa', options: ROWS },
    vertical:   { label: 'Vertical',   desc: 'Qualquer coluna completa', options: COLS },
    pontas:     { label: '4 Pontas',   desc: 'Os quatro cantos da cartela', options: [[0, 4, 20, 24]] },
    letraA:     { label: 'Letra A',    desc: 'Forme a letra A na cartela', options: [[1, 2, 3, 5, 9, 10, 11, 12, 13, 14, 15, 19, 20, 24]] },
    letraV:     { label: 'Letra V',    desc: 'Forme a letra V na cartela', options: [[0, 4, 5, 9, 11, 13, 16, 18, 22]] },
  };
  const STATUS = { parado: 'Aguardando início', sorteando: 'Sorteando…', pausado: 'Pausado' };

  /* ---------------- utilidades ---------------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lastOf = a => (a && a.length ? a[a.length - 1] : null);
  const mkStore = kind => ({
    get(k) { try { return window[kind].getItem(k); } catch (e) { return null; } },
    set(k, v) { try { window[kind].setItem(k, v); } catch (e) { /* ignore */ } },
    del(k) { try { window[kind].removeItem(k); } catch (e) { /* ignore */ } },
  });
  const local = mkStore('localStorage');
  const sess = mkStore('sessionStorage');

  // "Maria Souza" -> "maria-souza"
  const slug = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  // pasta onde o site está publicado (ex.: /bingo-natal/), descoberta pelo endereço do app.js
  const BASE_URL = (() => {
    const src = (document.currentScript && document.currentScript.src) || location.href;
    return src.replace(/[^/]*([?#].*)?$/, '');
  })();

  function genCard() {
    const card = new Array(25).fill(0);
    for (let c = 0; c < 5; c++) {
      const pool = [];
      for (let n = c * 18 + 1; n <= c * 18 + 18; n++) pool.push(n);
      for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
      const pick = pool.slice(0, 5).sort((a, b) => a - b);
      for (let r = 0; r < 5; r++) card[r * 5 + c] = pick[r];
    }
    card[FREE] = 0;
    return card;
  }

  function evaluate(card, set, key) {
    const pat = PATTERNS[key] || PATTERNS.horizontal;
    let best = pat.options[0], bestMiss = Infinity;
    for (const opt of pat.options) {
      const miss = opt.filter(i => i !== FREE && !set.has(card[i])).length;
      if (miss === 0) return { win: true, best: opt, missing: 0 };
      if (miss < bestMiss) { bestMiss = miss; best = opt; }
    }
    return { win: false, best, missing: bestMiss };
  }

  function errMsg(e) {
    const m = (e && (e.message || e.error_description)) || String(e);
    if (m.includes('ID_EM_USO')) return 'Esse ID já está em uso por outra pessoa.';
    if (m.includes('SENHA_INVALIDA')) return 'Senha inválida.';
    if (m.includes('DADOS_INVALIDOS')) return 'Preencha nome (mín. 2 letras) e ID.';
    if (/fetch|network/i.test(m)) return 'Sem conexão com o servidor.';
    return m;
  }

  /* =================== BACKEND: Supabase =================== */
  function makeSupabaseApi() {
    const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
    const rpc = async (fn, args) => {
      const { data, error } = await sb.rpc(fn, args);
      if (error) throw new Error(error.message);
      return data;
    };
    const q = async p => { const { data, error } = await p; if (error) throw new Error(error.message); return data; };
    return {
      mode: 'supabase',
      register: (name, pid) => rpc('register_player', { p_name: name, p_pid: pid }),
      getPlayer: pid => q(sb.from('players').select('*').eq('pid', pid).maybeSingle()),
      listPlayers: () => q(sb.from('players').select('*').order('created_at', { ascending: true })),
      async countPlayers() {
        const { count, error } = await sb.from('players').select('pid', { count: 'exact', head: true });
        if (error) throw new Error(error.message);
        return count || 0;
      },
      getGame: () => q(sb.from('game').select('*').eq('id', 1).maybeSingle()),
      login: pass => rpc('admin_login', { pass }),
      setPattern: (pass, p) => rpc('admin_set_pattern', { pass, p_pattern: p }),
      setStatus: (pass, s) => rpc('admin_set_status', { pass, p_status: s }),
      draw: pass => rpc('admin_draw', { pass }),
      resetRound: pass => rpc('admin_reset_round', { pass }),
      newCards: pass => rpc('admin_new_cards', { pass }),
      removePlayer: (pass, pid) => rpc('admin_remove_player', { pass, p_pid: pid }),
      clearPlayers: pass => rpc('admin_clear_players', { pass }),
      // Tempo real em 2 caminhos: mudanças do banco + transmissão direta (broadcast)
      subscribe(cb) {
        this._ch = sb.channel('bingo-natal', { config: { broadcast: { self: false } } })
          .on('broadcast', { event: 'game' }, m => cb('game', m.payload))
          .on('broadcast', { event: 'players' }, () => cb('players'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'game' }, p => cb('game', p.new))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'players' }, () => cb('players'))
          .subscribe(st => { if (st === 'SUBSCRIBED') cb('reconnected'); });
      },
      broadcast(event, payload) {
        try { if (this._ch) this._ch.send({ type: 'broadcast', event, payload: payload || {} }); } catch (e) { /* ignore */ }
      },
    };
  }

  /* =================== BACKEND: demonstração (sem Supabase) =================== */
  function makeLocalApi() {
    const KEY = 'bingoNatal.demo', PASS = '888888';
    const listeners = [];
    let mem = null;
    const blank = () => ({ players: {}, game: { id: 1, pattern: 'horizontal', status: 'parado', drawn: [], round: 1 } });
    const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || mem || blank(); } catch (e) { return mem || blank(); } };
    const write = (db, ...tables) => {
      mem = db;
      try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* ignore */ }
      setTimeout(() => tables.forEach(t => listeners.forEach(f => f(t, t === 'game' ? db.game : null))), 0);
    };
    window.addEventListener('storage', e => {
      if (e.key !== KEY) return;
      const db = read();
      listeners.forEach(f => { f('game', db.game); f('players'); });
    });
    const auth = p => { if (p !== PASS) throw new Error('SENHA_INVALIDA'); };
    const reset = db => { db.game.drawn = []; db.game.status = 'parado'; db.game.round++; };
    return {
      mode: 'local',
      async register(name, pid) {
        name = name.trim().slice(0, 30); pid = pid.trim().slice(0, 20);
        if (name.length < 2 || !pid) throw new Error('DADOS_INVALIDOS');
        const db = read(); const ex = db.players[pid];
        if (ex) { if (ex.name.toLowerCase() === name.toLowerCase()) return ex; throw new Error('ID_EM_USO'); }
        const p = { pid, name, card: genCard(), created_at: new Date().toISOString() };
        db.players[pid] = p; write(db, 'players'); return p;
      },
      async getPlayer(pid) { return read().players[pid] || null; },
      async listPlayers() { return Object.values(read().players).sort((a, b) => a.created_at.localeCompare(b.created_at)); },
      async countPlayers() { return Object.keys(read().players).length; },
      async getGame() { return read().game; },
      async login(p) { return p === PASS; },
      async setPattern(p, k) { auth(p); const db = read(); db.game.pattern = k; write(db, 'game'); },
      async setStatus(p, s) { auth(p); const db = read(); db.game.status = s; write(db, 'game'); },
      async draw(p) {
        auth(p); const db = read(); const used = new Set(db.game.drawn); const left = [];
        for (let n = 1; n <= 90; n++) if (!used.has(n)) left.push(n);
        if (!left.length) return null;
        const n = left[Math.floor(Math.random() * left.length)];
        db.game.drawn.push(n); write(db, 'game'); return n;
      },
      async resetRound(p) { auth(p); const db = read(); reset(db); write(db, 'game'); },
      async newCards(p) { auth(p); const db = read(); Object.values(db.players).forEach(x => { x.card = genCard(); }); reset(db); write(db, 'game', 'players'); },
      async removePlayer(p, pid) { auth(p); const db = read(); delete db.players[pid]; write(db, 'players'); },
      async clearPlayers(p) { auth(p); const db = read(); db.players = {}; reset(db); write(db, 'game', 'players'); },
      subscribe(cb) { listeners.push(cb); },
      broadcast() { /* demo: as abas já se sincronizam pelo navegador */ },
    };
  }

  // Escolhe o banco: Supabase (online) ou demonstração. Guarda o motivo se cair na demonstração.
  let api = null, demoReason = '';
  function loadScript(src) {
    return new Promise(res => {
      const t = document.createElement('script');
      t.src = src; t.onload = () => res(true); t.onerror = () => res(false);
      document.head.appendChild(t);
    });
  }
  async function pickApi() {
    if (!window.BINGO_CONFIG) {
      demoReason = 'o arquivo <b>config.js</b> não carregou (não foi enviado ao GitHub ou tem erro de digitação).';
      return makeLocalApi();
    }
    const url = String(CFG.SUPABASE_URL || '').trim(), key = String(CFG.SUPABASE_ANON_KEY || '').trim();
    if (!url || !key) {
      demoReason = 'o <b>config.js</b> no site está com ' + (!url && !key ? 'a URL e a chave vazias' : !url ? 'a URL vazia' : 'a chave vazia') + '.';
      return makeLocalApi();
    }
    if (!/^https:\/\/[^/]+\.supabase\.(co|in)\/?$/.test(url)) {
      console.warn('[Bingo] SUPABASE_URL incomum:', url);
    }
    if (!window.supabase) await loadScript('https://unpkg.com/@supabase/supabase-js@2/dist/umd/supabase.js');
    if (!window.supabase) {
      demoReason = 'a biblioteca do Supabase não carregou (sem internet ou bloqueada por bloqueador de anúncios).';
      return makeLocalApi();
    }
    CFG.SUPABASE_URL = url.replace(/\/+$/, ''); CFG.SUPABASE_ANON_KEY = key;
    return makeSupabaseApi();
  }

  /* =================== estado =================== */
  const S = {
    game: null, me: null, players: [], pass: null,
    timer: null, busy: false, pending: null, spinIv: null,
    voice: local.get('bingoNatal.voice') !== '0',
    autoPause: local.get('bingoNatal.auto') !== '0',
    winners: new Set(), bingoKey: null, tick: 0, marks: new Set(), marksKey: null, nopeAt: 0,
    offline: false, lastErrToast: 0,
  };
  const view = () => document.body.dataset.view;
  const setView = v => { document.body.dataset.view = v; updateAdminBtn(); };
  const isAdmin = () => view() === 'admin' && !!S.pass;

  /* =================== UI básica =================== */
  function toast(msg, cls = '', ms = 3200) {
    const t = document.createElement('div');
    t.className = 'toast ' + cls; t.innerHTML = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, ms);
  }
  function netErr(e) {
    S.offline = true; renderStatus();
    if (Date.now() - S.lastErrToast > 15000) { S.lastErrToast = Date.now(); toast('⚠️ ' + esc(errMsg(e)), 'err'); }
  }
  function netOk() { if (S.offline) { S.offline = false; renderStatus(); } }

  let modalCancel = null;
  function openModal({ title, html, actions = [], onOpen }) {
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = html;
    const box = $('#modalActions'); box.innerHTML = '';
    actions.forEach(a => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn ' + (a.cls || ''); b.textContent = a.label;
      b.onclick = async () => {
        if (a.onClick) { b.disabled = true; const r = await a.onClick(); b.disabled = false; if (r === false) return; }
        closeModal(false);
      };
      box.appendChild(b);
    });
    $('#modal').classList.add('open');
    $('#modal').setAttribute('aria-hidden', 'false');
    if (onOpen) onOpen();
  }
  function closeModal(cancelled = true) {
    $('#modal').classList.remove('open');
    $('#modal').setAttribute('aria-hidden', 'true');
    if (cancelled && modalCancel) modalCancel();
    modalCancel = null;
  }
  function confirmBox(title, text, okLabel, cls = 'danger') {
    return new Promise(res => {
      openModal({
        title, html: `<p>${text}</p>`,
        actions: [{ label: 'Cancelar', cls: 'ghost', onClick: () => res(false) }, { label: okLabel, cls, onClick: () => res(true) }],
      });
      modalCancel = () => res(false);
    });
  }

  /* =================== render: comum =================== */
  function renderStatus() {
    const pill = $('#statusPill');
    if (S.offline) { pill.textContent = 'Sem conexão'; pill.dataset.status = 'offline'; return; }
    const st = S.game ? S.game.status : 'parado';
    pill.textContent = STATUS[st] || st; pill.dataset.status = st;
  }

  function paintMini(el, key, tick) {
    if (el.childElementCount !== 25) el.innerHTML = '<i></i>'.repeat(25);
    const p = PATTERNS[key] || PATTERNS.horizontal;
    const on = new Set(p.options[tick % p.options.length]);
    [...el.children].forEach((c, i) => { c.className = (on.has(i) ? 'on ' : '') + (i === FREE ? 'free' : ''); });
  }
  function paintMinis() {
    const cur = S.game ? S.game.pattern : 'horizontal';
    $$('[data-mini]').forEach(el => paintMini(el, el.dataset.key || cur, S.tick));
  }

  function renderPattern() {
    const key = S.game ? S.game.pattern : 'horizontal';
    const p = PATTERNS[key] || PATTERNS.horizontal;
    $$('[data-pattern-label]').forEach(el => { el.textContent = p.label; });
    $$('[data-pattern-desc]').forEach(el => { el.textContent = p.desc; });
    $$('.pbtn').forEach(b => b.classList.toggle('on', b.dataset.key === key));
    paintMinis();
  }

  function rollBall(el, n) {
    clearInterval(el._roll);
    const t0 = Date.now();
    el.classList.add('rolling');
    el._roll = setInterval(() => {
      if (Date.now() - t0 > 850) {
        clearInterval(el._roll); el._roll = null;
        el.textContent = n; el.classList.remove('rolling', 'pop'); void el.offsetWidth; el.classList.add('pop');
      } else el.textContent = 1 + Math.floor(Math.random() * 90);
    }, 55);
  }

  function renderBalls(animate) {
    const d = S.game ? S.game.drawn : [];
    const n = lastOf(d);
    $$('[data-last-ball]').forEach(el => {
      if (animate && n != null) rollBall(el, n);
      else if (!el._roll) el.textContent = n ?? '–';
    });
    const prev = d.slice(-8, -1).reverse();
    const html = prev.length
      ? prev.map(x => `<span class="ball mini c${x % 3}">${x}</span>`).join('')
      : '<small class="muted">As bolas sorteadas aparecem aqui</small>';
    $$('[data-recent]').forEach(el => { el.innerHTML = html; });
    $$('[data-drawn-count]').forEach(el => { el.textContent = d.length; });
  }

  /* =================== cartela =================== */
  // marked: Set de índices marcados | showTarget: contorna o padrão (só no admin)
  function paintCard(el, card, marked, pattern, showTarget) {
    const sig = card.join(',');
    if (el.dataset.sig !== sig) {
      el.dataset.sig = sig;
      el.innerHTML = LETTERS.map(l => `<div class="bc-h">${l}</div>`).join('') +
        card.map((n, i) => i === FREE
          ? `<div class="bc free" data-i="${i}">★</div>`
          : `<div class="bc" data-i="${i}">${n}</div>`).join('');
    }
    const set = new Set([...marked].map(i => card[i]));
    const ev = evaluate(card, set, pattern);
    const target = new Set(showTarget ? (ev.best || []) : []);
    el.querySelectorAll('.bc').forEach(c => {
      const i = +c.dataset.i;
      c.classList.toggle('hit', i !== FREE && marked.has(i));
      c.classList.toggle('target', target.has(i));
    });
    el.classList.toggle('won', ev.win);
    return ev;
  }

  /* ---- marcação manual (salva no aparelho, por cartela e rodada) ---- */
  function loadMarks() {
    if (!S.me || !S.game) return;
    const key = S.me.pid + '|' + S.game.round + '|' + S.me.card.join(',');
    if (S.marksKey === key) return;
    S.marksKey = key; S.marks = new Set();
    try {
      const saved = JSON.parse(local.get('bingoNatal.marks.' + S.me.pid) || 'null');
      if (saved && saved.key === key) S.marks = new Set(saved.marks);
    } catch (e) { /* ignore */ }
  }
  function saveMarks() {
    if (!S.me) return;
    local.set('bingoNatal.marks.' + S.me.pid, JSON.stringify({ key: S.marksKey, marks: [...S.marks] }));
  }
  function toggleMark(cell) {
    if (!S.me || !S.game || !cell || cell.classList.contains('free')) return;
    const i = +cell.dataset.i, n = S.me.card[i];
    if (S.marks.has(i)) S.marks.delete(i);
    else if (S.game.drawn.includes(n)) S.marks.add(i);
    else {
      cell.classList.remove('nope'); void cell.offsetWidth; cell.classList.add('nope');
      if (Date.now() - S.nopeAt > 1500) { S.nopeAt = Date.now(); toast(`O número <b>${n}</b> ainda não foi sorteado`, 'err', 1800); }
      return;
    }
    saveMarks(); renderMe();
  }

  function renderMe() {
    if (!S.me || !S.game) return;
    const g = S.game;
    $('#meName').textContent = S.me.name;
    $('#meId').textContent = 'ID ' + S.me.pid;
    loadMarks();
    // remove marcação de número que não está mais entre os sorteados
    let changed = false;
    S.marks.forEach(i => { if (!g.drawn.includes(S.me.card[i])) { S.marks.delete(i); changed = true; } });
    if (changed) saveMarks();
    const ev = paintCard($('#card'), S.me.card, S.marks, g.pattern, false);
    const p = PATTERNS[g.pattern] || PATTERNS.horizontal;
    const foot = $('#cardFoot');
    if (ev.win) {
      foot.className = 'card-foot win';
      foot.innerHTML = '🎉 <b>BINGO!</b> Avise o organizador';
      const key = g.round + ':' + g.pattern;
      if (S.bingoKey !== key && g.drawn.length && view() === 'card') { S.bingoKey = key; showBingo(p.label); }
    } else {
      foot.className = 'card-foot';
      foot.innerHTML = g.drawn.length
        ? `Toque nos números sorteados para marcar · faltam <b>${ev.missing}</b>`
        : 'Aguarde o sorteio. Depois toque nos números para marcar.';
    }
  }

  function showBingo(label) {
    $('#bingoPattern').textContent = label;
    const box = $('#confetti'); box.innerHTML = '';
    const em = ['❄️', '⭐', '🎁', '🎄', '🔔', '✨', '🎅'];
    for (let i = 0; i < 36; i++) {
      const s = document.createElement('span');
      s.textContent = em[i % em.length];
      s.style.left = Math.random() * 100 + '%';
      s.style.animationDuration = 2.5 + Math.random() * 3 + 's';
      s.style.animationDelay = Math.random() * 1.5 + 's';
      s.style.fontSize = 16 + Math.random() * 22 + 'px';
      box.appendChild(s);
    }
    $('#bingo').classList.add('open');
  }
  const hideBingo = () => $('#bingo').classList.remove('open');

  /* =================== admin =================== */
  function buildAdmin() {
    $('#board').innerHTML = Array.from({ length: 90 }, (_, i) => `<div class="bn" data-n="${i + 1}">${i + 1}</div>`).join('');
    $('#patternBtns').innerHTML = Object.entries(PATTERNS).map(([k, p]) =>
      `<button type="button" class="pbtn" data-key="${k}"><div class="mini" data-mini data-key="${k}"></div>${p.label}</button>`).join('');
    $('#tVoice').checked = S.voice;
    $('#tAuto').checked = S.autoPause;
  }

  function renderBoard() {
    if (!S.game) return;
    const d = S.game.drawn.filter(n => n !== S.pending);
    const set = new Set(d); const last = lastOf(d);
    $$('#board .bn').forEach(c => {
      const n = +c.dataset.n;
      c.classList.toggle('on', set.has(n));
      c.classList.toggle('last', n === last);
    });
    $('#admCount').textContent = d.length;
    $('#admCount2').textContent = d.length;
  }

  function renderPlayers() {
    if (!S.game) return;
    const g = S.game; const set = new Set(g.drawn.filter(n => n !== S.pending));
    const q = $('#pSearch').value.trim().toLowerCase();
    const rows = S.players.map(p => ({ p, ev: evaluate(p.card, set, g.pattern) }))
      .sort((a, b) => a.ev.missing - b.ev.missing || a.p.name.localeCompare(b.p.name));
    const wins = rows.filter(r => r.ev.win).length;
    $('#pCount').textContent = S.players.length;
    const w = $('#wCount'); w.hidden = !wins; w.textContent = wins + ' BINGO';
    const list = rows.filter(r => !q || r.p.name.toLowerCase().includes(q) || String(r.p.pid).toLowerCase().includes(q));
    $('#plist').innerHTML = list.length ? list.map(({ p, ev }) => `
      <div class="prow ${ev.win ? 'win' : ''}" data-pid="${esc(p.pid)}">
        <div class="pinfo"><b>${esc(p.name)}</b><small>ID ${esc(p.pid)}</small></div>
        <span class="pmiss">${ev.win ? '🎉 BINGO' : g.drawn.length ? 'faltam ' + ev.missing : 'pronto'}</span>
        <button type="button" class="ibtn" data-act="link" title="Copiar link da cartela">🔗</button>
        <button type="button" class="ibtn" data-act="view" title="Ver cartela">👁</button>
        <button type="button" class="ibtn danger" data-act="del" title="Remover">✕</button>
      </div>`).join('')
      : `<div class="empty">${S.players.length ? 'Nenhum resultado.' : '🎫 Ninguém se inscreveu ainda.<br>Compartilhe o link do site!'}</div>`;
  }

  function updateStartBtn() {
    const b = $('#btnStart'); const run = !!S.timer;
    b.classList.toggle('running', run);
    b.textContent = run ? '⏸ Pausar' : (S.game && S.game.drawn.length ? '▶ Continuar' : '▶ Iniciar sorteio');
    $('#btnOne').disabled = run;
  }
  function updateAdminBtn() {
    $('#btnAdmin').innerHTML = view() === 'admin' ? '⎋<span class="lbl"> Sair do admin</span>' : '⚙<span class="lbl"> Admin</span>';
  }

  function speak(text) {
    if (!S.voice || !('speechSynthesis' in window)) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text));
      u.lang = 'pt-BR'; u.rate = 1.02;
      speechSynthesis.speak(u);
    } catch (e) { /* ignore */ }
  }

  function spinStart() {
    const r = $('#roleta'), ball = $('#admBall');
    r.classList.add('spinning');
    clearInterval(S.spinIv);
    S.spinIv = setInterval(() => { ball.textContent = 1 + Math.floor(Math.random() * 90); }, 60);
  }
  function spinStop(val) {
    clearInterval(S.spinIv); S.spinIv = null;
    const r = $('#roleta'), ball = $('#admBall');
    r.classList.remove('spinning');
    ball.textContent = val;
    ball.classList.remove('pop'); void ball.offsetWidth; ball.classList.add('pop');
  }

  async function startDraw() {
    if (S.timer || !S.game) return;
    if (S.game.drawn.length >= 90) { toast('Todas as 90 bolas já saíram. Faça uma nova rodada.'); return; }
    try { await api.setStatus(S.pass, 'sorteando'); pushGame(); } catch (e) { toast(esc(errMsg(e)), 'err'); return; }
    S.timer = setInterval(drawOnce, DRAW_MS);
    updateStartBtn();
    drawOnce();
  }
  async function stopDraw(status = 'pausado') {
    if (S.timer) { clearInterval(S.timer); S.timer = null; }
    updateStartBtn();
    try { await api.setStatus(S.pass, status); pushGame(); } catch (e) { /* ignore */ }
  }

  async function drawOnce() {
    if (S.busy || !S.pass) return;
    S.busy = true;
    const t0 = performance.now();
    spinStart();
    try {
      const n = await api.draw(S.pass);
      if (n == null) {
        spinStop(lastOf(S.game.drawn) ?? '–');
        await stopDraw('pausado');
        toast('🎄 Todas as 90 bolas foram sorteadas!', 'gold');
        return;
      }
      S.pending = n;
      await sleep(Math.max(0, SPIN_MS - (performance.now() - t0)));
      S.pending = null;
      spinStop(n);
      speak(n);
      await pushGame();
      renderBoard();
      await refreshPlayers();
      checkWinners();
    } catch (e) {
      S.pending = null;
      spinStop(lastOf(S.game && S.game.drawn) ?? '–');
      toast('⚠️ ' + esc(errMsg(e)), 'err');
      await stopDraw('pausado');
    } finally {
      S.busy = false;
    }
  }

  function checkWinners() {
    if (!S.game || !S.game.drawn.length) return;
    const set = new Set(S.game.drawn);
    const fresh = S.players.filter(p => !S.winners.has(p.pid) && evaluate(p.card, set, S.game.pattern).win);
    if (!fresh.length) return;
    fresh.forEach(p => S.winners.add(p.pid));
    const names = fresh.map(p => p.name).join(', ');
    if (S.autoPause && S.timer) stopDraw('pausado');
    setTimeout(() => speak('Bingo! ' + names), 1200);
    openModal({
      title: '🎉 Temos ganhador!',
      html: `<p>Padrão <b>${esc(PATTERNS[S.game.pattern].label)}</b> completo${S.autoPause ? ' — sorteio pausado' : ''}:</p>
        <div class="wlist">${fresh.map(p => `<div class="prow win"><div class="pinfo"><b>${esc(p.name)}</b><small>ID ${esc(p.pid)}</small></div>
        <button type="button" class="ibtn" data-wview="${esc(p.pid)}" title="Ver cartela">👁</button></div>`).join('')}</div>`,
      actions: [{ label: 'OK', cls: 'primary' }],
      onOpen: () => $$('[data-wview]').forEach(b => { b.onclick = () => viewCard(b.dataset.wview); }),
    });
  }

  function viewCard(pid) {
    const p = S.players.find(x => String(x.pid) === String(pid));
    if (!p || !S.game) return;
    openModal({
      title: `${p.name} · ID ${p.pid}`,
      html: '<div class="bingo-card modal-card" id="mCard"></div><p class="muted" id="mFoot" style="text-align:center"></p>',
      actions: [{ label: 'Fechar', cls: 'primary' }],
      onOpen: () => {
        const set = new Set(S.game.drawn);
        const marked = new Set(p.card.map((n, i) => (i !== FREE && set.has(n) ? i : -1)).filter(i => i >= 0));
        const ev = paintCard($('#mCard'), p.card, marked, S.game.pattern, true);
        $('#mFoot').innerHTML = ev.win ? '✅ <b>Cartela confirmada: BINGO!</b>' : `Faltam <b>${ev.missing}</b> para ${esc(PATTERNS[S.game.pattern].label)}`;
      },
    });
  }

  /* =================== link pessoal da cartela =================== */
  function linkFor(p, all) {
    const s0 = slug(p.name) || slug(p.pid);
    const twins = (all || []).filter(x => x.pid !== p.pid && slug(x.name) === s0).length;
    return BASE_URL + (twins ? s0 + '-' + slug(p.pid) : s0);
  }
  async function shareLink(p) {
    let all = S.players;
    try { all = await api.listPlayers(); } catch (e) { /* usa o que tiver */ }
    const url = linkFor(p, all);
    if (!isAdmin() && navigator.share) {
      try { await navigator.share({ title: 'Minha cartela · Bingo de Natal', text: 'Minha cartela do Bingo de Natal 🎄', url }); return; } catch (e) { /* cancelou */ }
    }
    try { await navigator.clipboard.writeText(url); toast('🔗 Link copiado!<br><small>' + esc(url) + '</small>', 'gold', 4000); return; } catch (e) { /* sem permissão */ }
    openModal({
      title: '🔗 Link da cartela',
      html: `<p>Copie e envie:</p><input class="search" id="linkBox" readonly value="${esc(url)}">`,
      actions: [{ label: 'Fechar', cls: 'primary' }],
      onOpen: () => { const i = $('#linkBox'); i.focus(); i.select(); },
    });
  }
  // lê o nome do link: ?u=maria-souza  (o 404.html transforma /maria-souza nisso)
  function linkSlug() {
    const q = new URLSearchParams(location.search).get('u');
    if (q) return slug(q);
    const rest = location.href.split(/[?#]/)[0].startsWith(BASE_URL) ? location.href.split(/[?#]/)[0].slice(BASE_URL.length) : '';
    return rest && !/\.html?$/.test(rest) ? slug(decodeURIComponent(rest)) : '';
  }
  async function openFromLink(u) {
    let all = [];
    try { all = (await api.listPlayers()) || []; } catch (e) { netErr(e); return false; }
    const byName = all.filter(p => slug(p.name) === u);
    const p = byName.length === 1 ? byName[0] : all.find(x => slug(x.name) + '-' + slug(x.pid) === u);
    try { history.replaceState(null, '', BASE_URL + u); } catch (e) { /* ignore */ }
    if (p) {
      S.me = p; local.set(K_PID, p.pid); local.set(K_NAME, p.name);
      setView('card'); renderMe();
      return true;
    }
    setView('register');
    if (byName.length > 1) {
      $('#regName').value = byName[0].name; $('#regId').value = '';
      $('#regErr').textContent = 'Tem mais de uma pessoa com esse nome. Digite seu ID para abrir a sua cartela.';
      setTimeout(() => $('#regId').focus(), 100);
    } else {
      $('#regErr').textContent = 'Cartela não encontrada para esse link. Faça sua inscrição abaixo.';
    }
    return false;
  }

  /* =================== dados =================== */
  function applyGame(g) {
    if (!g) return;
    const prev = S.game;
    if (prev && g.round === prev.round && Array.isArray(g.drawn) && g.drawn.length < prev.drawn.length &&
        g.updated_at && prev.updated_at && g.updated_at < prev.updated_at) return;
    S.game = { ...g, drawn: Array.isArray(g.drawn) ? g.drawn.map(Number) : [] };
    const newRound = prev && prev.round !== S.game.round;
    const patChanged = prev && prev.pattern !== S.game.pattern;
    if (newRound || patChanged) S.winners.clear();
    if (newRound) hideBingo();
    const isNewBall = !!prev && !newRound && S.game.drawn.length > prev.drawn.length;

    renderStatus(); renderPattern();
    renderBalls(isNewBall && !isAdmin());
    if (S.me) renderMe();
    if (isAdmin()) { renderBoard(); renderPlayers(); updateStartBtn(); }

    if (patChanged && !isAdmin()) {
      toast(`🎯 Agora vale: <b>${esc(PATTERNS[S.game.pattern]?.label || S.game.pattern)}</b>`, 'gold');
      $$('.info-pattern').forEach(el => { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); });
    }
    if (newRound && prev && !isAdmin()) toast('🔄 Nova rodada! Boa sorte 🍀');
  }

  async function refreshGame() {
    try { const g = await api.getGame(); netOk(); applyGame(g); } catch (e) { netErr(e); }
  }
  // admin: busca o jogo atualizado e transmite para todos na hora
  async function pushGame() {
    await refreshGame();
    if (S.game) api.broadcast('game', S.game);
  }

  async function refreshPlayers() {
    if (!isAdmin()) return;
    try { S.players = (await api.listPlayers()) || []; netOk(); renderPlayers(); } catch (e) { netErr(e); }
  }
  async function refreshMe() {
    if (!S.me) return;
    try {
      const p = await api.getPlayer(S.me.pid); netOk();
      if (!p) {
        S.me = null; local.del(K_PID);
        if (view() === 'card') { setView('register'); toast('Sua cartela foi removida pelo organizador.', 'err'); }
        return;
      }
      S.me = p; renderMe();
    } catch (e) { netErr(e); }
  }
  async function refreshCount() {
    try { const n = await api.countPlayers(); $$('[data-players-count]').forEach(el => { el.textContent = n; }); } catch (e) { /* ignore */ }
  }

  let playersDeb = null;
  function onChange(table, payload) {
    if (table === 'reconnected') { refreshGame(); refreshMe(); refreshPlayers(); return; }
    if (table === 'game') {
      if (payload && payload.id === 1) applyGame(payload); else refreshGame();
    } else if (table === 'players') {
      clearTimeout(playersDeb);
      playersDeb = setTimeout(() => { refreshPlayers(); refreshMe(); refreshCount(); }, 250);
    }
  }

  /* =================== ações =================== */
  async function enterAdmin() {
    setView('admin');
    await refreshGame();
    await refreshPlayers();
    const d = S.game ? S.game.drawn : [];
    $('#admBall').textContent = lastOf(d) ?? '🎄';
    S.winners = new Set();
    if (S.game) {
      const set = new Set(d);
      S.players.forEach(p => { if (evaluate(p.card, set, S.game.pattern).win) S.winners.add(p.pid); });
      if (S.game.status === 'sorteando' && !S.timer) { try { await api.setStatus(S.pass, 'pausado'); } catch (e) { /* ignore */ } }
    }
    renderBoard(); updateStartBtn();
  }
  async function exitAdmin() {
    if (S.timer) await stopDraw('pausado');
    S.pass = null; sess.del(K_PASS);
    setView(S.me ? 'card' : 'register');
    renderPattern(); renderBalls(false); renderMe(); refreshCount();
  }

  function openLogin() {
    const doLogin = async () => {
      const pass = $('#loginPass').value;
      try {
        const ok = await api.login(pass);
        if (!ok) { $('#loginErr').textContent = 'Senha incorreta.'; $('#loginPass').select(); return false; }
        S.pass = pass; sess.set(K_PASS, pass);
        enterAdmin();
        return true;
      } catch (e) { $('#loginErr').textContent = errMsg(e); return false; }
    };
    openModal({
      title: '🔐 Painel do organizador',
      html: `<form id="loginForm" class="stack"><label class="field"><span>Senha</span>
        <input id="loginPass" type="password" inputmode="numeric" autocomplete="off" maxlength="20" required></label>
        <p class="err" id="loginErr"></p></form>`,
      actions: [{ label: 'Cancelar', cls: 'ghost' }, { label: 'Entrar', cls: 'primary', onClick: doLogin }],
      onOpen: () => {
        setTimeout(() => $('#loginPass').focus(), 60);
        $('#loginForm').onsubmit = async e => { e.preventDefault(); if (await doLogin()) closeModal(false); };
      },
    });
  }

  function bind() {
    // inscrição
    $('#regForm').addEventListener('submit', async e => {
      e.preventDefault();
      const name = $('#regName').value.trim(), pid = $('#regId').value.trim();
      const err = $('#regErr'); err.textContent = '';
      if (name.length < 2) { err.textContent = 'Digite seu nome.'; $('#regName').focus(); return; }
      if (!pid) { err.textContent = 'Digite seu ID.'; $('#regId').focus(); return; }
      const btn = $('#regBtn'); btn.disabled = true; btn.textContent = '⏳ Gerando cartela…';
      try {
        const p = await api.register(name, pid);
        S.me = p; local.set(K_PID, p.pid); local.set(K_NAME, p.name);
        setView('card'); renderMe(); refreshCount();
        const back = p.created_at && Date.now() - new Date(p.created_at).getTime() > 15000;
        if (!back) api.broadcast('players');
        toast(back ? `👋 Bem-vindo de volta, <b>${esc(p.name)}</b>! Essa é a sua cartela.` : `🎄 Boa sorte, <b>${esc(p.name)}</b>!`);
      } catch (ex) { err.textContent = errMsg(ex); }
      finally { btn.disabled = false; btn.textContent = '🎁 Receber / ver minha cartela'; }
    });

    $('#btnLeave').onclick = async () => {
      const ok = await confirmBox('Sair da cartela?', 'Para voltar, é só digitar o <b>mesmo nome e ID</b> — sua cartela continua guardada.', 'Sair', 'primary');
      if (!ok) return;
      S.me = null; local.del(K_PID); setView('register'); refreshCount();
    };

    $('#btnAdmin').onclick = () => {
      if (view() === 'admin') exitAdmin();
      else if (S.pass) enterAdmin();
      else openLogin();
    };

    $('#card').addEventListener('click', e => toggleMark(e.target.closest('.bc')));
    const lb = document.createElement('button');
    lb.type = 'button'; lb.className = 'btn ghost sm'; lb.id = 'btnLink'; lb.textContent = '🔗 Link';
    lb.title = 'Copiar o link da minha cartela';
    lb.onclick = () => { if (S.me) shareLink(S.me); };
    const leave = $('#btnLeave'), grp = document.createElement('div');
    grp.style.cssText = 'display:flex;gap:6px;flex:0 0 auto';
    leave.before(grp); grp.append(lb, leave);
    $('#bingoClose').onclick = hideBingo;
    $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(true); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') { if ($('#modal').classList.contains('open')) closeModal(true); hideBingo(); } });

    // admin
    $('#btnStart').onclick = () => (S.timer ? stopDraw('pausado') : startDraw());
    $('#btnOne').onclick = () => { if (!S.timer) drawOnce(); };
    $('#btnReset').onclick = async () => {
      if (!(await confirmBox('Nova rodada?', 'Os números sorteados serão zerados. As cartelas de todos continuam as mesmas.', 'Nova rodada', 'primary'))) return;
      await stopDraw('parado');
      try { await api.resetRound(S.pass); $('#admBall').textContent = '🎄'; S.winners.clear(); await pushGame(); toast('🔄 Nova rodada iniciada'); }
      catch (e) { toast(esc(errMsg(e)), 'err'); }
    };
    $('#btnNewCards').onclick = async () => {
      if (!(await confirmBox('Gerar novas cartelas?', 'Todos os inscritos recebem uma cartela nova e começa uma nova rodada (bolas zeradas).', 'Gerar novas', 'primary'))) return;
      await stopDraw('parado');
      try { await api.newCards(S.pass); $('#admBall').textContent = '🎄'; S.winners.clear(); await pushGame(); api.broadcast('players'); await refreshPlayers(); toast('🔀 Novas cartelas geradas'); }
      catch (e) { toast(esc(errMsg(e)), 'err'); }
    };
    $('#btnClear').onclick = async () => {
      if (!(await confirmBox('Limpar inscritos?', 'Remove <b>TODOS</b> os jogadores e suas cartelas. Não dá para desfazer.', 'Remover todos'))) return;
      await stopDraw('parado');
      try { await api.clearPlayers(S.pass); $('#admBall').textContent = '🎄'; S.winners.clear(); await pushGame(); api.broadcast('players'); await refreshPlayers(); toast('🗑 Inscritos removidos'); }
      catch (e) { toast(esc(errMsg(e)), 'err'); }
    };
    $('#patternBtns').addEventListener('click', async e => {
      const b = e.target.closest('.pbtn'); if (!b || !S.pass) return;
      const key = b.dataset.key;
      if (S.game && S.game.pattern === key) return;
      try {
        await api.setPattern(S.pass, key);
        await pushGame();
        toast(`🎯 Valendo: <b>${PATTERNS[key].label}</b>`, 'gold');
        speak('Valendo: ' + PATTERNS[key].label);
        checkWinners();
      } catch (ex) { toast(esc(errMsg(ex)), 'err'); }
    });
    $('#pSearch').addEventListener('input', renderPlayers);
    $('#plist').addEventListener('click', async e => {
      const btn = e.target.closest('[data-act]'); if (!btn) return;
      const pid = btn.closest('.prow').dataset.pid;
      const p = S.players.find(x => String(x.pid) === pid);
      if (btn.dataset.act === 'view') viewCard(pid);
      if (btn.dataset.act === 'link' && p) shareLink(p);
      if (btn.dataset.act === 'del' && p) {
        if (!(await confirmBox('Remover cartela?', `Remover <b>${esc(p.name)}</b> (ID ${esc(p.pid)}) do bingo?`, 'Remover'))) return;
        try { await api.removePlayer(S.pass, p.pid); api.broadcast('players'); await refreshPlayers(); toast('Cartela removida'); }
        catch (ex) { toast(esc(errMsg(ex)), 'err'); }
      }
    });
    $('#tVoice').onchange = e => { S.voice = e.target.checked; local.set('bingoNatal.voice', S.voice ? '1' : '0'); };
    $('#tAuto').onchange = e => { S.autoPause = e.target.checked; local.set('bingoNatal.auto', S.autoPause ? '1' : '0'); };
    $$('.a-tabs button').forEach(b => {
      b.onclick = () => {
        document.body.dataset.atab = b.dataset.tab;
        $$('.a-tabs button').forEach(x => x.classList.toggle('on', x === b));
      };
    });
  }

  /* =================== neve =================== */
  function snow() {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const c = $('#snow'), ctx = c.getContext('2d');
    let w = 0, h = 0, dpr = 1, flakes = [];
    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = c.width = innerWidth * dpr; h = c.height = innerHeight * dpr;
      c.style.width = innerWidth + 'px'; c.style.height = innerHeight + 'px';
      const N = Math.min(130, Math.round(innerWidth / 11));
      flakes = Array.from({ length: N }, () => ({
        x: Math.random() * w, y: Math.random() * h,
        r: (Math.random() * 1.8 + 0.6) * dpr, s: (Math.random() * 0.6 + 0.3) * dpr,
        d: Math.random() * Math.PI * 2, a: Math.random() * 0.5 + 0.35,
      }));
    };
    resize(); addEventListener('resize', resize);
    const loop = () => {
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        f.d += 0.01; f.y += f.s; f.x += Math.sin(f.d) * 0.35 * dpr;
        if (f.y > h + 5) { f.y = -5; f.x = Math.random() * w; }
        ctx.globalAlpha = f.a; ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
      }
      requestAnimationFrame(loop);
    };
    loop();
  }

  /* =================== início =================== */
  async function init() {
    $('#eventName').textContent = CFG.EVENT_NAME || 'Festa de Natal';
    api = await pickApi();
    buildAdmin(); bind(); snow();
    const savedName = local.get(K_NAME); if (savedName) $('#regName').value = savedName;

    api.subscribe(onChange);
    await refreshGame();
    if (!S.game) applyGame({ id: 1, pattern: 'horizontal', status: 'parado', drawn: [], round: 1 });

    const u = linkSlug();
    const fromLink = u ? await openFromLink(u) : false;
    const pid = fromLink ? null : local.get(K_PID);
    if (pid) {
      try { const p = await api.getPlayer(pid); if (p) { S.me = p; setView('card'); renderMe(); } else local.del(K_PID); }
      catch (e) { netErr(e); }
    }
    const pass = u ? null : sess.get(K_PASS);
    if (pass) {
      try { if (await api.login(pass)) { S.pass = pass; await enterAdmin(); } else sess.del(K_PASS); } catch (e) { /* ignore */ }
    }
    refreshCount(); updateAdminBtn();

    setInterval(() => { S.tick++; paintMinis(); }, 1100);
    setInterval(() => {
      if (S.busy) return;
      refreshGame(); refreshMe(); refreshPlayers();
      if (view() === 'register') refreshCount();
    }, POLL_MS);

    const wake = () => { if (document.visibilityState === 'visible') { refreshGame(); refreshMe(); refreshPlayers(); } };
    document.addEventListener('visibilitychange', wake);
    addEventListener('focus', wake);
    addEventListener('online', wake);

    if (api.mode === 'local') {
      console.warn('[Bingo] Modo demonstração:', demoReason.replace(/<[^>]+>/g, ''));
      toast('🧪 <b>Modo demonstração</b>: ' + demoReason, 'err', 9000);
    } else {
      console.info('[Bingo] Conectado ao Supabase:', CFG.SUPABASE_URL);
    }
  }

  init();
})();
