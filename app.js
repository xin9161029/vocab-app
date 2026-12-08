'use strict';

/* ================= 常量 ================= */
const STORE_KEY = 'shici_vocab_v1';
const INTERVALS = [1, 1, 2, 4, 7, 15, 30, 60]; // 下标 = 记忆阶段
const MAX_STAGE = 7;
const MASTER_STAGE = 6;
const DEFAULT_SETTINGS = { newPerDay: 20, reviewPerDay: 60, mode: 'en2cn', studyBankId: 'all', voiceURI: '', passNeed: 2 };

// 每 10 个词一组，组内反复出现，直到每个词都答对 passNeed 次
const GROUP_SIZE = 10;

function passNeed() {
  const v = parseInt(db.settings.passNeed, 10);
  return v >= 1 && v <= 3 ? v : 2;
}

const CDN = {
  pdf: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
  pdfWorker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js',
  mammoth: 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js',
  tesseract: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.0/dist/tesseract.min.js',
};

const SAMPLE_WORDS = [
  ['abandon', 'v. 放弃；抛弃'],
  ['benefit', 'n. 益处；v. 有益于'],
  ['candidate', 'n. 候选人；申请人'],
  ['deliver', 'v. 递送；发表'],
  ['efficient', 'adj. 高效的'],
  ['fundamental', 'adj. 基本的；根本的'],
  ['generate', 'v. 产生；引起'],
  ['highlight', 'v. 强调；n. 最精彩的部分'],
  ['inevitable', 'adj. 不可避免的'],
  ['justify', 'v. 证明……正当'],
  ['maintain', 'v. 维持；保养'],
  ['negotiate', 'v. 谈判；协商'],
];

/* ================= 状态 ================= */
let db = loadDB();
let session = freshSession();
let currentView = 'study';
const phoneticTried = new Set();
let onlineAudio = null;

function freshSession() {
  return {
    started: false,
    cards: [],
    groups: [],
    groupIndex: 0,
    pending: [],
    pass: {},
    seen: {},
    revealed: false,
    summary: false,
    finished: false,
    lastKind: null,
    extra: false,
  };
}

/* ================= 工具 ================= */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function todayStr(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + n);
  return todayStr(dt);
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2600);
}

/* ================= 存储 ================= */
function loadDB() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      return {
        banks: Array.isArray(data.banks) ? data.banks : [],
        words: Array.isArray(data.words) ? data.words : [],
        settings: Object.assign({}, DEFAULT_SETTINGS, data.settings || {}),
        daily: data.daily && typeof data.daily === 'object' ? data.daily : {},
      };
    }
  } catch (e) {
    console.warn('读取本地数据失败', e);
  }
  return { banks: [], words: [], settings: { ...DEFAULT_SETTINGS }, daily: {} };
}

function saveDB() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(db));
  } catch (e) {
    toast('保存失败：浏览器本地存储空间不足');
  }
}

function ensureDaily(date) {
  if (!db.daily[date]) db.daily[date] = { newLearned: 0, reviewed: 0 };
  return db.daily[date];
}

function activeWords() {
  const selected = db.settings.studyBankId || 'all';
  if (selected !== 'all') return db.words.filter(w => w.bankId === selected);
  const enabled = new Set(db.banks.filter(b => b.enabled !== false).map(b => b.id));
  return db.words.filter(w => enabled.has(w.bankId));
}

/* ================= 视图切换 ================= */
function switchView(view) {
  currentView = view;
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === view));
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  refresh();
}

function refresh() {
  if (currentView === 'study') renderStudy();
  else if (currentView === 'banks') renderBanks();
  else if (currentView === 'stats') renderStats();
  else if (currentView === 'settings') renderSettings();
}

/* ================= 学习 ================= */
function renderPills() {
  const today = todayStr();
  const rec = db.daily[today] || { newLearned: 0, reviewed: 0 };
  const pool = activeWords();
  const due = pool.filter(w => w.stage > 0 && w.due <= today).length;
  const mastered = pool.filter(w => w.stage >= MASTER_STAGE).length;

  $('#studyPills').innerHTML = `
    <div class="pill"><span>待复习</span><b>${due}</b></div>
    <div class="pill"><span>今日新学</span><b>${rec.newLearned}<i>/${db.settings.newPerDay}</i></b></div>
    <div class="pill"><span>今日复习</span><b>${rec.reviewed}<i>/${db.settings.reviewPerDay || '∞'}</i></b></div>
    <div class="pill"><span>已掌握</span><b>${mastered}</b></div>`;
}

function renderStudy() {
  renderBankSelect();
  renderPills();

  const empty = $('#studyEmpty');
  const main = $('#studyMain');
  const summary = $('#groupSummary');
  const done = $('#studyDone');

  if (!db.words.length) {
    empty.classList.remove('hidden');
    main.classList.add('hidden');
    summary.classList.add('hidden');
    done.classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');

  if (!session.started) startSession(false);

  // 词库变动后剔除已删除的词
  if (session.pending.some(c => !db.words.some(w => w.id === c.id))) {
    session.pending = session.pending.filter(c => db.words.some(w => w.id === c.id));
  }
  if (!session.pending.length && !session.finished && !session.summary) session.summary = true;

  main.classList.toggle('hidden', session.finished || session.summary);
  summary.classList.toggle('hidden', session.finished || !session.summary);
  done.classList.toggle('hidden', !session.finished);

  if (session.finished) renderDone();
  else if (session.summary) renderSummary();
  else renderCard();
}

function buildCards(extra) {
  const today = todayStr();
  const rec = db.daily[today] || { newLearned: 0, reviewed: 0 };
  const pool = activeWords();

  const duePool = pool
    .filter(w => w.stage > 0 && w.due <= today)
    .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));

  let reviewCap = db.settings.reviewPerDay > 0
    ? Math.max(0, db.settings.reviewPerDay - rec.reviewed)
    : duePool.length;
  if (extra) reviewCap = duePool.length;

  const newPool = pool
    .filter(w => w.stage === 0)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  let newCap = db.settings.newPerDay > 0
    ? Math.max(0, db.settings.newPerDay - rec.newLearned)
    : 0;
  if (extra) newCap = 10;

  return [
    ...duePool.slice(0, reviewCap).map(w => ({ id: w.id, type: 'review' })),
    ...newPool.slice(0, newCap).map(w => ({ id: w.id, type: 'new' })),
  ];
}

function startSession(extra) {
  const cards = buildCards(extra);
  const groups = [];
  for (let i = 0; i < cards.length; i += GROUP_SIZE) {
    groups.push(cards.slice(i, i + GROUP_SIZE));
  }
  session = freshSession();
  session.started = true;
  session.extra = !!extra;
  session.cards = cards;
  session.groups = groups;
  session.finished = cards.length === 0;
  if (groups.length) session.pending = groups[0].map(c => ({ ...c }));
}

function resetFlip() {
  const el = $('#flashcard');
  el.classList.add('no-anim');
  el.classList.remove('revealed');
  void el.offsetWidth;
  el.classList.remove('no-anim');
}

function renderBankSelect() {
  const sel = $('#studyBank');
  if (!sel) return;
  const cur = db.settings.studyBankId || 'all';
  const valid = db.banks.some(b => b.id === cur);
  const value = valid ? cur : 'all';
  if (value !== cur) {
    db.settings.studyBankId = 'all';
    saveDB();
  }
  sel.innerHTML = '<option value="all">全部词库</option>' +
    db.banks.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
  sel.value = value;
  sel.disabled = db.banks.length === 0;
}

function formatMeaning(text) {
  return esc(text || '（暂无释义）').replace(
    /\s*·\s*(?=(?:词组|短语|例句|搭配|派生|近义|反义|同义)：)/g,
    '<br>'
  );
}

function renderCard() {
  const card = session.pending[0];
  const w = card && db.words.find(x => x.id === card.id);
  if (!w) {
    session.pending.shift();
    renderStudy();
    return;
  }
  const bank = db.banks.find(b => b.id === w.bankId);
  const en2cn = db.settings.mode === 'en2cn';
  const pass = session.pass[w.id] || 0;

  resetFlip();
  session.revealed = false;
  $('#ratingBar').classList.remove('hidden');
  $('#nextBar').classList.add('hidden');

  const badgeText = pass > 0
    ? `再巩固 ${pass}/${passNeed()}`
    : (card.type === 'new' ? '新词' : '复习');
  $('#cardBadge').textContent = badgeText;
  $('#cardBadge2').textContent = badgeText;
  $('#cardBank').textContent = bank ? bank.name : '';

  if (en2cn) {
    $('#fcFrontWord').textContent = w.word;
    $('#fcPhonetic').textContent = w.phonetic ? `/${w.phonetic}/` : '';
    $('#fcFrontWord').classList.remove('word-sm');
  } else {
    $('#fcFrontWord').textContent = w.meaning || '（暂无释义）';
    $('#fcPhonetic').textContent = '';
    $('#fcFrontWord').classList.add('word-sm');
  }

  $('#fcBackWord').textContent = w.word;
  $('#fcPhoneticBack').textContent = w.phonetic ? `/${w.phonetic}/` : '';
  $('#fcMeaning').innerHTML = formatMeaning(w.meaning);
  $('#fcMeta').textContent = w.reviewCount > 0
    ? `已复习 ${w.reviewCount} 次 · 错误 ${w.wrongCount || 0} 次 · 记忆阶段 ${w.stage}/${MAX_STAGE}`
    : '首次学习，先记住它';

  // 进度：本组已通过数 / 本组总数
  const group = session.groups[session.groupIndex] || [];
  const total = Math.max(1, group.length);
  const passed = group.filter(c => !session.pending.some(p => p.id === c.id)).length;
  $('#sessionInfo').textContent = `第 ${session.groupIndex + 1} 组 · 通过 ${passed}/${total}`;
  $('#sessionBar').style.width = (passed / total * 100) + '%';

  // 英文出现时自动发音
  if (en2cn) speak(w.word);

  // 词库缺少音标时联网补全，补全后正反面都会显示
  if (!w.phonetic) lookupPhonetic(w.word);
}

function renderSummary() {
  const group = session.groups[session.groupIndex] || [];
  const isLast = session.groupIndex >= session.groups.length - 1;

  $('#gsTitle').textContent = isLast
    ? `第 ${session.groupIndex + 1} 组通过 · 今日任务收尾`
    : `第 ${session.groupIndex + 1} 组通过啦`;
  $('#gsHint').textContent = `这 ${group.length} 个词整体再过一遍，点击单词可听发音`;

  $('#gsList').innerHTML = group.map(c => {
    const w = db.words.find(x => x.id === c.id);
    if (!w) return '';
    return `<div class="gs-item" data-speak="${esc(w.word)}">
      <span class="gs-word">${esc(w.word)}</span>
      <span class="gs-ph">${w.phonetic ? '/' + esc(w.phonetic) + '/' : ''}</span>
      <span class="gs-meaning">${esc(w.meaning || '（暂无释义）')}</span>
    </div>`;
  }).join('');

  const left = Math.max(0, Math.min(GROUP_SIZE, session.cards.length - (session.groupIndex + 1) * GROUP_SIZE));
  $('#btnNextGroup').textContent = isLast ? '完成今日学习' : `下一组（${left} 个词）`;
}

function renderDone() {
  const today = todayStr();
  const rec = db.daily[today] || { newLearned: 0, reviewed: 0 };
  const tomorrow = addDays(today, 1);
  const pool = activeWords();
  const dueTomorrow = pool.filter(w => w.stage > 0 && w.due <= tomorrow).length;
  const freshLeft = pool.filter(w => w.stage === 0).length;

  let title;
  if (session.cards.length === 0) {
    if (!pool.length) title = '当前词库还没有单词';
    else title = freshLeft > 0 ? '今天的任务已完成' : '今天没有需要学习的单词';
  } else {
    title = '今日学习完成';
  }

  $('#doneTitle').textContent = title;
  $('#doneSummary').textContent =
    `今日新学 ${rec.newLearned} 个，复习 ${rec.reviewed} 个；` +
    `明天前还有 ${dueTomorrow} 个待复习，词库里剩 ${freshLeft} 个新词。`;

  $('#btnExtra').textContent = '再来一组';
}

function rate(kind) {
  if (session.revealed || session.summary || session.finished) return;
  const card = session.pending[0];
  if (!card) return;
  const w = db.words.find(x => x.id === card.id);
  if (!w) return advanceCard();

  session.lastKind = kind;
  const today = todayStr();
  const rec = ensureDaily(today);
  const firstTime = !session.seen[w.id];
  let interval = 1;

  if (firstTime) {
    let nextStage = w.stage || 0;

    if (kind === 'good') {
      nextStage = w.stage === 0 ? 1 : Math.min(MAX_STAGE, w.stage + 1);
      interval = INTERVALS[nextStage];
    } else if (kind === 'hard') {
      nextStage = Math.max(1, w.stage || 0);
      interval = 1;
    } else {
      nextStage = 1;
      interval = 1;
    }

    w.stage = nextStage;
    w.due = addDays(today, interval);
    w.lastReviewed = today;
    w.reviewCount = (w.reviewCount || 0) + 1;
    if (kind === 'again') w.wrongCount = (w.wrongCount || 0) + 1;
    if (!w.learnedDate) w.learnedDate = today;

    if (card.type === 'new') rec.newLearned += 1;
    else rec.reviewed += 1;

    session.seen[w.id] = true;
    saveDB();
  } else if (kind === 'again') {
    // 组内重复出现时答错只累计错误次数，不改变复习计划
    w.wrongCount = (w.wrongCount || 0) + 1;
    saveDB();
  }

  // 评分后再翻转卡片，显示中文释义与词组
  session.revealed = true;
  $('#flashcard').classList.add('revealed');
  $('#ratingBar').classList.add('hidden');
  $('#nextBar').classList.remove('hidden');

  if (firstTime) {
    $('#fcMeta').textContent = kind === 'again'
      ? `还不熟 · 组内会再出现 · 阶段 ${w.stage}/${MAX_STAGE}`
      : `下次复习：${interval} 天后 · 阶段 ${w.stage}/${MAX_STAGE} · 本组需通过 ${passNeed()} 次`;
  } else if (kind === 'good') {
    const done = (session.pass[w.id] || 0) + 1;
    const left = Math.max(0, passNeed() - done);
    $('#fcMeta').textContent = `本组第 ${done} 次答对` + (left ? ` · 还需 ${left} 次` : ' · 本词通过');
  } else {
    $('#fcMeta').textContent = '还不熟 · 稍后在本组里再出现';
  }

  if (db.settings.mode !== 'en2cn') speak(w.word);
}

function advanceCard() {
  if (session.finished || session.summary) return;
  const card = session.pending.shift();
  if (!card) {
    session.summary = true;
    renderStudy();
    return;
  }
  const kind = session.lastKind;
  const need = passNeed();

  if (kind === 'good') {
    session.pass[card.id] = (session.pass[card.id] || 0) + 1;
    // 未达到通过次数：重新排到本组末尾
    if (session.pass[card.id] < need) session.pending.push(card);
  } else if (kind === 'hard') {
    session.pending.push(card);
  } else if (kind === 'again') {
    session.pass[card.id] = 0;
    session.pending.push(card);
  }
  // 跳过：不重新排队

  session.lastKind = null;
  session.revealed = false;
  if (!session.pending.length) session.summary = true;
  renderStudy();
}

/* ================= 词库 ================= */
function renderBanks() {
  const list = $('#bankList');
  if (!db.banks.length) {
    list.innerHTML = '<div class="panel empty"><p>还没有词库，先上传一个文件吧。</p></div>';
  } else {
    list.innerHTML = db.banks.map(b => {
      const ws = db.words.filter(w => w.bankId === b.id);
      const learned = ws.filter(w => w.stage > 0).length;
      const pct = ws.length ? Math.round(learned / ws.length * 100) : 0;
      return `
        <div class="bank-card">
          <div class="bank-head">
            <div class="bank-name">${esc(b.name)}</div>
            <label class="switch" title="是否参与学习">
              <input type="checkbox" data-toggle="${b.id}" ${b.enabled !== false ? 'checked' : ''}>
              <span></span>
            </label>
          </div>
          <div class="bank-meta">${ws.length} 个词 · 已学 ${learned} · 掌握度 ${pct}%</div>
          <div class="bar thin"><i style="width:${pct}%"></i></div>
          <div class="bank-actions"><button type="button" class="link danger" data-delbank="${b.id}">删除词库</button></div>
        </div>`;
    }).join('');
  }

  const sel = $('#manualBank');
  const old = sel.value;
  sel.innerHTML = db.banks.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')
    + '<option value="__new">+ 新建词库</option>';
  if (old && (db.banks.some(b => b.id === old) || old === '__new')) sel.value = old;
}

function addSample() {
  let bank = db.banks.find(b => b.name === '示例词库');
  if (!bank) {
    bank = { id: uid(), name: '示例词库', enabled: true, createdAt: Date.now() };
    db.banks.push(bank);
  }
  let added = 0;
  SAMPLE_WORDS.forEach(([word, meaning], i) => {
    if (db.words.some(w => w.bankId === bank.id && w.word.toLowerCase() === word.toLowerCase())) return;
    db.words.push(makeWord(bank.id, word, meaning, '', Date.now() + i));
    added += 1;
  });
  saveDB();
  session = freshSession();
  toast(added ? `已载入 ${added} 个示例单词` : '示例词库已存在');
  switchView('study');
}

function makeWord(bankId, word, meaning, phonetic, createdAt) {
  return {
    id: uid(),
    bankId,
    word,
    meaning,
    phonetic: phonetic || '',
    stage: 0,
    due: todayStr(),
    learnedDate: '',
    lastReviewed: '',
    reviewCount: 0,
    wrongCount: 0,
    createdAt: createdAt || Date.now(),
  };
}

/* ================= 统计 ================= */
function renderStats() {
  const today = todayStr();
  const pool = activeWords();
  const all = db.words;
  const rec = db.daily[today] || { newLearned: 0, reviewed: 0 };

  const learned = all.filter(w => w.stage > 0).length;
  const mastered = all.filter(w => w.stage >= MASTER_STAGE).length;
  const due = pool.filter(w => w.stage > 0 && w.due <= today).length;

  let streak = 0;
  let cursor = today;
  for (let i = 0; i < 365; i++) {
    const r = db.daily[cursor];
    if (r && r.newLearned + r.reviewed > 0) {
      streak += 1;
      cursor = addDays(cursor, -1);
    } else break;
  }

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(today, i);
    const count = pool.filter(w => w.stage > 0 && (i === 0 ? w.due <= d : w.due === d)).length;
    days.push({ d, count, label: i === 0 ? '今天' : d.slice(5) });
  }
  const max = Math.max(1, ...days.map(x => x.count));

  const logs = Object.keys(db.daily)
    .filter(d => db.daily[d].newLearned + db.daily[d].reviewed > 0)
    .sort((a, b) => (a < b ? 1 : -1))
    .slice(0, 7);

  $('#statsBody').innerHTML = `
    <div class="stat-grid">
      <div class="stat-card"><span>累计词条</span><b>${all.length}</b></div>
      <div class="stat-card"><span>已学单词</span><b>${learned}</b></div>
      <div class="stat-card"><span>已掌握</span><b>${mastered}</b></div>
      <div class="stat-card"><span>待复习</span><b>${due}</b></div>
      <div class="stat-card"><span>今日新学</span><b>${rec.newLearned}</b></div>
      <div class="stat-card"><span>连续学习</span><b>${streak}<i>天</i></b></div>
    </div>

    <div class="panel">
      <h2>未来 7 天复习量</h2>
      <div class="chart">
        ${days.map(x => `
          <div class="chart-col">
            <div class="chart-val">${x.count}</div>
            <div class="chart-bar-wrap">
              <div class="chart-bar" style="height:${x.count ? Math.max(8, x.count / max * 100) : 2}%"></div>
            </div>
            <div class="chart-label">${x.label}</div>
          </div>`).join('')}
      </div>
    </div>

    <div class="panel">
      <h2>最近记录</h2>
      ${logs.length
        ? `<div class="log-list">${logs.map(d => `
            <div class="log-row">
              <span>${d}</span>
              <span>新学 ${db.daily[d].newLearned}</span>
              <span>复习 ${db.daily[d].reviewed}</span>
            </div>`).join('')}</div>`
        : '<p class="hint">还没有学习记录。</p>'}
    </div>`;
}

/* ================= 设置 ================= */
function populateVoiceOptions() {
  const sel = $('#setVoice');
  if (!sel || !('speechSynthesis' in window)) return;
  const current = db.settings.voiceURI || '';
  const seen = new Set();
  const voices = window.speechSynthesis.getVoices().filter(v => {
    if (!/^en/i.test(v.lang)) return false;
    const key = `${v.name}|${v.lang}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  sel.innerHTML = '<option value="">默认（优先系统英文语音）</option>' +
    '<option value="online-us">在线发音 · 美音</option>' +
    '<option value="online-uk">在线发音 · 英音</option>' +
    voices.map(v => `<option value="${esc(v.voiceURI)}">${esc(v.name)} · ${esc(v.lang)}</option>`).join('');

  if (current === 'online-us' || current === 'online-uk') {
    sel.value = current;
  } else if (voices.some(v => v.voiceURI === current)) {
    sel.value = current;
  } else if (current) {
    db.settings.voiceURI = '';
    saveDB();
    sel.value = '';
  }
}

function renderSettings() {
  const setVal = (sel, val) => {
    const el = $(sel);
    if (document.activeElement !== el) el.value = val;
  };
  setVal('#setNew', db.settings.newPerDay);
  setVal('#setReview', db.settings.reviewPerDay);
  setVal('#setMode', db.settings.mode);
  setVal('#setPass', passNeed());
  populateVoiceOptions();
}

function bindSettings() {
  $('#setNew').addEventListener('change', e => {
    const v = Math.max(0, Math.min(300, parseInt(e.target.value, 10) || 0));
    db.settings.newPerDay = v;
    e.target.value = v;
    saveDB();
    session = freshSession();
    toast('已保存每日新学词数');
  });

  $('#setReview').addEventListener('change', e => {
    const v = Math.max(0, Math.min(2000, parseInt(e.target.value, 10) || 0));
    db.settings.reviewPerDay = v;
    e.target.value = v;
    saveDB();
    session = freshSession();
    toast('已保存每日复习上限');
  });

  $('#setMode').addEventListener('change', e => {
    db.settings.mode = e.target.value;
    saveDB();
    session = freshSession();
    toast('卡片方向已切换');
  });

  $('#setPass').addEventListener('change', e => {
    const v = Math.min(3, Math.max(1, parseInt(e.target.value, 10) || 2));
    db.settings.passNeed = v;
    e.target.value = v;
    saveDB();
    session = freshSession();
    toast(`组内通过次数：${v} 次`);
  });

  $('#setVoice').addEventListener('change', e => {
    db.settings.voiceURI = e.target.value;
    saveDB();
    speak('vocabulary');
    toast(e.target.value ? '已切换发音音色' : '已恢复默认音色');
  });

  if ('speechSynthesis' in window) {
    window.speechSynthesis.addEventListener('voiceschanged', populateVoiceOptions);
  }
}

/* ================= 导入 ================= */
function openImport(text, name) {
  const entries = parseLines(text);
  $('#importName').value = name || '我的词库';
  $('#importText').value = entries.map(e => `${e.word}\t${e.meaning}`).join('\n');
  updatePreviewCount();
  $('#importModal').classList.remove('hidden');
  setTimeout(() => $('#importName').focus(), 50);
}

function closeImport() {
  $('#importModal').classList.add('hidden');
}

function updatePreviewCount() {
  $('#previewCount').textContent = parseLines($('#importText').value).length;
}

function doImport() {
  const entries = parseLines($('#importText').value);
  if (!entries.length) {
    toast('没有识别到有效词条，请检查格式');
    return;
  }
  const name = ($('#importName').value || '我的词库').trim() || '我的词库';

  let bank = db.banks.find(b => b.name === name);
  if (!bank) {
    bank = { id: uid(), name, enabled: true, createdAt: Date.now() };
    db.banks.push(bank);
  }

  const existing = new Set(
    db.words.filter(w => w.bankId === bank.id).map(w => w.word.toLowerCase())
  );

  let added = 0;
  const base = Date.now();
  entries.forEach((e, i) => {
    const key = e.word.toLowerCase();
    if (existing.has(key)) return;
    existing.add(key);
    db.words.push(makeWord(bank.id, e.word, e.meaning, e.phonetic, base + i));
    added += 1;
  });

  saveDB();
  closeImport();
  session = freshSession();

  if (!added) {
    toast('这些单词都已经在词库里了');
  } else {
    const skipped = entries.length - added;
    toast(`已导入 ${added} 个单词${skipped ? `，跳过 ${skipped} 个重复` : ''}`);
  }
  switchView('banks');
}

/* ================= 文本解析 ================= */
function parseLines(text) {
  const out = [];
  const seen = new Set();
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');

  for (let raw of lines) {
    let line = raw.replace(/\u00a0/g, ' ').trim();
    if (!line) continue;

    line = line.replace(/^(?:\d{1,3}[.、)）]|[-•·*])\s+/, '').trim();
    if (!line) continue;
    if (/^[=\-_*#~]{3,}$/.test(line)) continue;

    // 词组、例句等补充信息，并入上一条释义
    const extra = line.match(/^(词组|短语|例句|搭配|派生|近义|反义|同义)\s*[：:]\s*(.+)$/);
    if (extra && out.length) {
      const prev = out[out.length - 1];
      const add = `${extra[1]}：${extra[2].trim()}`;
      prev.meaning = prev.meaning ? `${prev.meaning} · ${add}` : add;
      continue;
    }

    let word = '';
    let meaning = '';
    let phonetic = '';

    if (line.includes('\t')) {
      const i = line.indexOf('\t');
      word = line.slice(0, i).trim();
      meaning = line.slice(i + 1).trim();
    } else {
      // 词性紧跟释义（PDF 常见：prosperous adj.繁荣的）
      const posMatch = line.match(
        /^([A-Za-z][A-Za-z'’\-\. ]{0,44}?)\s+(n|v|vt|vi|adj|adv|prep|conj|pron|num|art|abbr|aux)\.\s*(.+)$/i
      );
      if (posMatch) {
        word = posMatch[1].trim();
        meaning = `${posMatch[2].toLowerCase()}. ${posMatch[3].trim()}`;
      } else {
        const rules = [
          /^([A-Za-z][A-Za-z0-9'’\-\. ]{0,48}?)\s{2,}(.+)$/,
          /^([A-Za-z][A-Za-z0-9'’\-\. ]{0,48}?)\s*[-–—:：|]\s*(.+)$/,
          /^([A-Za-z][A-Za-z0-9'’\-\. ]{0,48}?)\s*[,，;；]\s*(.+)$/,
          /^([A-Za-z][A-Za-z0-9'’\-\. ]{0,48}?)\s+([^A-Za-z0-9\s].*)$/,
          // 单词与中文释义直接粘连（PDF / OCR 常见：prosperous繁荣的）
          /^([A-Za-z][A-Za-z'’\-\. ]{0,44}?)([^\x00-\x7F].*)$/,
        ];
        for (const re of rules) {
          const m = line.match(re);
          if (m) {
            word = m[1].trim();
            meaning = m[2].trim();
            break;
          }
        }
      }
      if (!word) {
        if (/^[A-Za-z][A-Za-z0-9'’\-\. ]*$/.test(line)) {
          word = line;
          meaning = '';
        } else {
          continue;
        }
      }
    }

    word = word.replace(/^["'“”‘’(（\[【]+/, '').replace(/["'“”‘’\)）\]】]+$/, '').trim();
    if (!word || !/[A-Za-z]/.test(word) || word.length > 60) continue;

    const pm = word.match(/^(.*?)\s*[/\[]([^/\]]{1,40})[/\]]$/);
    if (pm && /[A-Za-z]/.test(pm[1])) {
      word = pm[1].trim();
      phonetic = pm[2].trim();
    }

    // 词性被粘进单词且没有释义（OCR 常见：linguistic adj.）
    if (!meaning) {
      const tm = word.match(
        /^(.*[A-Za-z])\s+(n|v|vt|vi|adj|adv|prep|conj|pron|num|abbr|aux|int)\.?$/i
      );
      if (tm && !/^(n|v|vt|vi|adj|adv|prep|conj|pron|num|abbr|aux|int)$/i.test(tm[1].trim())) {
        word = tm[1].trim();
        meaning = `${tm[2].toLowerCase()}.`;
      }
    }

    meaning = meaning.replace(/\s+/g, ' ').trim();

    // 释义开头的音标（如 /ˈæpl/ 或 [ˈæpl]）单独提取
    const mm = meaning.match(/^[/\[]([^/\]]{1,40})[/\]]\s*(.*)$/);
    if (mm) {
      if (!phonetic) phonetic = mm[1].trim();
      meaning = mm[2].trim();
    }

    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ word, meaning, phonetic });
  }

  return out;
}

/* ================= 文件解析 ================= */
async function loadScript(url) {
  if (loadScript._cache && loadScript._cache[url]) return loadScript._cache[url];
  loadScript._cache = loadScript._cache || {};
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = () => resolve();
    s.onerror = () => {
      delete loadScript._cache[url];
      reject(new Error('解析组件加载失败，请检查网络后重试'));
    };
    document.head.appendChild(s);
  });
  loadScript._cache[url] = p;
  return p;
}

async function extractPdf(file, onMsg) {
  await loadScript(CDN.pdf);
  const pdfjsLib = window.pdfjsLib;
  if (!pdfjsLib) throw new Error('PDF 组件加载失败');
  pdfjsLib.GlobalWorkerOptions.workerSrc = CDN.pdfWorker;

  const buf = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
  let out = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    onMsg && onMsg(`解析 PDF：第 ${p} / ${pdf.numPages} 页`);
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();

    const lines = [];
    let cur = null;
    for (const item of tc.items) {
      if (typeof item.str !== 'string') continue;
      const y = item.transform[5];
      if (!cur || Math.abs(cur.y - y) > 3) {
        cur = { y, parts: [item.str] };
        lines.push(cur);
      } else {
        cur.parts.push(item.str);
      }
      if (item.hasEOL) cur = null;
    }

    for (const l of lines) {
      const txt = l.parts.join('').replace(/\s+/g, ' ').trim();
      if (txt) out.push(txt);
    }
  }

  return out.join('\n');
}

async function extractDocx(file) {
  await loadScript(CDN.mammoth);
  if (!window.mammoth) throw new Error('Word 组件加载失败');
  const buf = await file.arrayBuffer();
  const res = await window.mammoth.extractRawText({ arrayBuffer: buf });
  return res.value || '';
}

async function extractImage(file, onMsg) {
  onMsg && onMsg('加载文字识别组件…');
  await loadScript(CDN.tesseract);
  if (!window.Tesseract) throw new Error('文字识别组件加载失败');

  onMsg && onMsg('初始化识别引擎（首次较慢，请稍候）…');
  const worker = await window.Tesseract.createWorker('chi_sim+eng', 1, {
    logger: m => {
      if (m && m.status) {
        const pct = m.progress ? ` ${Math.round(m.progress * 100)}%` : '';
        onMsg && onMsg(`识别中：${m.status}${pct}`);
      }
    },
  });

  try {
    const { data } = await worker.recognize(file);
    return (data && data.text) || '';
  } finally {
    worker.terminate().catch(() => {});
  }
}

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  showOverlay('读取文件中…');
  let text = '';
  let baseName = '';

  try {
    for (const f of files) {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (!baseName) baseName = f.name.replace(/\.[^.]+$/, '');
      if (['txt', 'csv', 'md', 'text'].includes(ext)) {
        text += (await f.text()) + '\n';
      } else if (ext === 'pdf') {
        text += (await extractPdf(f, m => setOverlay(m))) + '\n';
      } else if (ext === 'docx') {
        setOverlay('解析 Word 文档…');
        text += (await extractDocx(f)) + '\n';
      } else if (ext === 'doc') {
        throw new Error('不支持旧版 .doc，请在 Word 中另存为 .docx 后再上传');
      } else if (['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'].includes(ext)) {
        text += (await extractImage(f, m => setOverlay(m))) + '\n';
      } else {
        throw new Error('不支持的文件类型：.' + ext);
      }
    }
  } catch (err) {
    hideOverlay();
    toast(err.message || '文件解析失败');
    return;
  }

  hideOverlay();
  const entries = parseLines(text);
  if (!entries.length) {
    toast('没有从文件中识别到单词，可以改用“粘贴文本”手动导入');
    return;
  }
  openImport(text, baseName || '我的词库');
}

function showOverlay(msg) {
  $('#overlayText').textContent = msg || '处理中…';
  $('#overlay').classList.remove('hidden');
}
function setOverlay(msg) {
  $('#overlayText').textContent = msg || '处理中…';
}
function hideOverlay() {
  $('#overlay').classList.add('hidden');
}

/* ================= 朗读 ================= */
function playOnline(text, type) {
  try {
    if (onlineAudio) {
      onlineAudio.pause();
      onlineAudio = null;
    }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    onlineAudio = new Audio(
      'https://dict.youdao.com/dictvoice?type=' + type + '&audio=' + encodeURIComponent(text)
    );
    onlineAudio.play().catch(() => {});
  } catch (e) {
    /* 忽略 */
  }
}

function speak(text) {
  if (!text) return;
  const pref = db.settings.voiceURI || '';

  // 手动选择了在线发音
  if (pref === 'online-us' || pref === 'online-uk') {
    playOnline(text, pref === 'online-uk' ? 1 : 2);
    return;
  }

  if (!('speechSynthesis' in window)) {
    playOnline(text, 2);
    return;
  }

  const voices = window.speechSynthesis.getVoices();
  const picked = pref && voices.find(v => v.voiceURI === pref);
  if (!picked && !voices.some(v => /^en/i.test(v.lang))) {
    // 系统没有英文语音时，自动改用在线美音
    playOnline(text, 2);
    return;
  }

  try {
    window.speechSynthesis.cancel();
    if (onlineAudio) {
      onlineAudio.pause();
      onlineAudio = null;
    }
    const u = new SpeechSynthesisUtterance(text);
    const use = picked || voices.find(v => /^en/i.test(v.lang));
    if (use) {
      u.voice = use;
      u.lang = use.lang;
    } else {
      u.lang = 'en-US';
    }
    u.rate = 0.9;
    window.speechSynthesis.speak(u);
  } catch (e) {
    /* 忽略 */
  }
}

/* ================= 音标 ================= */
async function lookupPhonetic(word) {
  if (!word || /\s/.test(word)) return; // 短语不做在线查询
  const key = word.toLowerCase();
  if (phoneticTried.has(key)) return;
  phoneticTried.add(key);

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(
      'https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(key),
      { signal: ctrl.signal }
    ).finally(() => clearTimeout(timer));
    if (!res.ok) return;

    const data = await res.json();
    const entry = Array.isArray(data) ? data[0] : null;
    if (!entry) return;

    let ph = entry.phonetic || '';
    if (!ph && Array.isArray(entry.phonetics)) {
      const hit = entry.phonetics.find(p => p && p.text);
      ph = hit ? hit.text : '';
    }
    ph = String(ph).replace(/^\/|\/$/g, '').trim();
    if (!ph) return;

    const target = db.words.find(x => x.word.toLowerCase() === key);
    if (!target || target.phonetic) return;
    target.phonetic = ph;
    saveDB();

    // 正在显示这个词时同步刷新正反面
    const card = session.pending[0];
    const cur = card && db.words.find(x => x.id === card.id);
    if (cur && cur.id === target.id) {
      $('#fcPhoneticBack').textContent = `/${ph}/`;
      if (db.settings.mode === 'en2cn') $('#fcPhonetic').textContent = `/${ph}/`;
    }
  } catch (e) {
    /* 无网络或接口不可用时静默跳过 */
  }
}

/* ================= 事件绑定 ================= */
function init() {
  $$('.tab').forEach(t => t.addEventListener('click', () => switchView(t.dataset.view)));

  $$('[data-goto]').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.goto));
  });

  // 学习
  $('#flashcard').addEventListener('click', () => {
    if (session.revealed) advanceCard();
  });
  $$('#ratingBar .rate').forEach(btn => {
    btn.addEventListener('click', () => rate(btn.dataset.rate));
  });
  $('#btnNext').addEventListener('click', () => advanceCard());
  $('#studyBank').addEventListener('change', e => {
    db.settings.studyBankId = e.target.value;
    saveDB();
    session = freshSession();
    renderStudy();
  });
  $('#btnSpeak').addEventListener('click', e => {
    e.stopPropagation();
    const card = session.pending[0];
    const w = card && db.words.find(x => x.id === card.id);
    if (w) speak(w.word);
  });
  $('#btnSkip').addEventListener('click', () => {
    if (session.finished || session.summary || session.revealed) return;
    advanceCard();
  });
  $('#btnNextGroup').addEventListener('click', () => {
    if (session.groupIndex >= session.groups.length - 1) {
      session.finished = true;
      session.summary = false;
    } else {
      session.groupIndex += 1;
      const group = session.groups[session.groupIndex];
      session.pending = group.map(c => ({ ...c }));
      session.pass = {};
      session.revealed = false;
      session.summary = false;
      session.lastKind = null;
    }
    renderStudy();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('#gsList').addEventListener('click', e => {
    const row = e.target.closest('[data-speak]');
    if (row) speak(row.dataset.speak);
  });
  $('#btnExtra').addEventListener('click', () => {
    startSession(true);
    renderStudy();
  });
  $('#btnToStats').addEventListener('click', () => switchView('stats'));
  $('#btnSample').addEventListener('click', addSample);

  // 上传
  const zone = $('#uploadZone');
  const fileInput = $('#fileInput');
  $('#btnPick').addEventListener('click', e => {
    e.stopPropagation();
    fileInput.click();
  });
  zone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    handleFiles(fileInput.files);
    fileInput.value = '';
  });
  ['dragenter', 'dragover'].forEach(evt => {
    zone.addEventListener(evt, e => {
      e.preventDefault();
      zone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach(evt => {
    zone.addEventListener(evt, e => {
      e.preventDefault();
      zone.classList.remove('dragover');
    });
  });
  zone.addEventListener('drop', e => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      handleFiles(e.dataTransfer.files);
    }
  });

  $('#btnPaste').addEventListener('click', e => {
    e.stopPropagation();
    openImport('', '我的词库');
  });

  // 词库列表
  $('#bankList').addEventListener('click', e => {
    const delBtn = e.target.closest('[data-delbank]');
    if (delBtn) {
      const bank = db.banks.find(b => b.id === delBtn.dataset.delbank);
      if (!bank) return;
      const count = db.words.filter(w => w.bankId === bank.id).length;
      if (!confirm(`确定删除词库「${bank.name}」及其中的 ${count} 个单词吗？`)) return;
      db.banks = db.banks.filter(b => b.id !== bank.id);
      db.words = db.words.filter(w => w.bankId !== bank.id);
      if (db.settings.studyBankId === bank.id) db.settings.studyBankId = 'all';
      saveDB();
      session = freshSession();
      renderBanks();
      toast('词库已删除');
      return;
    }
    const toggle = e.target.closest('[data-toggle]');
    if (toggle) {
      const bank = db.banks.find(b => b.id === toggle.dataset.toggle);
      if (bank) {
        bank.enabled = toggle.checked;
        saveDB();
        session = freshSession();
      }
    }
  });

  // 手动添加
  $('#btnManual').addEventListener('click', () => {
    $('#manualForm').classList.toggle('hidden');
    if (db.banks.length) $('#manualWord').focus();
  });
  $('#btnManualAdd').addEventListener('click', () => {
    const word = $('#manualWord').value.trim();
    const meaning = $('#manualMeaning').value.trim();
    if (!word) return toast('请先填写单词');
    if (!/[A-Za-z]/.test(word)) return toast('单词需要包含英文字母');

    let bankId = $('#manualBank').value;
    if (!bankId || bankId === '__new' || !db.banks.some(b => b.id === bankId)) {
      let name = '手动词库';
      let i = 1;
      while (db.banks.some(b => b.name === name)) {
        i += 1;
        name = '手动词库 ' + i;
      }
      const bank = { id: uid(), name, enabled: true, createdAt: Date.now() };
      db.banks.push(bank);
      bankId = bank.id;
    }
    if (db.words.some(w => w.bankId === bankId && w.word.toLowerCase() === word.toLowerCase())) {
      return toast('这个词已经在词库里了');
    }
    db.words.push(makeWord(bankId, word, meaning, '', Date.now()));
    saveDB();
    session = freshSession();
    $('#manualWord').value = '';
    $('#manualMeaning').value = '';
    renderBanks();
    toast('已添加');
  });

  // 设置
  bindSettings();

  // 备份
  $('#btnExport').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `拾词备份-${todayStr()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });

  $('#btnImportJson').addEventListener('click', () => $('#jsonInput').click());
  $('#jsonInput').addEventListener('change', async () => {
    const file = $('#jsonInput').files[0];
    $('#jsonInput').value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!data || !Array.isArray(data.words) || !Array.isArray(data.banks)) {
        throw new Error('备份文件格式不正确');
      }
      if (!confirm('导入备份会覆盖当前所有数据，确定继续吗？')) return;
      db = {
        banks: data.banks,
        words: data.words,
        settings: Object.assign({}, DEFAULT_SETTINGS, data.settings || {}),
        daily: data.daily && typeof data.daily === 'object' ? data.daily : {},
      };
      saveDB();
      session = freshSession();
      refresh();
      toast('备份已导入');
    } catch (err) {
      toast(err.message || '导入失败');
    }
  });

  $('#btnReset').addEventListener('click', () => {
    if (!confirm('确定清空所有词库、学习记录和设置吗？此操作不可恢复。')) return;
    db = { banks: [], words: [], settings: { ...DEFAULT_SETTINGS }, daily: {} };
    saveDB();
    session = freshSession();
    refresh();
    toast('数据已清空');
  });

  // 导入弹窗
  $('#btnCancelImport').addEventListener('click', closeImport);
  $('#btnDoImport').addEventListener('click', doImport);
  $('#importText').addEventListener('input', updatePreviewCount);
  $('#importModal').addEventListener('click', e => {
    if (e.target === $('#importModal')) closeImport();
  });

  // 键盘
  document.addEventListener('keydown', e => {
    if (!$('#importModal').classList.contains('hidden')) {
      if (e.key === 'Escape') closeImport();
      return;
    }
    if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (currentView !== 'study' || session.finished || session.summary || !session.pending.length) return;
    if (e.code === 'Space' || e.key === 'Enter') {
      e.preventDefault();
      if (session.revealed) advanceCard();
    } else if (!session.revealed) {
      if (e.key === '1') rate('again');
      else if (e.key === '2') rate('hard');
      else if (e.key === '3') rate('good');
    }
  });

  refresh();
}

init();
