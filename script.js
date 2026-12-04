'use strict';

/* ==========================================================================
   妇科学刷题 —— 目录 / 题库加载 / 刷题 / 记忆调度
   纯原生 JavaScript，无依赖。
   ========================================================================== */

(function () {
  const STORAGE_KEY = 'quiz_state_v1';
  const RECITE_KEY = 'quiz_recite_v1';
  const STAGE_INTERVALS = [0, 1, 3, 7, 15, 30]; // 天，按 stage 映射
  const MAX_STAGE = 5;
  const MASTER_STREAK = 3;
  const REVIEW_TARGET = 3; // 当天错题至少复习 3 遍
  const MAX_BOOKMARKS = 2000; // 收藏上限，防止 localStorage 写爆
  const DAY_MS = 24 * 60 * 60 * 1000;
  const QUESTION_TYPES = ['选择题', '填空题', '判断题', '简答题', '名词解释', '计算题', '其他'];

  // 全库任务清零时展示的短句；按日期取，同一天固定同一句，不联网
  const CHEER_LINES = [
    '你不是在记住答案，你是在把陌生一点点变成熟悉。',
    '记忆不怕慢，怕的是停；今天你又往前挪了一寸。',
    '所谓掌握，不过是把「想不起来」练成了「想得起来」。',
    '每一次复习，都是未来的你在向现在借力。',
    '学习不是把答案搬进脑子，而是把问题留在心里。',
    '今天做完的题会忘，但今天坐下来的习惯不会。',
    '知识像路，走第二遍的时候才真正属于你。',
    '你不是在重复，你是在把偶然变成必然。',
    '难点不会消失，但你会一次比一次更靠近它。',
    '把不会的题留下来，是比做对更勇敢的事。',
    '今天的清空，是明天从容的底气。',
    '记忆需要时间发酵，你只需要每天来搅一搅。',
    '真正的进步，常常发生在你想停下之后的那一题。',
    '复习不是怀疑自己，是给记忆再加一道梁。',
    '你今天的耐心，会在考场上替你说话。',
    '题是做不完的，但今天这一轮，你完整地做完了。',
    '别急着变强，先让自己每天都出现。',
    '遗忘是常态，对抗它的每一次，都算数。',
    '把复杂拆成章节，把章节拆成今天。',
    '走得慢的人，往往记得最牢。',
    '你不是在刷题，你是在给未来的自己写信。',
    '今天没有奇迹，只有一页一页翻过去的声音。',
    '会的题让你安心，不会的题让你成长。',
    '完成一天，就是完成了一小段自己。'
  ];

  const viewEl = document.getElementById('view');
  const dockEl = document.getElementById('dock');
  const toastEl = document.getElementById('toast');
  if (!viewEl || !dockEl) return;

  const cache = {
    index: null,
    subjects: new Map(),
    failures: new Map(),
    idOwners: new Map(),
  };

  let state = loadState();
  let quiz = null;
  let stageEl = null;
  let renderToken = 0;
  let toastTimer = 0;

  /* ====================== 通用工具 ====================== */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function pad(value, length) {
    let text = String(value);
    while (text.length < (length || 2)) text = '0' + text;
    return text;
  }

  function pct(part, total) {
    return total > 0 ? Math.round((part * 100) / total) : 0;
  }

  function startOfDay(ts) {
    const date = new Date(ts);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  function startOfTomorrow(ts) {
    const date = new Date(ts);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() + 1);
    return date.getTime();
  }

  function formatDay(ts) {
    const date = new Date(ts);
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function dayKey(ts) {
    return formatDay(ts);
  }

  // 按本地日期固定取一句：同一天刷新不变，换一天换一句
  function dailyCheerLine(ts) {
    const day = Math.floor(startOfDay(ts == null ? Date.now() : ts) / DAY_MS);
    const index = ((day % CHEER_LINES.length) + CHEER_LINES.length) % CHEER_LINES.length;
    return CHEER_LINES[index];
  }

  // 一个范围的今日状态：有未做题/到期复习 = pending；今日已清空 = done；无任务且今天没做 = idle
  function dailyStatus(stats) {
    if (!stats || stats.fresh > 0 || stats.due > 0) return 'pending';
    return stats.answeredToday > 0 ? 'done' : 'idle';
  }

  function effectiveReviews(record) {
    if (!record || !record.inWrongQueue) return 0;
    if (record.reviewDate !== dayKey(Date.now())) return 0;
    return Math.min(REVIEW_TARGET, Math.max(0, Number(record.reviewsToday) || 0));
  }

  function ensureReviewDay(record, now) {
    const today = dayKey(now);
    if (record.inWrongQueue && record.reviewDate !== today) {
      record.reviewDate = today;
      record.reviewsToday = 0;
    }
    return today;
  }

  function reviewHint(ts) {
    if (!ts) return '明天';
    const days = Math.round((startOfDay(ts) - startOfDay(Date.now())) / DAY_MS);
    if (days <= 0) return '今天稍后';
    if (days === 1) return '明天（' + formatDay(ts) + '）';
    return days + ' 天后（' + formatDay(ts) + '）';
  }

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toastEl.hidden = true;
    }, 2600);
  }

  // 背题模式只是本机浏览偏好，单独存一个键，不进学习进度备份
  function reciteEnabled() {
    try {
      return window.localStorage.getItem(RECITE_KEY) === '1';
    } catch (err) {
      return false;
    }
  }

  function setReciteEnabled(on) {
    try {
      if (on) window.localStorage.setItem(RECITE_KEY, '1');
      else window.localStorage.removeItem(RECITE_KEY);
      return true;
    } catch (err) {
      showToast('无法保存背题模式设置');
      return false;
    }
  }

  function formatAnswer(answer) {
    return String(answer == null ? '' : answer).split(/[|｜]/).join(' / ');
  }

  function answerHint(question) {
    if (question.type === '选择题') return '填选项字母，如 C';
    if (question.type === '判断题') return '填 对 或 错';
    if (question.type === '填空题') return '填关键词';
    return '简短作答';
  }

  // 选项身份用 origin（题库原始字母）记住，显示字母按新位置重排；
  // 这样无论怎么打乱，判定和高亮都能找回同一个选项，不会认错。
  function optionOrderKey(options) {
    return options.map(function (option) { return option.origin; }).join('');
  }

  function optionByDisplay(parsed, letter) {
    if (!parsed || !letter) return null;
    for (let i = 0; i < parsed.options.length; i += 1) {
      if (parsed.options[i].letter === letter) return parsed.options[i];
    }
    return null;
  }

  function optionByOrigin(parsed, origin) {
    if (!parsed || !origin) return null;
    for (let i = 0; i < parsed.options.length; i += 1) {
      if (parsed.options[i].origin === origin) return parsed.options[i];
    }
    return null;
  }

  // 上一遍刚好洗出同样的顺序时，强制错开一位
  function rotateParsedOptions(parsed) {
    if (!parsed || parsed.options.length < 2) return parsed;
    const rotated = parsed.options.slice(1).concat(parsed.options[0]);
    parsed.options = rotated.map(function (option, i) {
      return { letter: String.fromCharCode(65 + i), origin: option.origin, text: option.text };
    });
    return parsed;
  }

  function shuffledOptions(originOptions) {
    const list = originOptions.slice();
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = list[i];
      list[i] = list[j];
      list[j] = tmp;
    }
    // 洗回原顺序时再错开一位，保证“打乱”一定看得见
    let same = true;
    for (let i = 0; i < list.length; i += 1) {
      if (list[i].origin !== String.fromCharCode(65 + i)) {
        same = false;
        break;
      }
    }
    if (same) list.push(list.shift());
    return list;
  }

  // 把「题干 + A. xx / B. xx」的选择题拆成题干和可点击选项
  function parseChoiceOptions(question, shuffle) {
    if (!question || question.type !== '选择题') return null;
    const lines = String(question.question || '').split('\n');
    let end = lines.length - 1;
    while (end >= 0 && !lines[end].trim()) end -= 1;

    const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
    const found = [];
    let cursor = end;
    while (cursor >= 0) {
      const match = lines[cursor].trim().match(/^([A-F])[.．、]\s*(.+)$/);
      if (!match) break;
      found.unshift({ letter: match[1], text: match[2].trim() });
      cursor -= 1;
    }
    if (found.length < 2) return null;
    for (let i = 0; i < found.length; i += 1) {
      if (found[i].letter !== letters[i]) return null;
    }

    const stem = lines.slice(0, cursor + 1).join('\n').trim();
    if (!stem) return null;

    const originOptions = found.map(function (option) {
      return { origin: option.letter, text: option.text };
    });
    const ordered = shuffle ? shuffledOptions(originOptions) : originOptions;
    return {
      stem: stem,
      options: ordered.map(function (option, i) {
        return { letter: letters[i], origin: option.origin, text: option.text };
      }),
      shuffled: !!shuffle,
    };
  }

  function answerLetter(question) {
    const parts = String(question && question.answer != null ? question.answer : '').split(/[|｜]/);
    for (let i = 0; i < parts.length; i += 1) {
      const value = parts[i].trim().toUpperCase();
      if (/^[A-F]$/.test(value)) return value;
    }
    return '';
  }

  // 题库原始字母 → 当前屏幕上的字母
  function correctDisplayLetter(parsed, question) {
    const option = optionByOrigin(parsed, answerLetter(question));
    return option ? option.letter : '';
  }

  // 反馈里的答案：用当前显示字母 + 选项内容，和屏幕上的选项一致
  function formatChoiceAnswer(parsed, question) {
    const option = optionByOrigin(parsed, answerLetter(question));
    if (!option) return formatAnswer(question.answer);
    return option.letter + ' / ' + option.text;
  }

  // 记录用户当时选的那一项，供完成页回顾显示内容
  function choiceLogValue(parsed, letter) {
    const option = optionByDisplay(parsed, letter);
    return option
      ? { letter: option.letter, text: option.text }
      : { letter: letter, text: '' };
  }

  function optionListHtml(options, selectedLetter, correctLetter, forceAnswered) {
    const answered = forceAnswered == null ? !!correctLetter : !!forceAnswered;
    const buttons = options.map(function (option) {
      const isCorrect = answered && option.letter === correctLetter;
      const isChosen = answered && selectedLetter === option.letter;
      let className = 'option';
      if (answered) {
        if (isCorrect) className += ' is-correct';
        if (isChosen && !isCorrect) className += ' is-wrong';
      } else if (selectedLetter === option.letter) {
        className += ' is-selected';
      }

      if (answered) {
        const marks = [];
        if (isCorrect) marks.push('正确答案');
        if (isChosen && isCorrect) marks.push('你选了这项');
        else if (isChosen) marks.push('你的选择');
        return (
          '<div class="' + className + '" aria-disabled="true">' +
            '<span class="option-letter">' + option.letter + '</span>' +
            '<span class="option-text">' + esc(option.text) + '</span>' +
            (marks.length ? '<span class="option-mark">' + marks.join(' · ') + '</span>' : '') +
          '</div>'
        );
      }

      return (
        '<button type="button" class="' + className + '" role="radio" aria-checked="' +
          (selectedLetter === option.letter ? 'true' : 'false') + '" data-action="pick" data-letter="' + option.letter + '">' +
          '<span class="option-letter">' + option.letter + '</span>' +
          '<span class="option-text">' + esc(option.text) + '</span>' +
        '</button>'
      );
    }).join('');

    return '<div class="option-list' + (answered ? ' is-answered' : '') + '"' +
      (answered ? '' : ' role="radiogroup" aria-label="选项"') + '>' + buttons + '</div>';
  }

  /* ====================== 记忆状态（localStorage） ====================== */

  function emptyState() {
    return { version: 2, updatedAt: 0, questions: {}, bookmarks: {} };
  }

  function isValidId(id) {
    return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
  }

  // 收藏表：{ 题目 id: 收藏时间戳 }，旧版本没有这个字段时自动补空表
  function sanitizeBookmarks(input) {
    const out = {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
    Object.keys(input).forEach(function (id) {
      if (!isValidId(id)) return;
      const at = Number(input[id]);
      out[id] = at > 0 ? at : Date.now();
    });
    return out;
  }

  function loadState() {
    let raw = null;
    try {
      raw = window.localStorage.getItem(STORAGE_KEY);
    } catch (err) {
      return emptyState();
    }
    if (!raw) return emptyState();
    try {
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || !data.questions || typeof data.questions !== 'object') {
        return emptyState();
      }
      return {
        version: 2,
        updatedAt: Number(data.updatedAt) || 0,
        questions: data.questions,
        bookmarks: sanitizeBookmarks(data.bookmarks),
      };
    } catch (err) {
      return emptyState();
    }
  }

  function saveState() {
    state.updatedAt = Date.now();
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (err) {
      showToast('保存失败：浏览器存储不可用或空间已满');
      return false;
    }
  }

  function readQState(id) {
    const item = state.questions[id];
    return item && typeof item === 'object' ? item : null;
  }

  function normalizeRecord(item) {
    item.stage = Math.max(0, Math.min(MAX_STAGE, Number(item.stage) || 0));
    item.correctStreak = Math.max(0, Number(item.correctStreak) || 0);
    item.wrongCount = Math.max(0, Number(item.wrongCount) || 0);
    item.correctCount = Math.max(0, Number(item.correctCount) || 0);
    item.attempts = Math.max(0, Number(item.attempts) || 0);
    item.nextReviewAt = Number(item.nextReviewAt) || 0;
    item.inWrongQueue = !!item.inWrongQueue;
    item.mastered = !!item.mastered;
    item.reviewDate = typeof item.reviewDate === 'string' ? item.reviewDate : '';
    item.reviewsToday = Math.max(0, Number(item.reviewsToday) || 0);
    item.lastResult = item.lastResult === 'correct' || item.lastResult === 'wrong' ? item.lastResult : null;
    return item;
  }

  function ensureQState(id, now) {
    let item = readQState(id);
    if (!item) {
      item = {
        stage: 0,
        nextReviewAt: 0,
        correctStreak: 0,
        wrongCount: 0,
        lastResult: null,
        inWrongQueue: false,
        mastered: false,
        correctCount: 0,
        attempts: 0,
        lastAnsweredAt: 0,
        firstSeenAt: now || Date.now(),
      };
      state.questions[id] = item;
    }
    return normalizeRecord(item);
  }

  // 导入用：把外部（备份文件）里的记录整理成和本机一致的字段
  function sanitizeRecord(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return normalizeRecord({
      stage: Number(raw.stage) || 0,
      nextReviewAt: Number(raw.nextReviewAt) || 0,
      correctStreak: Number(raw.correctStreak) || 0,
      wrongCount: Number(raw.wrongCount) || 0,
      lastResult: raw.lastResult,
      inWrongQueue: !!raw.inWrongQueue,
      mastered: !!raw.mastered,
      correctCount: Number(raw.correctCount) || 0,
      attempts: Number(raw.attempts) || 0,
      lastAnsweredAt: Number(raw.lastAnsweredAt) || 0,
      firstSeenAt: Number(raw.firstSeenAt) || 0,
      reviewDate: typeof raw.reviewDate === 'string' ? raw.reviewDate : '',
      reviewsToday: Number(raw.reviewsToday) || 0,
    });
  }

  /* ---------- 收藏 ---------- */

  function bookmarkCount() {
    return Object.keys(state.bookmarks).length;
  }

  function isBookmarked(id) {
    return !!state.bookmarks[id];
  }

  // 返回 'on' / 'off' / ''（没变）
  function toggleBookmark(id) {
    if (!isValidId(id)) return '';
    if (state.bookmarks[id]) {
      delete state.bookmarks[id];
      saveState();
      return 'off';
    }
    if (bookmarkCount() >= MAX_BOOKMARKS) {
      showToast('收藏已达上限 ' + MAX_BOOKMARKS + ' 道');
      return '';
    }
    state.bookmarks[id] = Date.now();
    saveState();
    return 'on';
  }

  function starButton(id, extraClass) {
    const on = isBookmarked(id);
    return (
      '<button class="star-btn' + (on ? ' is-on' : '') + (extraClass ? ' ' + extraClass : '') + '"' +
        ' type="button" data-action="fav" data-id="' + esc(id) + '"' +
        ' aria-pressed="' + (on ? 'true' : 'false') + '"' +
        ' aria-label="' + (on ? '取消收藏' : '收藏这道题') + '"' +
        ' title="' + (on ? '取消收藏' : '收藏') + '">' +
        (on ? '★' : '☆') +
      '</button>'
    );
  }

  function syncStarButtons(id) {
    const nodes = document.querySelectorAll('[data-action="fav"]');
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node.getAttribute('data-id') !== id) continue;
      const on = isBookmarked(id);
      node.classList.toggle('is-on', on);
      node.textContent = on ? '★' : '☆';
      node.setAttribute('aria-pressed', on ? 'true' : 'false');
      node.setAttribute('aria-label', on ? '取消收藏' : '收藏这道题');
      node.setAttribute('title', on ? '取消收藏' : '收藏');
    }
  }

  // 返回 true 表示本次作答完成了这道错题的当日复习；false 表示还需继续复习
  function applyCorrect(item, now, manual) {
    ensureReviewDay(item, now);
    if (!manual) item.attempts += 1;
    item.correctCount += 1;
    // 手动改判只清队列，保留错题历史（否则「累计错 N 次」会被改写）
    item.lastResult = 'correct';
    item.lastAnsweredAt = now;
    if (!item.firstSeenAt) item.firstSeenAt = now;

    if (item.inWrongQueue) {
      if (manual) {
        item.inWrongQueue = false;
      } else {
        item.reviewsToday += 1;
        if (item.reviewsToday < REVIEW_TARGET) {
          return false;
        }
        item.inWrongQueue = false;
      }
    }

    item.correctStreak += 1;
    const days = STAGE_INTERVALS[item.stage] || 0;
    item.nextReviewAt = days === 0 ? startOfTomorrow(now) : now + days * DAY_MS;
    item.stage = Math.min(MAX_STAGE, item.stage + 1);

    // 连续答对达到阈值 → 已掌握；已掌握题按 30 天低频复习
    if (item.correctStreak >= MASTER_STREAK) {
      item.mastered = true;
      item.stage = MAX_STAGE;
      item.nextReviewAt = now + STAGE_INTERVALS[MAX_STAGE] * DAY_MS;
    }
    return true;
  }

  function applyWrong(item, now) {
    const today = ensureReviewDay(item, now);
    const wasInQueue = !!item.inWrongQueue;
    item.attempts += 1;
    item.wrongCount += 1;
    item.correctStreak = 0;
    item.stage = 0;
    item.mastered = false;
    item.lastResult = 'wrong';
    item.lastAnsweredAt = now;
    if (!item.firstSeenAt) item.firstSeenAt = now;
    item.nextReviewAt = startOfTomorrow(now);

    if (wasInQueue) {
      // 队列里再次答错：这次也算复习了一遍，但还留在队里
      item.reviewsToday = Math.min(REVIEW_TARGET, item.reviewsToday + 1);
    } else {
      item.inWrongQueue = true;
      item.reviewDate = today;
      item.reviewsToday = 0;
    }
  }

  function aggregate(ids) {
    const now = Date.now();
    const today = startOfDay(now);
    const result = {
      total: ids.length,
      studied: 0,
      fresh: 0,
      mastered: 0,
      due: 0,
      wrongQueue: 0,
      answeredToday: 0,
      correct: 0,
      attempts: 0,
      accuracy: 0,
    };
    for (let i = 0; i < ids.length; i += 1) {
      const item = readQState(ids[i]);
      if (!item || !item.attempts) continue;
      result.studied += 1;
      if (item.mastered) result.mastered += 1;
      if (item.inWrongQueue) result.wrongQueue += 1;
      if (item.inWrongQueue || (Number(item.nextReviewAt) || 0) <= now) result.due += 1;
      if (item.lastAnsweredAt && startOfDay(Number(item.lastAnsweredAt)) === today) result.answeredToday += 1;
      result.correct += Number(item.correctCount) || 0;
      result.attempts += (Number(item.correctCount) || 0) + (Number(item.wrongCount) || 0);
    }
    result.fresh = Math.max(0, result.total - result.studied);
    result.accuracy = pct(result.correct, result.attempts);
    return result;
  }

  // 目录页尚未加载科目文件，按题目 id 前缀（科目ID-章节ID-序号）聚合
  function aggregateByPrefix(subjectId) {
    const prefix = subjectId + '-';
    const ids = [];
    Object.keys(state.questions).forEach(function (id) {
      if (id.indexOf(prefix) === 0) ids.push(id);
    });
    return aggregate(ids);
  }

  // 目录页的快速判断：只看 localStorage，不读题库。
  // 已删除的旧题目记录只会让 studied 偏多、fresh 偏小，所以 fresh>0 一定代表真没做完。
  function quickSubjectStats(subject) {
    const prefix = subject.id + '-';
    let studied = 0;
    Object.keys(state.questions).forEach(function (id) {
      if (id.indexOf(prefix) !== 0) return;
      const item = readQState(id);
      if (!item || !(Number(item.attempts) > 0)) return;
      studied += 1;
    });
    const total = Number(subject.questionCount) || 0;
    return {
      total: total,
      studied: studied,
      fresh: Math.max(0, total - studied),
    };
  }

  // 全库是否已经“今日清零”：没有未做、没有到期复习，且今天确实答过题。
  // 先按 localStorage 快速排除，只有看起来清零时才加载全部题库核对，避免旧记录误报。
  async function dailyAllDone() {
    const index = await loadIndex();
    const stats = await Promise.all(index.subjects.map(async function (subject) {
      if (quickSubjectStats(subject).fresh > 0) return null;
      try {
        const data = await loadSubject(subject);
        return aggregate(data.questions.map(function (question) {
          return question.id;
        }));
      } catch (err) {
        return null;
      }
    }));
    if (stats.some(function (item) { return !item || item.fresh > 0 || item.due > 0; })) return null;
    if (!stats.some(function (item) { return item.answeredToday > 0; })) return null;
    const total = stats.reduce(function (sum, item) { return sum + item.total; }, 0);
    return { total: total };
  }

  function cheerBannerHtml(total) {
    return '<section class="daily-banner" role="status">' +
      '<p class="eyebrow">今日全部完成</p>' +
      '<p class="cheer-text">' + esc(dailyCheerLine(Date.now())) + '</p>' +
      '<p class="muted small">全部 ' + total + ' 道题今日无待办，错题复习也已清空。</p>' +
    '</section>';
  }

  // 目录页渲染完成后再补“今日完成”标记，不阻塞首屏
  async function decorateDirectory(index, token) {
    await Promise.all(index.subjects.map(async function (subject) {
      if (quickSubjectStats(subject).fresh > 0) return;
      let data;
      try {
        data = await loadSubject(subject);
      } catch (err) {
        return;
      }
      if (token !== renderToken) return;
      const stats = aggregate(data.questions.map(function (question) {
        return question.id;
      }));
      const status = dailyStatus(stats);
      if (status === 'pending') return;
      markSubject(subject.id, status);
    }));

    if (token !== renderToken) return;
    const result = await dailyAllDone();
    if (!result || token !== renderToken) return;
    const slot = document.getElementById('daily-banner');
    if (!slot) return;
    slot.innerHTML = cheerBannerHtml(result.total);
  }

  function markSubject(id, status) {
    const cards = viewEl.querySelectorAll('.subject-card');
    let card = null;
    for (let i = 0; i < cards.length; i += 1) {
      if (cards[i].getAttribute('data-sid') === id) {
        card = cards[i];
        break;
      }
    }
    if (!card) return;
    card.classList.add(status === 'done' ? 'is-done-today' : 'is-idle-today');
    const flag = card.querySelector('.subject-flag');
    if (!flag) return;
    flag.textContent = status === 'done' ? '今日完成' : '今日无任务';
    flag.classList.add(status === 'done' ? 'chip-ok' : 'chip-idle');
  }

  /* ====================== 题库加载与校验 ====================== */

  function fetchJson(path) {
    return fetch(path, { cache: 'no-cache' }).then(
      function (response) {
        if (!response.ok) {
          throw new Error('加载 ' + path + ' 失败（HTTP ' + response.status + '），请确认文件存在。');
        }
        return response.text().then(function (text) {
          try {
            return JSON.parse(text);
          } catch (err) {
            throw new Error(path + ' 不是有效的 JSON 文件。');
          }
        });
      },
      function () {
        if (window.location.protocol === 'file:') {
          throw new Error('浏览器阻止了 file:// 页面读取本地题库文件。');
        }
        throw new Error('无法读取 ' + path + '，请确认路径正确并通过 HTTP 访问。');
      }
    );
  }

  function loadIndex() {
    if (cache.index) return cache.index;

    const promise = fetchJson('data/index.json').then(function (data) {
      if (!data || !Array.isArray(data.subjects) || data.subjects.length === 0) {
        throw new Error('data/index.json 格式错误：需要非空的 subjects 数组。');
      }
      const seen = Object.create(null);
      data.subjects.forEach(function (subject, index) {
        const tip = 'data/index.json 第 ' + (index + 1) + ' 个科目';
        if (!subject || typeof subject !== 'object') throw new Error(tip + '格式错误。');
        if (!subject.id || typeof subject.id !== 'string') throw new Error(tip + '缺少 id。');
        if (!subject.name || typeof subject.name !== 'string') throw new Error('科目 ' + subject.id + ' 缺少 name。');
        if (!subject.file || typeof subject.file !== 'string') throw new Error('科目 ' + subject.id + ' 缺少 file。');
        if (/[\\/]/.test(subject.file)) throw new Error('科目 ' + subject.id + ' 的 file 只能是文件名，不能包含路径。');
        if (seen[subject.id]) throw new Error('data/index.json 中科目 id 重复：' + subject.id);
        seen[subject.id] = true;
        if (subject.questionCount != null && (!Number.isFinite(Number(subject.questionCount)) || Number(subject.questionCount) < 0)) {
          throw new Error('科目 ' + subject.id + ' 的 questionCount 不是有效数字。');
        }
      });
      return data;
    });

    promise.catch(function () {
      if (cache.index === promise) cache.index = null;
    });
    cache.index = promise;
    return promise;
  }

  function loadSubject(subject) {
    const cached = cache.subjects.get(subject.id);
    if (cached) return cached;

    const promise = fetchJson('data/' + subject.file)
      .then(function (data) {
        validateSubject(data, subject);
        return data;
      })
      .catch(function (err) {
        cache.subjects.delete(subject.id);
        cache.failures.set(subject.id, err && err.message ? err.message : '加载失败');
        throw err;
      });

    cache.subjects.set(subject.id, promise);
    return promise;
  }

  function validateSubject(data, subject) {
    const path = 'data/' + subject.file;
    if (!data || typeof data !== 'object') throw new Error(path + ' 的内容不是对象。');
    if (!data.subject || typeof data.subject.id !== 'string') throw new Error(path + ' 缺少 subject.id。');
    if (data.subject.id !== subject.id) {
      throw new Error(path + ' 的 subject.id（' + data.subject.id + '）与 data/index.json 中的 ' + subject.id + ' 不一致。');
    }
    if (!Array.isArray(data.chapters) || data.chapters.length === 0) throw new Error(path + ' 缺少 chapters 数组。');

    const chapterIds = Object.create(null);
    data.chapters.forEach(function (chapter, index) {
      if (!chapter || typeof chapter.id !== 'string' || !chapter.id) {
        throw new Error(path + ' 第 ' + (index + 1) + ' 个章节缺少 id。');
      }
      if (chapterIds[chapter.id]) throw new Error(path + ' 中章节 id 重复：' + chapter.id);
      chapterIds[chapter.id] = true;
    });

    if (!Array.isArray(data.questions)) throw new Error(path + ' 缺少 questions 数组。');

    const localIds = Object.create(null);
    data.questions.forEach(function (question, index) {
      if (!question || typeof question.id !== 'string' || !question.id) {
        throw new Error(path + ' 第 ' + (index + 1) + ' 题缺少 id。');
      }
      if (localIds[question.id]) throw new Error(path + ' 中题目 id 重复：' + question.id);
      localIds[question.id] = true;

      const owner = cache.idOwners.get(question.id);
      if (owner && owner !== subject.id) {
        throw new Error('题目 id 全局重复：' + question.id + ' 同时出现在科目 ' + owner + ' 和 ' + subject.id + '。');
      }
      cache.idOwners.set(question.id, subject.id);

      if (!chapterIds[question.chapter]) {
        throw new Error(path + ' 的题目 ' + question.id + ' 引用了不存在的章节：' + question.chapter);
      }
      if (typeof question.question !== 'string' || !question.question.trim()) {
        throw new Error(path + ' 的题目 ' + question.id + ' 题干为空。');
      }
      if (!QUESTION_TYPES.includes(question.type)) question.type = '其他';
      question.answer = question.answer == null ? '' : String(question.answer);
      question.explanation = question.explanation == null ? '' : String(question.explanation);
    });

    const declared = Number(subject.questionCount);
    if (Number.isFinite(declared) && declared !== data.questions.length) {
      throw new Error(
        path + ' 实际有 ' + data.questions.length + ' 道题，与 data/index.json 中的 questionCount=' +
        declared + ' 不一致，请更新清单。'
      );
    }
  }

  /* ====================== 今日队列 ====================== */

  function buildQueue(items) {
    const now = Date.now();
    const due = [];
    const wrong = [];
    const fresh = [];

    items.forEach(function (item) {
      const record = readQState(item.q.id);
      if (!record || !record.attempts) {
        fresh.push(item.q.id);
        return;
      }
      if (record.inWrongQueue) wrong.push(item.q.id);
      else if ((Number(record.nextReviewAt) || 0) <= now) due.push(item.q.id);
    });

    due.sort(function (a, b) {
      const left = readQState(a);
      const right = readQState(b);
      return (Number(left && left.nextReviewAt) || 0) - (Number(right && right.nextReviewAt) || 0);
    });

    // 不设新题上限：范围内所有没做过的题都排进本次队列
    const picked = fresh;
    return {
      ids: wrong.concat(due, picked),
      dueCount: due.length,
      wrongCount: wrong.length,
      newPicked: picked.length,
      freshCount: fresh.length,
    };
  }

  /* ====================== 答案比对 ====================== */

  const PUNCT_RE = /[\s\u3000,，.。、;；:：!！?？"'“”‘’`·…—\-_~～()（）\[\]【】{}《》〈〉<>/\\|｜@#$%^&*+=]/g;

  function normalizeAnswer(value) {
    let text = String(value == null ? '' : value);
    try {
      text = text.normalize('NFKC');
    } catch (err) {
      // 旧浏览器不支持 normalize 时忽略
    }
    return text.toLowerCase().replace(PUNCT_RE, '');
  }

  function similarity(a, b) {
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const grams = new Map();
    for (let i = 0; i < a.length - 1; i += 1) {
      const gram = a.slice(i, i + 2);
      grams.set(gram, (grams.get(gram) || 0) + 1);
    }
    let hits = 0;
    for (let i = 0; i < b.length - 1; i += 1) {
      const gram = b.slice(i, i + 2);
      const count = grams.get(gram) || 0;
      if (count > 0) {
        hits += 1;
        grams.set(gram, count - 1);
      }
    }
    return (2 * hits) / (a.length - 1 + (b.length - 1));
  }

  function canonicalBoolean(text) {
    if (/^(对|正确|是|t|true|y|yes|√|✓)$/.test(text)) return 'true';
    if (/^(错|错误|否|f|false|n|no|×|✗|x)$/.test(text)) return 'false';
    return text;
  }

  function checkAnswer(input, question) {
    const got = normalizeAnswer(input);
    if (!got) return false;
    const candidates = String(question.answer == null ? '' : question.answer)
      .split(/[|｜]/)
      .map(normalizeAnswer)
      .filter(Boolean);
    if (!candidates.length) return false;

    const gotCanonical = canonicalBoolean(got);
    for (let i = 0; i < candidates.length; i += 1) {
      if (canonicalBoolean(candidates[i]) === gotCanonical) return true;
    }

    // 简答题 / 名词解释：允许要点略有出入
    if (question.type === '简答题' || question.type === '名词解释') {
      return candidates.some(function (candidate) {
        return similarity(got, candidate) >= 0.72;
      });
    }
    return false;
  }

  /* ====================== 路由 ====================== */

  function parseRoute() {
    const raw = String(window.location.hash || '').replace(/^#/, '');
    const parts = raw.split('/').filter(Boolean);
    if (!parts.length) return { name: 'directory' };
    if (parts[0] === 'subject' && parts[1]) {
      return { name: 'subject', sid: decodeURIComponent(parts[1]) };
    }
    if (parts[0] === 'chapter' && parts[1] && parts[2]) {
      return { name: 'quiz', sid: decodeURIComponent(parts[1]), cid: decodeURIComponent(parts[2]) };
    }
    if (parts[0] === 'quiz' && parts[1] === 'all') return { name: 'quiz', all: true };
    if (parts[0] === 'quiz' && parts[1] === 'wrong') return { name: 'quiz', wrong: 'today' };
    if (parts[0] === 'quiz' && parts[1] === 'wrong-all') return { name: 'quiz', wrong: 'all' };
    if (parts[0] === 'quiz' && parts[1] === 'fav') return { name: 'quiz', fav: true };
    if (parts[0] === 'quiz' && parts[1]) {
      return { name: 'quiz', sid: decodeURIComponent(parts[1]) };
    }
    if (parts[0] === 'wrong') return { name: 'wrong', tab: parts[1] || 'all' };
    if (parts[0] === 'favorites') return { name: 'favorites' };
    if (parts[0] === 'backup') return { name: 'backup' };
    if (parts[0] === 'stats') return { name: 'stats' };
    return { name: 'notfound' };
  }

  async function route() {
    const token = ++renderToken;
    quiz = null;
    stageEl = null;
    hideDock();
    state = loadState();
    const target = parseRoute();

    try {
      if (target.name === 'directory') {
        await renderDirectory(token);
      } else if (target.name === 'subject') {
        await renderSubject(target.sid, token);
      } else if (target.name === 'quiz') {
        await openQuiz(target, token);
      } else if (target.name === 'wrong') {
        await renderWrongBook(target.tab, token);
      } else if (target.name === 'favorites') {
        await renderFavorites(token);
      } else if (target.name === 'backup') {
        renderBackup();
      } else if (target.name === 'stats') {
        await renderStats(token);
      } else {
        renderNotFound();
      }
    } catch (err) {
      if (token !== renderToken) return;
      renderError(err && err.message ? err.message : String(err));
    }

    if (token !== renderToken) return;
    window.scrollTo(0, 0);
    if (!quiz) {
      try {
        viewEl.focus({ preventScroll: true });
      } catch (err) {
        // 忽略焦点异常
      }
    }
  }

  /* ====================== 目录页 ====================== */

  function subjectCard(subject) {
    const agg = aggregateByPrefix(subject.id);
    const total = Number(subject.questionCount) || 0;
    const failed = cache.failures.get(subject.id);
    const href = '#/subject/' + encodeURIComponent(subject.id);
    return (
      '<a class="card subject-card' + (failed ? ' is-failed' : '') + '" data-sid="' + esc(subject.id) + '" href="' + href + '">' +
        '<div class="subject-head">' +
          '<h2 class="subject-name">' + esc(subject.name) + '</h2>' +
          '<div class="subject-chips">' +
            '<span class="chip">' + total + ' 题</span>' +
            '<span class="chip subject-flag"></span>' +
          '</div>' +
        '</div>' +
        '<div class="mini-stats">' +
          '<div class="mini-stat"><b>' + agg.studied + '</b><span>已学</span></div>' +
          '<div class="mini-stat"><b>' + agg.mastered + '</b><span>已掌握</span></div>' +
          '<div class="mini-stat"><b>' + agg.due + '</b><span>今日待复习</span></div>' +
          '<div class="mini-stat"><b>' + (agg.attempts ? agg.accuracy + '%' : '—') + '</b><span>正确率</span></div>' +
        '</div>' +
        '<div class="bar" aria-hidden="true"><span style="width:' + pct(agg.studied, total) + '%"></span></div>' +
        (failed ? '<p class="chip chip-bad">加载失败：' + esc(failed) + '</p>' : '') +
      '</a>'
    );
  }

  function recitePanelHtml() {
    const on = reciteEnabled();
    return (
      '<section class="recite-panel' + (on ? ' is-on' : '') + '">' +
        '<div class="recite-copy">' +
          '<p class="eyebrow">学习模式</p>' +
          '<h2>背题模式' + (on ? ' <span class="badge badge-recite">已开启</span>' : '') + '</h2>' +
          '<p class="muted small">' +
            (on
              ? '已开启：从任意入口打开题目都会直接显示答案与解析，不记录学习进度。'
              : '开启后，从任意入口打开题目都会直接显示答案与解析；只浏览，不记录学习进度。') +
          '</p>' +
        '</div>' +
        '<button class="recite-switch" type="button" role="switch" aria-checked="' + (on ? 'true' : 'false') + '"' +
          ' data-action="toggle-recite" aria-label="背题模式">' +
          '<span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>' +
          '<span class="switch-text">' + (on ? '已开启' : '已关闭') + '</span>' +
        '</button>' +
      '</section>'
    );
  }

  async function renderDirectory(token) {
    const index = await loadIndex();
    if (token !== renderToken) return;

    const total = index.subjects.reduce(function (sum, subject) {
      return sum + (Number(subject.questionCount) || 0);
    }, 0);
    const wrongCount = wrongQueueCount();
    const favCount = bookmarkCount();
    const recite = reciteEnabled();

    viewEl.innerHTML =
      '<header class="page-head">' +
        '<div>' +
          '<p class="eyebrow">复习题库</p>' +
          '<h1>复习刷题</h1>' +
          '<p class="muted">共 ' + index.subjects.length + ' 个科目 · ' + total + ' 道题 · 进度保存在本机浏览器</p>' +
        '</div>' +
        '<div class="head-actions">' +
          '<a class="btn btn-ghost btn-sm" href="#/wrong">错题本' + (wrongCount ? '（' + wrongCount + '）' : '') + '</a>' +
          '<a class="btn btn-ghost btn-sm" href="#/favorites">收藏夹' + (favCount ? '（' + favCount + '）' : '') + '</a>' +
          '<a class="btn btn-ghost btn-sm" href="#/stats">学习统计</a>' +
        '</div>' +
      '</header>' +
      recitePanelHtml() +
      '<div id="daily-banner"></div>' +
      '<section class="cta">' +
        '<a class="btn btn-primary btn-block" href="#/quiz/all">' + (recite ? '全部题目混合背题' : '全部题目混合刷题') + '</a>' +
        '<p class="muted small center">' +
          (recite ? '背题模式：直接看答案与解析，不记录进度' : '题库按需加载，点开即可开始') +
        '</p>' +
      '</section>' +
      '<section class="subject-grid">' + index.subjects.map(subjectCard).join('') + '</section>' +
      '<footer class="page-foot muted small">题目来自 data/ 目录；学习进度只写入 localStorage，不会上传。' +
        ' <a href="admin.html">题库管理</a></footer>';

    decorateDirectory(index, token).catch(function () {
      // 今日完成标记只是锦上添花，加载失败时保持页面原样
    });
  }

  /* ====================== 章节列表 ====================== */

  function subjectFailures(subject) {
    return cache.failures.get(subject.id) || '';
  }

  async function renderSubject(sid, token) {
    const index = await loadIndex();
    if (token !== renderToken) return;

    const subject = index.subjects.find(function (item) {
      return item.id === sid;
    });
    if (!subject) {
      renderMessage('找不到科目', 'data/index.json 中没有 id 为「' + sid + '」的科目。');
      return;
    }

    let data;
    try {
      data = await loadSubject(subject);
    } catch (err) {
      if (token !== renderToken) return;
      renderSubjectError(subject, err);
      return;
    }
    if (token !== renderToken) return;

    const ids = data.questions.map(function (question) {
      return question.id;
    });
    const agg = aggregate(ids);
    const total = data.questions.length;
    const recite = reciteEnabled();
    const chapterCounts = {};
    data.questions.forEach(function (question) {
      chapterCounts[question.chapter] = (chapterCounts[question.chapter] || 0) + 1;
    });

    const chapters = data.chapters.map(function (chapter) {
      const chapterIds = data.questions
        .filter(function (question) {
          return question.chapter === chapter.id;
        })
        .map(function (question) {
          return question.id;
        });
      const chapterAgg = aggregate(chapterIds);
      let status = 'recite';
      let flag = '背题';
      if (!recite) {
        status = dailyStatus(chapterAgg);
        flag = '今日完成';
        if (status === 'idle') flag = '今日无任务';
        if (status === 'pending') {
          const parts = [];
          if (chapterAgg.fresh > 0) parts.push('待做 ' + chapterAgg.fresh);
          if (chapterAgg.due > 0) parts.push('待复习 ' + chapterAgg.due);
          flag = parts.join(' · ');
        }
      }
      return (
        '<li>' +
          '<a class="chapter-row is-' + status + '" href="#/chapter/' + encodeURIComponent(subject.id) + '/' + encodeURIComponent(chapter.id) + '">' +
            '<div class="chapter-info">' +
              '<div class="chapter-top">' +
                '<p class="chapter-name">' + esc(chapter.name) + '</p>' +
                '<span class="meta-flag">' + esc(flag) + '</span>' +
              '</div>' +
              '<p class="chapter-meta">共 ' + (chapterCounts[chapter.id] || 0) + ' 题 · 已学 ' + chapterAgg.studied +
                ' · 已掌握 ' + chapterAgg.mastered +
                ' · 正确率 ' + (chapterAgg.attempts ? chapterAgg.accuracy + '%' : '—') + '</p>' +
            '</div>' +
            '<span class="chev" aria-hidden="true">›</span>' +
          '</a>' +
        '</li>'
      );
    }).join('');

    viewEl.innerHTML =
      '<header class="page-head">' +
        '<div>' +
          '<p class="eyebrow">科目</p>' +
          '<h1>' + esc(subject.name) + '</h1>' +
          '<p class="muted subject-stats">' +
            '<span>共 ' + total + ' 题</span>' +
            '<span>已学 ' + agg.studied + '</span>' +
            '<span>已掌握 ' + agg.mastered + '</span>' +
            '<span>今日待复习 ' + agg.due + '</span>' +
            '<span>正确率 ' + (agg.attempts ? agg.accuracy + '%' : '—') + '</span>' +
          '</p>' +
        '</div>' +
        '<a class="btn btn-ghost btn-sm" href="#/">返回目录</a>' +
      '</header>' +
      (recite
        ? '<div class="banner banner-recite"><strong>背题模式已开启</strong> 点任意章节会直接显示答案与解析，不记录学习进度。' +
          '<a href="#/">去目录关闭</a></div>'
        : '') +
      '<a class="btn btn-primary btn-block" href="#/quiz/' + encodeURIComponent(subject.id) + '">' +
        (recite ? '全部章节混合背题' : '全部章节混合刷题') +
      '</a>' +
      '<section class="card" style="margin-top:14px">' +
        '<div class="card-head"><h2>章节</h2><span class="chip">' + data.chapters.length + ' 章</span></div>' +
        '<ul class="chapter-list">' + chapters + '</ul>' +
      '</section>' +
      '<p class="page-foot muted small">' +
        (recite ? '背题模式只浏览答案与解析，不记录学习进度；关闭后恢复正常刷题。' : '点击章节进入刷题；每章只抽取本章题目。') +
      '</p>';
  }

  function renderSubjectError(subject, err) {
    viewEl.innerHTML =
      '<header class="page-head">' +
        '<div><p class="eyebrow">科目</p><h1>' + esc(subject.name) + '</h1></div>' +
        '<a class="btn btn-ghost btn-sm" href="#/">返回目录</a>' +
      '</header>' +
      '<section class="card error-card">' +
        '<p class="error-title">题库加载失败</p>' +
        '<p class="error-msg">' + esc(err && err.message ? err.message : '未知错误') + '</p>' +
        '<p class="muted small" style="margin-top:10px">请检查 data/' + esc(subject.file) + ' 是否存在、格式是否正确。</p>' +
        '<div class="btn-row">' +
          '<button class="btn btn-primary" data-action="retry-subject" data-sid="' + esc(subject.id) + '" type="button">重新加载</button>' +
          '<a class="btn btn-ghost" href="#/">返回目录</a>' +
        '</div>' +
      '</section>';
  }

  /* ====================== 刷题 ====================== */

  function toItems(data, subject, chapterId) {
    const names = new Map();
    data.chapters.forEach(function (chapter) {
      names.set(chapter.id, chapter.name);
    });
    const list = chapterId
      ? data.questions.filter(function (question) {
          return question.chapter === chapterId;
        })
      : data.questions;
    return list.map(function (question) {
      return {
        q: question,
        subjectName: subject.name,
        chapterName: names.get(question.chapter) || question.chapter,
      };
    });
  }

  async function openQuiz(target, token) {
    const index = await loadIndex();
    if (token !== renderToken) return;

    let items = [];
    let title = '';
    let backHref = '#/';
    let warnings = [];

    if (target.wrong || target.fav) {
      const results = await Promise.allSettled(
        index.subjects.map(function (subject) {
          return loadSubject(subject);
        })
      );
      if (token !== renderToken) return;

      let loaded = 0;
      results.forEach(function (result, i) {
        const subject = index.subjects[i];
        if (result.status === 'fulfilled') {
          loaded += 1;
          items = items.concat(toItems(result.value, subject));
        } else {
          warnings.push(subject.name + '：' + (result.reason && result.reason.message ? result.reason.message : '加载失败'));
        }
      });
      if (!loaded) throw new Error('全部科目题库都加载失败，请检查 data/ 目录。');

      if (target.fav) {
        items = items.filter(function (item) {
          return isBookmarked(item.q.id);
        });
        if (!items.length) {
          renderMessage('收藏夹', '还没有收藏的题。做题时点题目右上角的 ☆ 就能收藏。');
          return;
        }
        items.sort(function (a, b) {
          return (state.bookmarks[b.q.id] || 0) - (state.bookmarks[a.q.id] || 0);
        });
        title = '收藏夹 · 重点题';
        backHref = '#/favorites';
      } else {
        items = items.filter(function (item) {
          const record = readQState(item.q.id);
          if (!record || !Number(record.wrongCount)) return false;
          return target.wrong === 'today' ? !!record.inWrongQueue : true;
        });

        if (!items.length) {
          renderMessage(
            '错题本',
            target.wrong === 'today' ? '今天没有待复习的错题，先去刷题吧。' : '还没有错题记录，继续刷题吧。'
          );
          return;
        }

        items.sort(function (a, b) {
          const ra = readQState(a.q.id) || {};
          const rb = readQState(b.q.id) || {};
          const qa = ra.inWrongQueue ? 1 : 0;
          const qb = rb.inWrongQueue ? 1 : 0;
          if (qa !== qb) return qb - qa;
          const wa = Number(ra.wrongCount) || 0;
          const wb = Number(rb.wrongCount) || 0;
          if (wa !== wb) return wb - wa;
          return String(a.q.id).localeCompare(String(b.q.id));
        });
        title = target.wrong === 'today' ? '错题本 · 今日待复习' : '错题本 · 全部错题';
        backHref = '#/wrong';
      }
    } else if (target.all) {
      const results = await Promise.allSettled(
        index.subjects.map(function (subject) {
          return loadSubject(subject);
        })
      );
      if (token !== renderToken) return;

      let loaded = 0;
      results.forEach(function (result, i) {
        const subject = index.subjects[i];
        if (result.status === 'fulfilled') {
          loaded += 1;
          items = items.concat(toItems(result.value, subject));
        } else {
          warnings.push(subject.name + '：' + (result.reason && result.reason.message ? result.reason.message : '加载失败'));
        }
      });
      if (!loaded) throw new Error('全部科目题库都加载失败，请检查 data/ 目录。');
      title = '全部题目';
      backHref = '#/';
    } else {
      const subject = index.subjects.find(function (item) {
        return item.id === target.sid;
      });
      if (!subject) throw new Error('data/index.json 中找不到科目：' + target.sid);

      const data = await loadSubject(subject);
      if (token !== renderToken) return;

      if (target.cid) {
        const chapter = data.chapters.find(function (item) {
          return item.id === target.cid;
        });
        if (!chapter) throw new Error('科目「' + subject.name + '」中找不到章节：' + target.cid);
        items = toItems(data, subject, chapter.id);
        title = subject.name + ' · ' + chapter.name;
      } else {
        items = toItems(data, subject);
        title = subject.name + ' · 全部章节';
      }
      backHref = '#/subject/' + encodeURIComponent(subject.id);
    }

    if (!items.length) throw new Error('这个范围里没有题目，请检查题库文件。');

    // 背题模式：不建今日队列，按范围全部题目直接浏览答案
    if (reciteEnabled()) {
      quiz = {
        recite: true,
        items: items,
        byId: new Map(items.map(function (item) { return [item.q.id, item]; })),
        index: 0,
        total: items.length,
        done: false,
        title: title,
        backHref: backHref,
        warnings: warnings,
      };
      renderReciteShell();
      return;
    }

    let built;
    if (target.wrong || target.fav) {
      built = {
        ids: items.map(function (item) {
          return item.q.id;
        }),
        dueCount: 0,
        wrongCount: target.wrong
          ? items.filter(function (item) {
              const record = readQState(item.q.id);
              return !!(record && record.inWrongQueue);
            }).length
          : 0,
        newPicked: 0,
        freshCount: 0,
      };
    } else {
      built = buildQueue(items);
    }
    quiz = {
      items: items,
      byId: new Map(items.map(function (item) { return [item.q.id, item]; })),
      pending: built.ids.slice(),
      queueSize: built.ids.length,
      mode: target.wrong ? 'wrong' : target.fav ? 'fav' : target.all ? 'all' : 'subject',
      answered: 0,
      studyAnswered: 0,
      reviewAnswered: 0,
      correct: 0,
      wrongIds: new Set(),
      wrongLog: new Map(),
      shuffleSeen: new Map(),
      judged: null,
      parsed: null,
      choice: null,
      title: title,
      backHref: backHref,
      warnings: warnings,
      queue: built,
    };

    renderQuizShell();
  }

  function renderQuizShell() {
    const queue = quiz.queue;
    const parts = ['共 ' + queue.ids.length + ' 题'];
    if (queue.dueCount) parts.push('到期复习 ' + queue.dueCount);
    if (queue.wrongCount) parts.push('错题重练 ' + queue.wrongCount);
    if (queue.newPicked) parts.push('新题 ' + queue.newPicked);

    viewEl.innerHTML =
      '<section class="quiz-head">' +
        '<div class="nav-row">' +
          '<a class="btn btn-ghost btn-sm" href="' + quiz.backHref + '">← 上一级</a>' +
          '<a class="btn btn-ghost btn-sm" href="#/">返回目录</a>' +
        '</div>' +
        '<h1 class="quiz-title">' + esc(quiz.title) + '</h1>' +
        '<p class="quiz-sub muted">' + esc(parts.join(' · ')) + '</p>' +
        '<div class="progress-strip" id="progress-strip"></div>' +
      '</section>' +
      (quiz.warnings.length
        ? '<div class="banner banner-warn"><strong>部分科目加载失败</strong><ul>' +
          quiz.warnings.map(function (warning) { return '<li>' + esc(warning) + '</li>'; }).join('') +
          '</ul></div>'
        : '') +
      '<div id="quiz-stage"></div>';

    stageEl = document.getElementById('quiz-stage');
    updateProgress();
    updateDock();

    if (!quiz.pending.length) {
      renderComplete();
    } else {
      renderQuestion();
    }
  }

  function updateProgress() {
    if (!quiz) return;
    const strip = document.getElementById('progress-strip');
    if (!strip) return;
    const accuracy = quiz.answered ? Math.round((quiz.correct * 100) / quiz.answered) + '%' : '—';
    strip.innerHTML =
      '<span class="pill">待做 <b>' + quiz.pending.length + '</b></span>' +
      '<span class="pill">已学 <b>' + quiz.studyAnswered + '</b></span>' +
      (quiz.reviewAnswered
        ? '<span class="pill">复习 <b>' + quiz.reviewAnswered + '</b></span>'
        : '') +
      '<span class="pill">正确率 <b>' + accuracy + '</b></span>';
  }

  /* ====================== 背题模式 ====================== */

  function renderReciteShell() {
    viewEl.innerHTML =
      '<section class="quiz-head">' +
        '<div class="nav-row">' +
          '<a class="btn btn-ghost btn-sm" href="' + quiz.backHref + '">← 上一级</a>' +
          '<a class="btn btn-ghost btn-sm" href="#/">返回目录</a>' +
        '</div>' +
        '<h1 class="quiz-title">' + esc(quiz.title) + '</h1>' +
        '<p class="quiz-sub muted">背题模式 · 共 ' + quiz.total + ' 题 · 只浏览，不记录学习进度。' +
          '<a href="#/">回目录可关闭</a></p>' +
        '<div class="progress-strip" id="recite-strip"></div>' +
      '</section>' +
      (quiz.warnings.length
        ? '<div class="banner banner-warn"><strong>部分科目加载失败</strong><ul>' +
          quiz.warnings.map(function (warning) { return '<li>' + esc(warning) + '</li>'; }).join('') +
          '</ul></div>'
        : '') +
      '<div id="quiz-stage"></div>';

    stageEl = document.getElementById('quiz-stage');
    updateReciteProgress();
    updateDock();
    renderReciteQuestion();
  }

  function updateReciteProgress() {
    if (!quiz || !quiz.recite) return;
    const strip = document.getElementById('recite-strip');
    if (!strip) return;
    const current = quiz.done ? quiz.total : quiz.index + 1;
    strip.innerHTML =
      '<span class="pill">' +
        (quiz.done ? '已看完 <b>' + quiz.total + '</b> / ' + quiz.total + ' 题' : '第 <b>' + current + '</b> / ' + quiz.total + ' 题') +
      '</span>' +
      '<span class="pill">共 <b>' + quiz.total + '</b> 题</span>' +
      '<span class="pill">不记录进度</span>';
  }

  function renderReciteQuestion() {
    if (!quiz || !quiz.recite || !stageEl) return;
    if (quiz.done) {
      renderReciteComplete();
      return;
    }
    const item = quiz.items[quiz.index];
    if (!item) {
      quiz.done = true;
      renderReciteComplete();
      return;
    }

    const parsed = parseChoiceOptions(item.q, false);
    const correctLetter = parsed ? correctDisplayLetter(parsed, item.q) : '';
    const answer = parsed ? formatChoiceAnswer(parsed, item.q) : formatAnswer(item.q.answer);
    const explanation = (item.q.explanation && item.q.explanation.trim())
      ? item.q.explanation.trim()
      : '正确答案是：' + answer;

    const meta =
      '<div class="q-meta">' +
        '<span class="badge badge-type">' + esc(item.q.type || '其他') + '</span>' +
        '<span class="badge">' + esc(item.subjectName) + '</span>' +
        '<span class="badge">' + esc(item.chapterName) + '</span>' +
        '<span class="badge badge-recite">背题模式</span>' +
        starButton(item.q.id) +
      '</div>';

    let body;
    if (parsed) {
      body =
        '<p class="q-text">' + esc(parsed.stem) + '</p>' +
        optionListHtml(parsed.options, '', correctLetter, true) +
        '<p class="hint">绿色高亮为正确答案；背题模式不记录作答。</p>';
    } else {
      body = '<p class="q-text">' + esc(item.q.question) + '</p>';
    }

    stageEl.innerHTML =
      '<article class="card q-card is-recite">' +
        meta +
        body +
        '<div class="feedback is-correct recite-feedback">' +
          '<p class="feedback-line"><span>正确答案</span>' + esc(answer) + '</p>' +
          '<p class="feedback-line"><span>解析</span>' + esc(explanation) + '</p>' +
          '<p class="next-review">背题模式只浏览，不写入学习进度。</p>' +
        '</div>' +
      '</article>';
  }

  function renderReciteComplete() {
    if (!quiz || !quiz.recite || !stageEl) return;
    stageEl.innerHTML =
      '<article class="card done-card">' +
        '<p class="eyebrow">背题完成</p>' +
        '<h2>' + esc(quiz.title) + '</h2>' +
        '<p class="muted" style="margin-top:8px">共 ' + quiz.total + ' 题，已全部看过一遍；' +
          '背题模式没有写入任何学习记录。</p>' +
        '<div class="btn-row">' +
          '<button class="btn btn-primary" data-action="recite-restart" type="button">再看一遍</button>' +
          '<a class="btn btn-ghost" href="' + quiz.backHref + '">返回上一级</a>' +
          '<a class="btn btn-ghost" href="#/">返回目录</a>' +
        '</div>' +
      '</article>';
    updateReciteProgress();
    updateDock();
  }

  function reciteNext() {
    if (!quiz || !quiz.recite || quiz.done) return;
    if (quiz.index < quiz.total - 1) {
      quiz.index += 1;
      renderReciteQuestion();
    } else {
      quiz.done = true;
      renderReciteComplete();
    }
    updateReciteProgress();
    updateDock();
    window.scrollTo(0, 0);
  }

  function recitePrev() {
    if (!quiz || !quiz.recite) return;
    if (quiz.done) {
      quiz.done = false;
      quiz.index = quiz.total - 1;
    } else if (quiz.index > 0) {
      quiz.index -= 1;
    } else {
      return;
    }
    renderReciteQuestion();
    updateReciteProgress();
    updateDock();
    window.scrollTo(0, 0);
  }

  function reciteRestart() {
    if (!quiz || !quiz.recite) return;
    quiz.index = 0;
    quiz.done = false;
    renderReciteQuestion();
    updateReciteProgress();
    updateDock();
    window.scrollTo(0, 0);
  }

  function renderQuestion() {
    if (!quiz || !stageEl) return;
    const id = quiz.pending[0];
    const item = id ? quiz.byId.get(id) : null;
    if (!item) {
      renderComplete();
      return;
    }

    const record = readQState(item.q.id);
    // 只有错题复习的重复出现才打乱；第一次做的新题保持题库顺序
    const shuffle = !!(record && record.inWrongQueue);
    let parsed = parseChoiceOptions(item.q, shuffle);
    if (parsed && parsed.shuffled) {
      const seen = quiz.shuffleSeen.get(item.q.id);
      if (seen === optionOrderKey(parsed.options)) parsed = rotateParsedOptions(parsed);
      quiz.shuffleSeen.set(item.q.id, optionOrderKey(parsed.options));
    }
    quiz.parsed = parsed;
    quiz.choice = null;

    const reviewBadge = record && record.inWrongQueue
      ? '<span class="badge badge-wrong">错题复习 ' + effectiveReviews(record) + '/' + REVIEW_TARGET + '</span>'
      : '';
    const shuffleBadge = parsed && parsed.shuffled
      ? '<span class="badge">选项已打乱</span>'
      : '';

    const meta =
      '<div class="q-meta">' +
        '<span class="badge badge-type">' + esc(item.q.type || '其他') + '</span>' +
        '<span class="badge">' + esc(item.subjectName) + '</span>' +
        '<span class="badge">' + esc(item.chapterName) + '</span>' +
        reviewBadge +
        shuffleBadge +
        starButton(item.q.id) +
      '</div>';

    let body;
    if (parsed) {
      body =
        '<p class="q-text">' + esc(parsed.stem) + '</p>' +
        optionListHtml(parsed.options, '', '') +
        '<p class="hint">' + (parsed.shuffled ? '选项顺序已打乱；' : '') +
          '点选项选中，再按底部「提交答案」；键盘可按 A–E 选择。</p>';
    } else {
      body =
        '<p class="q-text">' + esc(item.q.question) + '</p>' +
        '<label class="field-label" for="answer-input">你的答案（' + esc(answerHint(item.q)) + '）</label>' +
        '<textarea id="answer-input" class="answer-input" rows="2" autocomplete="off" autocapitalize="off" ' +
          'autocorrect="off" spellcheck="false" enterkeyhint="send" ' +
          'placeholder="输入答案后点提交，或按 Enter"></textarea>' +
        '<div class="q-actions">' +
          '<button class="btn btn-primary" data-action="submit" type="button">提交</button>' +
        '</div>' +
        '<p class="hint">Enter 提交，Shift + Enter 换行；比对时忽略大小写、全半角与常见标点。</p>';
    }

    stageEl.innerHTML = '<article class="card q-card">' + meta + body + '</article>';
    updateDock();

    const input = document.getElementById('answer-input');
    if (input && window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      input.focus();
    }
  }

  function pickOption(letter) {
    if (!quiz || quiz.judged || !quiz.parsed) return;
    const exists = quiz.parsed.options.some(function (option) {
      return option.letter === letter;
    });
    if (!exists) return;

    quiz.choice = letter;
    if (!stageEl) return;
    const nodes = stageEl.querySelectorAll('.option[data-letter]');
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const on = node.getAttribute('data-letter') === letter;
      node.classList.toggle('is-selected', on);
      node.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  function renderAnswered() {
    if (!quiz || !stageEl || !quiz.judged) return;
    const judged = quiz.judged;
    const item = judged.item;
    const record = readQState(item.q.id) || {};
    const parsed = judged.parsed;
    const answer = parsed ? formatChoiceAnswer(parsed, item.q) : formatAnswer(item.q.answer);
    const explanation = (item.q.explanation && item.q.explanation.trim())
      ? item.q.explanation.trim()
      : '正确答案是：' + answer;
    const reviewsDone = effectiveReviews(record);
    const completedToday = judged.wasInWrongQueue && !record.inWrongQueue && !judged.manual && !judged.guessed;
    let hint;
    if (judged.manual) {
      hint = '已按你的判断记为正确，移出今日错题队列';
    } else if (judged.guessed) {
      hint = judged.wasInWrongQueue
        ? '已按「蒙的」记为答错，今日错题复习进度 ' + reviewsDone + '/' + REVIEW_TARGET + '，稍后还会出现'
        : '已按「蒙的」记为答错，已加入今日错题队列，今天还要复习 ' + REVIEW_TARGET + ' 遍';
    } else if (completedToday) {
      hint = '今日错题已复习满 ' + REVIEW_TARGET + ' 遍，下次复习：' + reviewHint(record.nextReviewAt);
    } else if (!judged.correct && !judged.wasInWrongQueue) {
      hint = '已加入今日错题队列，今天还要复习 ' + REVIEW_TARGET + ' 遍';
    } else if (record.inWrongQueue) {
      if (reviewsDone >= REVIEW_TARGET) {
        hint = '今日已复习 ' + REVIEW_TARGET + ' 遍，但最后一遍要答对才移出，稍后还会出现';
      } else {
        hint = '今日错题复习进度 ' + reviewsDone + '/' + REVIEW_TARGET + '，稍后还会出现';
      }
    } else if (judged.correct) {
      hint = '下次复习：' + reviewHint(record.nextReviewAt);
    } else {
      hint = '稍后会再次出现';
    }
    const nextLabel = quiz.pending.length ? '下一题' : '查看本轮统计';

    const correctLetter = correctDisplayLetter(parsed, item.q);
    const chosenLetter = parsed ? String(judged.raw || '').trim().toUpperCase() : '';
    const stem = parsed ? parsed.stem : item.q.question;
    const answerBlock = parsed
      ? optionListHtml(parsed.options, chosenLetter, correctLetter, true)
      : '<div class="your-answer"><span>你的答案</span><p>' + esc(judged.raw) + '</p></div>';

    const resultText = judged.manual
      ? '✓ 回答正确（已按你的判断改判）'
      : judged.guessed
        ? '✗ 已标为「蒙的」，按答错处理'
        : judged.correct
          ? '✓ 回答正确'
          : '✗ 回答错误';
    const canMarkGuessed = judged.correct && !judged.manual && !judged.guessed;

    stageEl.innerHTML =
      '<article class="card q-card is-answered">' +
        '<div class="q-meta">' +
          '<span class="badge badge-type">' + esc(item.q.type || '其他') + '</span>' +
          '<span class="badge">' + esc(item.subjectName) + '</span>' +
          '<span class="badge">' + esc(item.chapterName) + '</span>' +
          starButton(item.q.id) +
        '</div>' +
        '<p class="q-text">' + esc(stem) + '</p>' +
        answerBlock +
        '<div class="feedback ' + (judged.correct ? 'is-correct' : 'is-wrong') + '" role="status">' +
          '<p class="result-line">' + resultText + '</p>' +
          (canMarkGuessed
            ? '<button class="btn btn-ghost btn-sm guess-btn" data-action="guessed" type="button">其实是蒙的，算错</button>'
            : '') +
          '<p class="feedback-line"><span>正确答案</span>' + esc(answer) + '</p>' +
          '<p class="feedback-line"><span>解析</span>' + esc(explanation) + '</p>' +
          '<p class="next-review">' + esc(hint) + '</p>' +
        '</div>' +
        '<div class="q-actions">' +
          (judged.correct ? '' : '<button class="btn btn-ghost" data-action="mark-correct" type="button">我答对了</button>') +
          '<button class="btn btn-primary" data-action="next" type="button">' + nextLabel + '</button>' +
        '</div>' +
      '</article>';

    const feedbackNode = stageEl.querySelector('.feedback');
    if (feedbackNode) {
      const rect = feedbackNode.getBoundingClientRect();
      if (rect.bottom > window.innerHeight - 96) {
        try {
          feedbackNode.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } catch (err) {
          feedbackNode.scrollIntoView();
        }
      }
    }
  }

  function submitAnswer() {
    if (!quiz || quiz.judged) return;
    const id = quiz.pending[0];
    if (!id) return;
    const item = quiz.byId.get(id);
    if (!item) return;

    let raw = '';
    let judgeRaw = '';
    if (quiz.parsed) {
      if (!quiz.choice) {
        showToast('先点一个选项');
        return;
      }
      raw = quiz.choice;
      // 判定用题库原始字母，屏幕顺序怎么变都不会认错选项
      const chosen = optionByDisplay(quiz.parsed, raw);
      judgeRaw = chosen ? chosen.origin : raw;
    } else {
      const input = document.getElementById('answer-input');
      raw = input ? input.value : '';
      if (!raw.trim()) {
        showToast('先写下你的答案');
        if (input) input.focus();
        return;
      }
      judgeRaw = raw;
    }

    const now = Date.now();
    const correct = checkAnswer(judgeRaw, item.q);
    const record = ensureQState(id, now);
    // 记下作答前的状态：如果这题最后被标成「蒙的」，要按答错重新记
    const snapshot = Object.assign({}, record);
    const wasInWrongQueue = !!record.inWrongQueue;
    // 错题本里的作答、以及当天错题在队列里的再次作答，都只算复习，不计入学习次数
    const isReview = quiz.mode === 'wrong' || wasInWrongQueue;

    quiz.answered += 1;
    if (isReview) quiz.reviewAnswered += 1;
    else quiz.studyAnswered += 1;
    if (correct) {
      applyCorrect(record, now, false);
      quiz.correct += 1;
      quiz.pending.shift();
      // 未满 3 遍：留在今日错题队列，稍后再出现
      if (record.inWrongQueue) requeueQuestion(id);
    } else {
      applyWrong(record, now);
      quiz.wrongIds.add(id);
      quiz.wrongLog.set(id, quiz.parsed ? choiceLogValue(quiz.parsed, raw) : String(raw));
      quiz.pending.shift();
      requeueQuestion(id);
    }

    saveState();
    quiz.judged = {
      item: item,
      raw: raw,
      correct: correct,
      manual: false,
      guessed: false,
      snapshot: snapshot,
      parsed: quiz.parsed,
      wasInWrongQueue: wasInWrongQueue,
    };
    renderAnswered();
    updateProgress();
    updateDock();
  }

  function requeueQuestion(id) {
    if (!quiz) return;
    // 同一题已在队列里就不再重复排入（例如答对后马上点「蒙的」）
    if (quiz.pending.indexOf(id) >= 0) return;
    const position = Math.min(quiz.pending.length, 2 + Math.round(Math.random()));
    quiz.pending.splice(position, 0, id);
  }

  function markAsCorrect() {
    if (!quiz || !quiz.judged || quiz.judged.correct) return;
    const judged = quiz.judged;
    const now = Date.now();
    const record = ensureQState(judged.item.q.id, now);
    applyCorrect(record, now, true);

    const index = quiz.pending.indexOf(judged.item.q.id);
    if (index >= 0) quiz.pending.splice(index, 1);

    quiz.correct += 1;
    quiz.wrongIds.delete(judged.item.q.id);
    quiz.wrongLog.delete(judged.item.q.id);
    judged.correct = true;
    judged.manual = true;
    judged.guessed = false;

    saveState();
    renderAnswered();
    updateProgress();
    updateDock();
  }

  // 答对之后发现是蒙的：回到作答前的状态，按答错重记
  function markAsGuessed() {
    if (!quiz || !quiz.judged) return;
    const judged = quiz.judged;
    if (!judged.correct || judged.manual || judged.guessed) return;

    const id = judged.item.q.id;
    const now = Date.now();
    const record = ensureQState(id, now);
    if (judged.snapshot) {
      Object.keys(record).forEach(function (key) {
        delete record[key];
      });
      Object.assign(record, judged.snapshot);
    }
    applyWrong(record, now);

    quiz.correct = Math.max(0, quiz.correct - 1);
    quiz.wrongIds.add(id);
    quiz.wrongLog.set(id, judged.parsed ? choiceLogValue(judged.parsed, String(judged.raw)) : String(judged.raw));
    requeueQuestion(id);

    judged.correct = false;
    judged.guessed = true;

    saveState();
    showToast('已按「蒙的」记为答错');
    renderAnswered();
    updateProgress();
    updateDock();
  }

  function nextQuestion() {
    if (!quiz) return;
    if (!quiz.pending.length) {
      quiz.judged = null;
      renderComplete();
      updateProgress();
      updateDock();
      return;
    }
    quiz.judged = null;
    renderQuestion();
    updateProgress();
    updateDock();
  }

  function scopeMastered() {
    if (!quiz) return 0;
    return quiz.items.filter(function (item) {
      const record = readQState(item.q.id);
      return !!(record && record.mastered);
    }).length;
  }

  function reviewItemHtml(item) {
    const raw = quiz.wrongLog.get(item.q.id);
    const stem = String(item.q.question || '').split('\n')[0].trim();
    const preview = stem.length > 48 ? stem.slice(0, 48) + '…' : stem;
    // 回顾只显示选项内容，避免和乱序后的字母对不上
    const parsed = parseChoiceOptions(item.q, false);
    const correctOption = parsed ? optionByOrigin(parsed, answerLetter(item.q)) : null;
    const answer = correctOption ? correctOption.text : formatAnswer(item.q.answer);
    const yourAnswer = raw && typeof raw === 'object'
      ? (raw.text || '未作答')
      : (raw == null || raw === '' ? '未作答' : String(raw));
    const explanation = (item.q.explanation && item.q.explanation.trim())
      ? item.q.explanation.trim()
      : '正确答案是：' + answer;
    return (
      '<li class="review-item">' +
        '<details>' +
          '<summary>' +
            '<span class="review-stem">' + esc(preview) + '</span>' +
            '<span class="chip">' + esc(item.chapterName) + '</span>' +
          '</summary>' +
          '<div class="review-body">' +
            '<p><span>你的答案</span>' + esc(yourAnswer) + '</p>' +
            '<p><span>正确答案</span>' + esc(answer) + '</p>' +
            '<p><span>解析</span>' + esc(explanation) + '</p>' +
          '</div>' +
        '</details>' +
      '</li>'
    );
  }

  function renderComplete() {
    if (!quiz || !stageEl) return;
    const accuracy = quiz.answered ? Math.round((quiz.correct * 100) / quiz.answered) : 0;

    if (!quiz.answered) {
      stageEl.innerHTML =
        '<article class="card done-card">' +
          '<p class="eyebrow">今日队列</p>' +
          '<h2>这个范围今天已经练完了</h2>' +
          '<p class="muted" style="margin-top:8px">没有到期复习题，也暂无可安排的新题；' +
            '到期题目会按复习间隔自动出现。</p>' +
          '<div class="btn-row">' +
            '<a class="btn btn-primary" href="#/">返回目录</a>' +
            '<a class="btn btn-ghost" href="' + quiz.backHref + '">返回上一级</a>' +
          '</div>' +
        '</article>';
      return;
    }

    const wrongItems = Array.from(quiz.wrongIds)
      .map(function (id) {
        return quiz.byId.get(id);
      })
      .filter(Boolean);
    const reviewHtml = wrongItems.length
      ? '<section class="card review-card">' +
          '<div class="card-head"><h2>本轮错题回顾</h2><span class="chip">' + wrongItems.length + ' 题</span></div>' +
          '<ul class="review-list">' + wrongItems.map(reviewItemHtml).join('') + '</ul>' +
        '</section>'
      : '';

    const summaryNote = quiz.reviewAnswered
      ? '本轮共 ' + quiz.queueSize + ' 题；另有错题复习 ' + quiz.reviewAnswered + ' 遍（不计入学习次数）。'
      : '本轮共 ' + quiz.queueSize + ' 题；错题已按规则安排当天至少 ' + REVIEW_TARGET + ' 遍复习。';

    stageEl.innerHTML =
      '<article class="card done-card">' +
        '<p class="eyebrow">本轮完成</p>' +
        '<h2>' + esc(quiz.title) + '</h2>' +
        '<div class="stat-grid">' +
          '<div class="stat"><b>' + accuracy + '%</b><span>正确率</span></div>' +
          '<div class="stat"><b>' + quiz.wrongIds.size + '</b><span>错题数</span></div>' +
          '<div class="stat"><b>' + scopeMastered() + '</b><span>已掌握</span></div>' +
          '<div class="stat"><b>' + quiz.studyAnswered + '</b><span>学习次数</span></div>' +
        '</div>' +
        '<p class="muted small" style="margin-top:12px">' + summaryNote + '</p>' +
        '<div class="btn-row">' +
          '<a class="btn btn-primary" href="#/">返回目录</a>' +
          '<a class="btn btn-ghost" href="' + quiz.backHref + '">返回上一级</a>' +
        '</div>' +
      '</article>' +
      reviewHtml;

    maybeShowDailyCheer();
  }

  // 全库今日清零时，在完成页补一张短句卡片（异步，失败不影响页面）
  function maybeShowDailyCheer() {
    if (!quiz || !quiz.answered) return;
    const currentQuiz = quiz;
    const token = renderToken;
    dailyAllDone().then(function (result) {
      if (!result || token !== renderToken || quiz !== currentQuiz || !stageEl) return;
      if (stageEl.querySelector('.daily-banner')) return;
      if (!stageEl.querySelector('.done-card')) return;
      stageEl.insertAdjacentHTML('afterbegin', cheerBannerHtml(result.total));
    }).catch(function () {
      // 鼓励语只是附加内容，加载失败时保持完成页原样
    });
  }

  /* ====================== 底部操作栏 ====================== */

  function hideDock() {
    dockEl.hidden = true;
    dockEl.innerHTML = '';
    document.body.classList.remove('has-dock');
  }

  function updateDock() {
    if (!quiz) {
      hideDock();
      return;
    }
    if (quiz.recite) {
      if (quiz.done) {
        hideDock();
        return;
      }
      const atFirst = quiz.index <= 0;
      const atLast = quiz.index >= quiz.total - 1;
      dockEl.innerHTML =
        '<div class="dock-inner">' +
          '<button class="btn btn-ghost" data-action="recite-prev" type="button"' + (atFirst ? ' disabled' : '') + '>上一题</button>' +
          '<button class="btn btn-primary" data-action="recite-next" type="button">' + (atLast ? '完成浏览' : '下一题') + '</button>' +
          '<a class="btn btn-ghost" href="#/">目录</a>' +
        '</div>';
      dockEl.hidden = false;
      document.body.classList.add('has-dock');
      return;
    }
    const nextLabel = quiz.pending.length ? '下一题' : '查看统计';
    let primary = '';
    if (quiz.judged) {
      primary = '<button class="btn btn-primary" data-action="next" type="button">' + nextLabel + '</button>';
    } else if (quiz.parsed && quiz.pending.length) {
      primary = '<button class="btn btn-primary" data-action="submit" type="button">提交答案</button>';
    }
    dockEl.innerHTML =
      '<div class="dock-inner">' +
        '<a class="btn btn-ghost" href="' + quiz.backHref + '">← 上一级</a>' +
        '<a class="btn btn-ghost" href="#/">目录</a>' +
        primary +
      '</div>';
    dockEl.hidden = false;
    document.body.classList.add('has-dock');
  }

  /* ====================== 错题本 ====================== */

  function wrongQueueCount() {
    let count = 0;
    Object.keys(state.questions).forEach(function (id) {
      const record = state.questions[id];
      if (record && record.inWrongQueue) count += 1;
    });
    return count;
  }

  function wrongTabLink(key, label, count, active) {
    return (
      '<a class="tab' + (key === active ? ' is-active' : '') + '" href="#/wrong/' + key + '">' +
      esc(label) + ' <b>' + count + '</b></a>'
    );
  }

  async function renderWrongBook(tab, token) {
    const index = await loadIndex();
    if (token !== renderToken) return;

    const results = await Promise.allSettled(
      index.subjects.map(function (subject) {
        return loadSubject(subject);
      })
    );
    if (token !== renderToken) return;

    const warnings = [];
    let items = [];
    results.forEach(function (result, i) {
      const subject = index.subjects[i];
      if (result.status === 'fulfilled') {
        items = items.concat(toItems(result.value, subject));
      } else {
        warnings.push(subject.name + '：' + (result.reason && result.reason.message ? result.reason.message : '加载失败'));
      }
    });

    const rows = items
      .map(function (item) {
        return { item: item, record: readQState(item.q.id) };
      })
      .filter(function (row) {
        return row.record && Number(row.record.wrongCount) > 0;
      });

    rows.sort(function (a, b) {
      const qa = a.record.inWrongQueue ? 1 : 0;
      const qb = b.record.inWrongQueue ? 1 : 0;
      if (qa !== qb) return qb - qa;
      const wa = Number(a.record.wrongCount) || 0;
      const wb = Number(b.record.wrongCount) || 0;
      if (wa !== wb) return wb - wa;
      return String(a.item.q.id).localeCompare(String(b.item.q.id));
    });

    const todayRows = rows.filter(function (row) {
      return row.record.inWrongQueue;
    });
    const masteredRows = rows.filter(function (row) {
      return row.record.mastered;
    });
    const activeTab = tab === 'today' || tab === 'mastered' ? tab : 'all';
    const list = activeTab === 'today' ? todayRows : activeTab === 'mastered' ? masteredRows : rows;

    const listHtml = list.map(function (row) {
      const stem = String(row.item.q.question || '').split('\n')[0].trim();
      const preview = stem.length > 42 ? stem.slice(0, 42) + '…' : stem;
      const record = row.record;
      const status = record.inWrongQueue
        ? '<span class="chip chip-warn">今日 ' + effectiveReviews(record) + '/' + REVIEW_TARGET + '</span>'
        : record.mastered
          ? '<span class="chip chip-ok">已掌握</span>'
          : '<span class="chip">已订正</span>';
      return (
        '<li class="wrong-row">' +
          '<div class="wrong-main">' +
            '<p class="wrong-stem">' + esc(preview) + '</p>' +
            '<p class="wrong-meta">' + esc(row.item.chapterName) + ' · 累计错 ' + (Number(record.wrongCount) || 0) +
              ' 次 · 最近' + (record.lastResult === 'correct' ? '答对' : '答错') + '</p>' +
          '</div>' +
          '<div class="row-side">' + status + starButton(row.item.q.id) + '</div>' +
        '</li>'
      );
    }).join('');

    let emptyText = '还没有错题记录，继续刷题吧。';
    if (activeTab === 'today') emptyText = '今天没有待复习的错题。';
    if (activeTab === 'mastered') emptyText = '还没有已掌握的错题。';

    viewEl.innerHTML =
      '<header class="page-head">' +
        '<div>' +
          '<p class="eyebrow">错题本</p>' +
          '<h1>错题复习</h1>' +
          '<p class="muted">累计错题 ' + rows.length + ' 道 · 今日待复习 ' + todayRows.length +
            ' 道 · 已掌握 ' + masteredRows.length + ' 道</p>' +
        '</div>' +
        '<a class="btn btn-ghost btn-sm" href="#/">返回目录</a>' +
      '</header>' +
      (warnings.length
        ? '<div class="banner banner-warn"><strong>部分科目加载失败</strong><ul>' +
          warnings.map(function (warning) { return '<li>' + esc(warning) + '</li>'; }).join('') +
          '</ul></div>'
        : '') +
      '<div class="btn-row" style="margin-top:0">' +
        '<a class="btn btn-primary" href="#/quiz/wrong"' +
          (todayRows.length ? '' : ' aria-disabled="true"') + '>复习今日错题（' + todayRows.length + '）</a>' +
        '<a class="btn btn-ghost" href="#/quiz/wrong-all">复习全部错题（' + rows.length + '）</a>' +
      '</div>' +
      '<nav class="tab-bar" aria-label="错题筛选">' +
        wrongTabLink('all', '全部错题', rows.length, activeTab) +
        wrongTabLink('today', '今日待复习', todayRows.length, activeTab) +
        wrongTabLink('mastered', '已掌握', masteredRows.length, activeTab) +
      '</nav>' +
      (list.length
        ? '<section class="card card-list"><ul class="wrong-list">' + listHtml + '</ul></section>'
        : '<section class="card empty-card">' + esc(emptyText) + '</section>') +
      '<p class="page-foot muted small">错题当天至少复习 ' + REVIEW_TARGET + ' 遍，且最后一遍要答对才移出今日队列。</p>';
  }

  /* ====================== 收藏夹 ====================== */

  async function renderFavorites(token) {
    const index = await loadIndex();
    if (token !== renderToken) return;

    const results = await Promise.allSettled(
      index.subjects.map(function (subject) {
        return loadSubject(subject);
      })
    );
    if (token !== renderToken) return;

    const warnings = [];
    let items = [];
    results.forEach(function (result, i) {
      const subject = index.subjects[i];
      if (result.status === 'fulfilled') {
        items = items.concat(toItems(result.value, subject));
      } else {
        warnings.push(subject.name + '：' + (result.reason && result.reason.message ? result.reason.message : '加载失败'));
      }
    });

    const byId = new Map();
    items.forEach(function (item) {
      byId.set(item.q.id, item);
    });
    const ids = Object.keys(state.bookmarks).sort(function (a, b) {
      return (state.bookmarks[b] || 0) - (state.bookmarks[a] || 0);
    });
    const rows = ids
      .map(function (id) {
        return byId.get(id);
      })
      .filter(Boolean);
    const missing = ids.length - rows.length;
    const todayCount = rows.filter(function (item) {
      const record = readQState(item.q.id);
      return !!(record && record.inWrongQueue);
    }).length;

    const listHtml = rows.map(function (item) {
      const stem = String(item.q.question || '').split('\n')[0].trim();
      const preview = stem.length > 42 ? stem.slice(0, 42) + '…' : stem;
      const record = readQState(item.q.id);
      let status = '<span class="chip">未做</span>';
      if (record && record.inWrongQueue) {
        status = '<span class="chip chip-warn">今日错题</span>';
      } else if (record && record.mastered) {
        status = '<span class="chip chip-ok">已掌握</span>';
      } else if (record && Number(record.attempts) > 0) {
        status = '<span class="chip">已学</span>';
      }
      const wrongPart = record && Number(record.wrongCount)
        ? ' · 累计错 ' + (Number(record.wrongCount) || 0) + ' 次'
        : '';
      return (
        '<li class="wrong-row">' +
          '<div class="wrong-main">' +
            '<p class="wrong-stem">' + esc(preview) + '</p>' +
            '<p class="wrong-meta">' + esc(item.chapterName) + wrongPart + '</p>' +
          '</div>' +
          '<div class="row-side">' + status + starButton(item.q.id) + '</div>' +
        '</li>'
      );
    }).join('');

    viewEl.innerHTML =
      '<header class="page-head">' +
        '<div>' +
          '<p class="eyebrow">收藏夹</p>' +
          '<h1>重点标记</h1>' +
          '<p class="muted">已收藏 ' + rows.length + ' 道' +
            (todayCount ? ' · 其中今日错题 ' + todayCount + ' 道' : '') + '</p>' +
        '</div>' +
        '<a class="btn btn-ghost btn-sm" href="#/">返回目录</a>' +
      '</header>' +
      (warnings.length
        ? '<div class="banner banner-warn"><strong>部分科目加载失败</strong><ul>' +
          warnings.map(function (warning) { return '<li>' + esc(warning) + '</li>'; }).join('') +
          '</ul></div>'
        : '') +
      (rows.length
        ? '<div class="btn-row">' +
            '<a class="btn btn-primary" href="#/quiz/fav">复习收藏题（' + rows.length + '）</a>' +
            '<a class="btn btn-ghost" href="#/wrong">打开错题本</a>' +
          '</div>'
        : '') +
      (missing
        ? '<p class="muted small" style="margin-top:10px">另有 ' + missing +
          ' 道收藏题已不在题库里（题库更新时被删除），不会计入统计。</p>'
        : '') +
      (rows.length
        ? '<section class="card card-list"><ul class="wrong-list">' + listHtml + '</ul></section>'
        : '<section class="card empty-card">还没有收藏的题。<br>做题时点题目右上角的 ☆ 就能收藏，适合标记「总记不住」的题。</section>') +
      '<p class="page-foot muted small">收藏只记录题号，题库更新后题目和解析会自动跟着变。</p>';
  }

  /* ====================== 备份 / 恢复 ====================== */

  let backupView = { info: null, error: '', replacePending: false, done: '' };

  function formatDateTime(ts) {
    const date = new Date(ts);
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
      ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  function backupFileName() {
    const date = new Date();
    return 'fuxi-backup-' + date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) +
      '-' + pad(date.getHours()) + pad(date.getMinutes()) + '.json';
  }

  function backupPayload() {
    return {
      app: 'fuxi',
      kind: 'quiz-backup',
      version: 2,
      exportedAt: new Date().toISOString(),
      questions: state.questions,
      bookmarks: state.bookmarks,
    };
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 6000);
  }

  function exportBackup() {
    const payload = backupPayload();
    const text = JSON.stringify(payload, null, 2);
    downloadBlob(new Blob([text], { type: 'application/json' }), backupFileName());
    showToast('已导出 ' + Object.keys(payload.questions).length + ' 条记录');
  }

  function shareBackup() {
    const name = backupFileName();
    const text = JSON.stringify(backupPayload(), null, 2);
    if (!navigator.share || !navigator.canShare) {
      showToast('这个浏览器不支持分享文件，请用「导出备份文件」');
      return;
    }
    let file = null;
    try {
      file = new File([text], name, { type: 'application/json' });
    } catch (err) {
      file = null;
    }
    if (!file || !navigator.canShare({ files: [file] })) {
      showToast('这个浏览器不支持分享文件，请用「导出备份文件」');
      return;
    }
    navigator.share({ files: [file], title: '复习刷题备份' }).catch(function () {
      // 用户取消分享，不用提示
    });
  }

  function readFileText(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () {
        resolve(String(reader.result || ''));
      };
      reader.onerror = function () {
        reject(new Error('读不出这个文件，请确认它是导出的 JSON。'));
      };
      reader.readAsText(file);
    });
  }

  function parseBackup(text) {
    let data;
    try {
      data = JSON.parse(String(text || '').replace(/^\uFEFF/, ''));
    } catch (err) {
      throw new Error('这不是有效的 JSON 文件。');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('文件内容不是备份格式。');
    }
    const source = data.questions;
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      throw new Error('备份里没有 questions 字段，可能不是本应用导出的文件。');
    }
    const ids = Object.keys(source);
    if (!ids.length) throw new Error('备份里没有任何学习记录。');
    if (ids.length > 20000) throw new Error('备份里的记录太多，已停止导入。');

    const questions = {};
    ids.forEach(function (id) {
      if (!isValidId(id)) return;
      const record = sanitizeRecord(source[id]);
      if (record) questions[id] = record;
    });
    const count = Object.keys(questions).length;
    if (!count) throw new Error('备份里没有可识别的题目记录。');

    const bookmarks = sanitizeBookmarks(data.bookmarks);
    const exportedAt = Number(Date.parse(data.exportedAt));
    return {
      questions: questions,
      bookmarks: bookmarks,
      count: count,
      bookmarkCount: Object.keys(bookmarks).length,
      exportedAt: exportedAt > 0 ? exportedAt : 0,
    };
  }

  function onFileChange(event) {
    const input = event.target;
    if (!input || input.id !== 'import-file') return;
    const file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      backupView = { info: null, error: '文件太大（超过 8MB），不像是本应用的备份。', replacePending: false, done: '' };
      renderBackup();
      return;
    }
    readFileText(file)
      .then(function (text) {
        backupView = { info: parseBackup(text), error: '', replacePending: false, done: '' };
        renderBackup();
      })
      .catch(function (err) {
        backupView = {
          info: null,
          error: err && err.message ? err.message : '读取文件失败。',
          replacePending: false,
          done: '',
        };
        renderBackup();
      });
    input.value = '';
  }

  function applyBackup(mode) {
    const info = backupView.info;
    if (!info) return;

    const before = Object.keys(state.questions).length;
    let added = 0;
    let updated = 0;
    let kept = 0;

    if (mode === 'replace') {
      state.questions = info.questions;
    } else {
      Object.keys(info.questions).forEach(function (id) {
        const incoming = info.questions[id];
        const current = state.questions[id];
        if (!current) {
          state.questions[id] = incoming;
          added += 1;
          return;
        }
        const currentAt = Number(current.lastAnsweredAt) || 0;
        const incomingAt = Number(incoming.lastAnsweredAt) || 0;
        if (
          incomingAt > currentAt ||
          (incomingAt === currentAt && (Number(incoming.attempts) || 0) > (Number(current.attempts) || 0))
        ) {
          state.questions[id] = incoming;
          updated += 1;
        } else {
          kept += 1;
        }
      });
    }

    let favAdded = 0;
    Object.keys(info.bookmarks).forEach(function (id) {
      if (!state.bookmarks[id]) {
        state.bookmarks[id] = info.bookmarks[id];
        favAdded += 1;
      }
    });

    saveState();
    backupView = {
      info: null,
      error: '',
      replacePending: false,
      done: mode === 'replace'
        ? '已用备份替换：本机原有 ' + before + ' 条记录，现在是 ' + Object.keys(state.questions).length +
          ' 条，收藏新增 ' + favAdded + ' 道。'
        : '已合并：新增 ' + added + ' 条、更新 ' + updated + ' 条、保留本机较新的 ' + kept +
          ' 条，收藏新增 ' + favAdded + ' 道。',
    };
    renderBackup();
  }

  function renderBackup() {
    const records = Object.keys(state.questions).length;
    const favs = bookmarkCount();
    const info = backupView.info;

    let panel = '';
    if (backupView.error) {
      panel =
        '<div class="banner banner-warn" style="margin-top:12px"><strong>无法导入</strong>' +
          '<p>' + esc(backupView.error) + '</p></div>';
    } else if (info) {
      const modeHint = backupView.replacePending
        ? '<p class="import-warn">替换会用备份整份覆盖本机记录：现有 ' + records +
            ' 条会被清掉（收藏会合并保留）。确定吗？</p>' +
          '<div class="btn-row">' +
            '<button class="btn btn-danger" data-action="import-replace-confirm" type="button">确认替换</button>' +
            '<button class="btn btn-ghost" data-action="import-cancel" type="button">取消</button>' +
          '</div>'
        : '<div class="btn-row">' +
            '<button class="btn btn-primary" data-action="import-merge" type="button">合并导入</button>' +
            '<button class="btn btn-ghost" data-action="import-replace" type="button">替换本机</button>' +
          '</div>' +
          '<p class="muted small" style="margin-top:8px">' +
            '合并：同一道题取最近作答的那条记录，收藏取并集。替换：本机进度整份换成备份。</p>';
      panel =
        '<div class="import-box">' +
          '<p class="import-title">已读取备份</p>' +
          '<ul class="import-facts">' +
            '<li>导出时间：' + esc(info.exportedAt ? formatDateTime(info.exportedAt) : '未标注') + '</li>' +
            '<li>题目记录：' + info.count + ' 条</li>' +
            '<li>收藏：' + info.bookmarkCount + ' 道</li>' +
          '</ul>' +
          modeHint +
        '</div>';
    }

    viewEl.innerHTML =
      '<header class="page-head">' +
        '<div>' +
          '<p class="eyebrow">数据备份</p>' +
          '<h1>导出 / 导入</h1>' +
          '<p class="muted">换手机或重装浏览器前导出一份，新设备上导入即可恢复进度和收藏</p>' +
        '</div>' +
        '<a class="btn btn-ghost btn-sm" href="#/">返回目录</a>' +
      '</header>' +
      (backupView.done
        ? '<div class="banner banner-done">' + esc(backupView.done) + '</div>'
        : '') +
      '<section class="card">' +
        '<div class="card-head"><h2>本机进度</h2><span class="chip">' + records + ' 条记录</span></div>' +
        '<p class="muted small">题目记录 ' + records + ' 条 · 收藏 ' + favs + ' 道' +
          (state.updatedAt ? ' · 最近更新 ' + esc(formatDateTime(state.updatedAt)) : '') + '</p>' +
        '<div class="btn-row">' +
          '<button class="btn btn-primary" data-action="export" type="button">导出备份文件</button>' +
          (typeof navigator.share === 'function'
            ? '<button class="btn btn-ghost" data-action="share" type="button">分享 / 存到「文件」</button>'
            : '') +
        '</div>' +
        '<p class="muted small" style="margin-top:10px">文件名类似 fuxi-backup-20261130-1902.json。' +
          '备份只包含学习记录和收藏，不含题库；iOS 上如果没弹出下载，用旁边的分享按钮存到「文件」。</p>' +
      '</section>' +
      '<section class="card">' +
        '<div class="card-head"><h2>导入备份</h2><span class="chip">JSON</span></div>' +
        '<p class="muted small">选择之前导出的备份文件，先预览再决定合并还是替换。</p>' +
        '<input id="import-file" class="file-input" type="file" accept="application/json,.json">' +
        '<label class="btn btn-ghost btn-block file-label" for="import-file">选择备份文件</label>' +
        panel +
      '</section>' +
      '<p class="page-foot muted small">导入只影响本机浏览器，不会上传任何数据。</p>';
  }

  /* ====================== 统计页 ====================== */

  async function renderStats(token) {
    const index = await loadIndex();
    if (token !== renderToken) return;

    const rows = index.subjects.map(function (subject) {
      return {
        subject: subject,
        total: Number(subject.questionCount) || 0,
        agg: aggregateByPrefix(subject.id),
      };
    });

    const sum = rows.reduce(
      function (acc, row) {
        acc.total += row.total;
        acc.studied += row.agg.studied;
        acc.mastered += row.agg.mastered;
        acc.due += row.agg.due;
        acc.wrongQueue += row.agg.wrongQueue;
        acc.correct += row.agg.correct;
        acc.attempts += row.agg.attempts;
        return acc;
      },
      { total: 0, studied: 0, mastered: 0, due: 0, wrongQueue: 0, correct: 0, attempts: 0 }
    );
    const accuracy = sum.attempts ? Math.round((sum.correct * 100) / sum.attempts) + '%' : '—';

    const list = rows.map(function (row) {
      const progress = pct(row.agg.studied, row.total);
      return (
        '<li class="stat-item" style="display:block">' +
          '<div style="display:flex;justify-content:space-between;gap:12px;align-items:baseline">' +
            '<h3>' + esc(row.subject.name) + '</h3>' +
            '<span class="muted small">' + row.agg.studied + ' / ' + row.total + ' 题</span>' +
          '</div>' +
          '<p class="muted small" style="margin-top:4px">已掌握 ' + row.agg.mastered +
            ' · 今日待复习 ' + row.agg.due + ' · 错题队列 ' + row.agg.wrongQueue +
            ' · 正确率 ' + (row.agg.attempts ? row.agg.accuracy + '%' : '—') + '</p>' +
          '<div class="bar" style="margin-top:8px" aria-hidden="true"><span style="width:' + progress + '%"></span></div>' +
        '</li>'
      );
    }).join('');

    viewEl.innerHTML =
      '<header class="page-head">' +
        '<div>' +
          '<p class="eyebrow">学习统计</p>' +
          '<h1>进度总览</h1>' +
          '<p class="muted">只读取本浏览器保存的记忆状态，不会同步到其他设备</p>' +
        '</div>' +
        '<div class="head-actions">' +
          '<a class="btn btn-ghost btn-sm" href="#/wrong">错题本</a>' +
          '<a class="btn btn-ghost btn-sm" href="#/favorites">收藏夹（' + bookmarkCount() + '）</a>' +
          '<a class="btn btn-ghost btn-sm" href="#/backup">备份</a>' +
          '<a class="btn btn-ghost btn-sm" href="#/">返回目录</a>' +
        '</div>' +
      '</header>' +
      '<section class="card">' +
        '<div class="stat-grid" style="grid-template-columns:repeat(2,minmax(0,1fr))">' +
          '<div class="stat"><b>' + sum.total + '</b><span>总题数</span></div>' +
          '<div class="stat"><b>' + sum.studied + '</b><span>已学</span></div>' +
          '<div class="stat"><b>' + sum.mastered + '</b><span>已掌握</span></div>' +
          '<div class="stat"><b>' + sum.due + '</b><span>今日待复习</span></div>' +
          '<div class="stat"><b>' + sum.wrongQueue + '</b><span>今日错题队列</span></div>' +
          '<div class="stat"><b>' + accuracy + '</b><span>总正确率</span></div>' +
        '</div>' +
      '</section>' +
      '<section class="card">' +
        '<div class="card-head"><h2>按科目</h2><span class="chip">' + rows.length + ' 个科目</span></div>' +
        '<ul class="stat-list">' + list + '</ul>' +
      '</section>' +
      '<section class="card">' +
        '<div class="card-head"><h2>数据备份</h2><span class="chip">本机</span></div>' +
        '<p class="muted small">换手机或重装浏览器前，先导出一份 JSON；新设备上导入即可恢复进度和收藏。</p>' +
        '<div class="btn-row"><a class="btn btn-ghost" href="#/backup">备份 / 恢复</a></div>' +
      '</section>' +
      '<p class="page-foot muted small">题库更新后，已删除题目的旧记录不会计入统计；如需清空请到题库管理页重置。</p>';
  }

  /* ====================== 错误 / 空状态 ====================== */

  function renderError(message) {
    if (window.location.protocol === 'file:') {
      renderFileNotice();
      return;
    }
    viewEl.innerHTML =
      '<header class="page-head">' +
        '<div><p class="eyebrow">出错了</p><h1>题库没能加载</h1></div>' +
        '<a class="btn btn-ghost btn-sm" href="#/">返回目录</a>' +
      '</header>' +
      '<section class="card error-card">' +
        '<p class="error-title">加载失败</p>' +
        '<p class="error-msg">' + esc(message) + '</p>' +
        '<p class="muted small" style="margin-top:10px">请确认 data/index.json 与各科目文件存在、JSON 格式正确，并通过本地 HTTP 服务器访问。</p>' +
        '<div class="btn-row">' +
          '<button class="btn btn-primary" data-action="reload" type="button">重新加载</button>' +
          '<a class="btn btn-ghost" href="#/">返回目录</a>' +
        '</div>' +
      '</section>';
  }

  function renderFileNotice() {
    viewEl.innerHTML =
      '<header class="page-head">' +
        '<div><p class="eyebrow">无法加载题库</p><h1>请通过本地 HTTP 服务器打开此页面</h1></div>' +
      '</header>' +
      '<section class="card error-card">' +
        '<p>当前地址以 <code>file://</code> 开头，浏览器会拦截读取 data/ 目录下的 JSON 文件。</p>' +
        '<p class="muted" style="margin-top:10px">在项目文件夹中启动任意静态文件服务器，例如：</p>' +
        '<pre class="notice" style="white-space:pre-wrap">python -m http.server 8000</pre>' +
        '<p class="muted">然后访问 <code>http://localhost:8000/</code> 即可。</p>' +
      '</section>';
  }

  function renderMessage(title, message) {
    viewEl.innerHTML =
      '<header class="page-head"><div><p class="eyebrow">提示</p><h1>' + esc(title) + '</h1></div></header>' +
      '<section class="card empty-card"><p>' + esc(message) + '</p>' +
        '<div class="btn-row"><a class="btn btn-primary" href="#/">返回目录</a></div>' +
      '</section>';
  }

  function renderNotFound() {
    renderMessage('页面不存在', '这个地址没有对应的页面，请从目录重新进入。');
  }

  /* ====================== 交互绑定 ====================== */

  function onClick(event) {
    const node = event.target;
    if (!node || !node.closest) return;
    const actionEl = node.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-action');

    if (action === 'reload') {
      window.location.reload();
      return;
    }
    if (action === 'retry-subject') {
      const sid = actionEl.getAttribute('data-sid') || '';
      if (sid) {
        cache.subjects.delete(sid);
        cache.failures.delete(sid);
      }
      route();
      return;
    }
    if (action === 'toggle-recite') {
      const next = !reciteEnabled();
      if (setReciteEnabled(next)) {
        showToast(next ? '背题模式已开启' : '背题模式已关闭');
        route();
      }
      return;
    }
    if (action === 'fav') {
      const id = actionEl.getAttribute('data-id') || '';
      const result = toggleBookmark(id);
      if (result === 'on') showToast('已收藏');
      else if (result === 'off') showToast('已取消收藏');
      syncStarButtons(id);
      if (parseRoute().name === 'favorites') route();
      return;
    }
    if (action === 'export') {
      exportBackup();
      return;
    }
    if (action === 'share') {
      shareBackup();
      return;
    }
    if (action === 'import-merge') {
      applyBackup('merge');
      return;
    }
    if (action === 'import-replace') {
      backupView.replacePending = true;
      renderBackup();
      return;
    }
    if (action === 'import-replace-confirm') {
      applyBackup('replace');
      return;
    }
    if (action === 'import-cancel') {
      backupView.replacePending = false;
      renderBackup();
      return;
    }
    if (!quiz) return;
    if (quiz.recite) {
      if (action === 'recite-next') reciteNext();
      else if (action === 'recite-prev') recitePrev();
      else if (action === 'recite-restart') reciteRestart();
      return;
    }
    if (action === 'pick') pickOption(actionEl.getAttribute('data-letter') || '');
    else if (action === 'submit') submitAnswer();
    else if (action === 'next') nextQuestion();
    else if (action === 'mark-correct') markAsCorrect();
    else if (action === 'guessed') markAsGuessed();
  }

  function onKeydown(event) {
    if (!quiz) return;
    const node = event.target;

    if (quiz.recite) {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault();
        recitePrev();
        return;
      }
      if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        event.preventDefault();
        reciteNext();
        return;
      }
      if (event.key === 'Enter') {
        // 焦点在按钮/链接上时交给浏览器点击，避免一次回车翻两题
        if (node && node.closest && node.closest('a, button, input, textarea, select')) return;
        event.preventDefault();
        reciteNext();
      }
      return;
    }

    if (quiz.judged) return;

    if (node && node.id === 'answer-input') {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        submitAnswer();
      }
      return;
    }

    if (!quiz.parsed || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;

    const key = String(event.key || '').toUpperCase();
    let letter = '';
    if (/^[A-F]$/.test(key)) {
      letter = key;
    } else if (/^[1-6]$/.test(key)) {
      const option = quiz.parsed.options[Number(key) - 1];
      if (option) letter = option.letter;
    }
    if (letter) {
      event.preventDefault();
      pickOption(letter);
      return;
    }

    if (event.key === 'Enter') {
      const isOption = !!(node && node.closest && node.closest('.option'));
      const isBody = !node || node === document.body;
      if (isOption || isBody) {
        event.preventDefault();
        submitAnswer();
      }
    }
  }

  function onStorage(event) {
    if (event.key === STORAGE_KEY || event.key === null) {
      state = loadState();
    }
    if (event.key === RECITE_KEY) {
      route();
    }
  }

  function init() {
    if (!window.location.hash || window.location.hash === '#') {
      try {
        window.history.replaceState(null, '', '#/');
      } catch (err) {
        // 部分环境不允许修改历史记录，忽略即可
      }
    }

    document.addEventListener('click', onClick);
    document.addEventListener('change', onFileChange);
    document.addEventListener('keydown', onKeydown);
    window.addEventListener('hashchange', route);
    window.addEventListener('storage', onStorage);

    if (window.location.protocol === 'file:') {
      renderFileNotice();
      return;
    }
    route();
  }

  init();
})();
