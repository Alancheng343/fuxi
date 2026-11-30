'use strict';

/* ==========================================================================
   题库管理页 —— 合并题库与本地学习状态、搜索 / 筛选 / 排序 / 分页 / 导出
   只读取与重置学习状态，不修改题库内容。
   ========================================================================== */

(function () {
  const STORAGE_KEY = 'quiz_state_v1';
  const PAGE_SIZE = 50;
  const REVIEW_TARGET = 3;
  const TYPES = ['选择题', '填空题', '判断题', '简答题', '名词解释', '计算题', '其他'];
  const MEMORY_OPTIONS = [
    ['all', '全部'],
    ['new', '未学习'],
    ['learning', '学习中'],
    ['mastered', '已掌握'],
    ['due', '今日到期'],
    ['wrong', '今日错题队列'],
    ['everWrong', '曾答错'],
  ];
  const COLUMNS = [
    { key: '', label: 'ID' },
    { key: 'subject', label: '科目' },
    { key: 'chapter', label: '章节' },
    { key: 'type', label: '类型' },
    { key: '', label: '题目' },
    { key: '', label: '答案' },
    { key: '', label: '解析' },
    { key: 'stage', label: '阶段' },
    { key: 'streak', label: '连续答对' },
    { key: 'wrong', label: '错误次数' },
    { key: 'next', label: '下次复习时间' },
    { key: '', label: '今日错题队列' },
    { key: '', label: '已掌握' },
    { key: 'result', label: '最近结果' },
  ];

  function byId(id) {
    return document.getElementById(id);
  }

  const els = {
    totalCount: byId('total-count'),
    loadErrors: byId('load-errors'),
    search: byId('search'),
    sortKey: byId('sort-key'),
    sortDir: byId('sort-dir'),
    filterSubject: byId('filter-subject'),
    filterChapter: byId('filter-chapter'),
    filterType: byId('filter-type'),
    filterMemory: byId('filter-memory'),
    statBar: byId('stat-bar'),
    tableWrap: byId('table-wrap'),
    pagination: byId('pagination'),
    exportSubject: byId('export-subject'),
    exportFormat: byId('export-format'),
    exportBtn: byId('export-btn'),
    exportStatus: byId('export-status'),
    resetFiltered: byId('reset-filtered'),
    resetAll: byId('reset-all'),
    resetStatus: byId('reset-status'),
  };

  const app = {
    index: null,
    subjectData: new Map(),
    rows: [],
    filtered: [],
    page: 1,
    sortKey: 'subject',
    sortDir: 'asc',
    state: emptyState(),
  };

  /* ====================== 工具 ====================== */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function formatDay(ts) {
    const date = new Date(ts);
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function formatDateTime(ts) {
    const date = new Date(ts);
    return formatDay(ts) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  function todayKey() {
    return formatDay(Date.now());
  }

  function effectiveReviews(state) {
    if (!state || !state.inWrongQueue) return 0;
    if (state.reviewDate !== todayKey()) return 0;
    return Math.min(REVIEW_TARGET, Math.max(0, Number(state.reviewsToday) || 0));
  }

  function formatAnswer(answer) {
    return String(answer == null ? '' : answer).split(/[|｜]/).join(' / ');
  }

  function preview(text, max) {
    const value = String(text == null ? '' : text);
    return value.length > max ? value.slice(0, max) + '…' : value;
  }

  function csvCell(value) {
    return '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"';
  }

  function wait(ms) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, ms);
    });
  }

  function setStatus(element, message, isError) {
    if (!element) return;
    element.textContent = message || '';
    element.classList.toggle('is-error', !!isError);
  }

  /* ====================== 本地状态 ====================== */

  function emptyState() {
    return { version: 2, updatedAt: 0, questions: {}, bookmarks: {} };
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
        bookmarks:
          data.bookmarks && typeof data.bookmarks === 'object' && !Array.isArray(data.bookmarks)
            ? data.bookmarks
            : {},
      };
    } catch (err) {
      return emptyState();
    }
  }

  function saveState() {
    app.state.updatedAt = Date.now();
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(app.state));
      return true;
    } catch (err) {
      return false;
    }
  }

  /* ====================== 加载题库 ====================== */

  function fetchJson(path) {
    return fetch(path, { cache: 'no-cache' }).then(
      function (response) {
        if (!response.ok) {
          throw new Error('加载 ' + path + ' 失败（HTTP ' + response.status + '）。');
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
        throw new Error('无法读取 ' + path + '，请通过本地 HTTP 服务器访问。');
      }
    );
  }

  async function init() {
    fillStaticOptions();

    if (window.location.protocol === 'file:') {
      renderFileNotice();
      return;
    }

    try {
      const index = await fetchJson('data/index.json');
      if (!index || !Array.isArray(index.subjects) || !index.subjects.length) {
        throw new Error('data/index.json 格式错误：需要非空的 subjects 数组。');
      }
      app.index = index;

      const results = await Promise.allSettled(
        index.subjects.map(function (subject) {
          return fetchJson('data/' + subject.file).then(function (data) {
            return { subject: subject, data: data };
          });
        })
      );

      const rows = [];
      const errors = [];
      results.forEach(function (result, i) {
        const subject = index.subjects[i];
        if (result.status === 'rejected') {
          errors.push(subject.name + '：' + (result.reason && result.reason.message ? result.reason.message : '加载失败'));
          return;
        }
        const data = result.value.data;
        if (!data || !Array.isArray(data.questions) || !Array.isArray(data.chapters)) {
          errors.push(subject.name + '：' + subject.file + ' 结构错误（缺少 chapters 或 questions）。');
          return;
        }
        const chapterNames = new Map();
        data.chapters.forEach(function (chapter) {
          chapterNames.set(chapter.id, chapter.name);
        });
        app.subjectData.set(subject.id, data);

        data.questions.forEach(function (question) {
          rows.push({
            id: question.id,
            subjectId: subject.id,
            subjectName: subject.name,
            chapterId: question.chapter,
            chapterName: chapterNames.get(question.chapter) || question.chapter,
            type: TYPES.indexOf(question.type) >= 0 ? question.type : '其他',
            question: question.question || '',
            answer: question.answer || '',
            explanation: question.explanation || '',
            st: null,
          });
        });
      });

      app.rows = rows;
      app.state = loadState();
      els.totalCount.textContent = String(rows.length);

      fillSubjectOptions();
      updateChapterOptions();
      fillExportSubjects();

      if (errors.length) {
        els.loadErrors.innerHTML =
          '<div class="banner banner-warn"><strong>部分科目加载失败</strong><ul>' +
          errors.map(function (message) {
            return '<li>' + esc(message) + '</li>';
          }).join('') +
          '</ul></div>';
      }

      refresh();
    } catch (err) {
      renderFatal(err);
    }
  }

  function fillStaticOptions() {
    els.filterType.innerHTML =
      '<option value="all">全部类型</option>' +
      TYPES.map(function (type) {
        return '<option value="' + esc(type) + '">' + esc(type) + '</option>';
      }).join('');

    els.filterMemory.innerHTML = MEMORY_OPTIONS.map(function (item) {
      return '<option value="' + esc(item[0]) + '">' + esc(item[1]) + '</option>';
    }).join('');
  }

  function fillSubjectOptions() {
    const subjects = app.index ? app.index.subjects : [];
    els.filterSubject.innerHTML =
      '<option value="all">全部科目</option>' +
      subjects.map(function (subject) {
        return '<option value="' + esc(subject.id) + '">' + esc(subject.name) + '</option>';
      }).join('');
  }

  function fillExportSubjects() {
    const subjects = app.index ? app.index.subjects : [];
    els.exportSubject.innerHTML =
      '<option value="all">全部科目（分文件）</option>' +
      subjects.map(function (subject) {
        return '<option value="' + esc(subject.id) + '">' + esc(subject.name) + '（' + (Number(subject.questionCount) || 0) + ' 题）</option>';
      }).join('');
  }

  function updateChapterOptions() {
    if (!app.index) {
      els.filterChapter.innerHTML = '<option value="all">全部章节</option>';
      return;
    }
    const subjectId = els.filterSubject.value || 'all';
    let options = '<option value="all">全部章节</option>';

    if (subjectId === 'all') {
      app.index.subjects.forEach(function (subject) {
        const data = app.subjectData.get(subject.id);
        if (!data) return;
        data.chapters.forEach(function (chapter) {
          options +=
            '<option value="' + esc(subject.id + '::' + chapter.id) + '">' +
            esc(subject.name + ' · ' + chapter.name) +
            '</option>';
        });
      });
    } else {
      const data = app.subjectData.get(subjectId);
      if (data) {
        data.chapters.forEach(function (chapter) {
          options +=
            '<option value="' + esc(subjectId + '::' + chapter.id) + '">' + esc(chapter.name) + '</option>';
        });
      }
    }
    els.filterChapter.innerHTML = options;
  }

  /* ====================== 筛选 / 排序 ====================== */

  function readFilters() {
    return {
      q: String(els.search.value || '').trim().toLowerCase(),
      subject: els.filterSubject.value || 'all',
      chapter: els.filterChapter.value || 'all',
      type: els.filterType.value || 'all',
      memory: els.filterMemory.value || 'all',
    };
  }

  function matchMemory(state, key) {
    if (key === 'all') return true;
    const studied = !!(state && Number(state.attempts) > 0);
    if (key === 'new') return !studied;
    if (!studied) return false;

    const now = Date.now();
    if (key === 'learning') return !state.mastered;
    if (key === 'mastered') return !!state.mastered;
    if (key === 'due') return (Number(state.nextReviewAt) || 0) <= now;
    if (key === 'wrong') return !!state.inWrongQueue;
    if (key === 'everWrong') return Number(state.wrongCount) > 0;
    return true;
  }

  function matches(row, filters) {
    if (filters.subject !== 'all' && row.subjectId !== filters.subject) return false;
    if (filters.chapter !== 'all' && row.subjectId + '::' + row.chapterId !== filters.chapter) return false;
    if (filters.type !== 'all' && row.type !== filters.type) return false;
    if (filters.q) {
      const haystack = (row.question + '\n' + row.answer + '\n' + row.explanation).toLowerCase();
      if (haystack.indexOf(filters.q) === -1) return false;
    }
    return matchMemory(row.st, filters.memory);
  }

  const SORTERS = {
    subject: function (row) { return row.subjectName; },
    chapter: function (row) { return row.chapterName; },
    type: function (row) { return row.type; },
    stage: function (row) { return row.st ? Number(row.st.stage) || 0 : -1; },
    streak: function (row) { return row.st ? Number(row.st.correctStreak) || 0 : -1; },
    wrong: function (row) { return row.st ? Number(row.st.wrongCount) || 0 : -1; },
    next: function (row) {
      return row.st && row.st.nextReviewAt ? Number(row.st.nextReviewAt) : Number.MAX_SAFE_INTEGER;
    },
    result: function (row) {
      if (!row.st || !row.st.lastResult) return 0;
      return row.st.lastResult === 'correct' ? 2 : 1;
    },
  };

  function sortRows() {
    const direction = app.sortDir === 'asc' ? 1 : -1;
    const getter = SORTERS[app.sortKey] || SORTERS.subject;
    app.filtered.sort(function (a, b) {
      const left = getter(a);
      const right = getter(b);
      let compare;
      if (typeof left === 'number' && typeof right === 'number') {
        compare = left - right;
      } else {
        compare = String(left).localeCompare(String(right), 'zh-Hans-CN');
      }
      if (compare === 0) compare = a.id.localeCompare(b.id);
      return compare * direction;
    });
  }

  function applyStates() {
    app.rows.forEach(function (row) {
      row.st = app.state.questions[row.id] || null;
    });
  }

  function refresh() {
    app.state = loadState();
    applyStates();
    const filters = readFilters();
    app.filtered = app.rows.filter(function (row) {
      return matches(row, filters);
    });
    sortRows();

    const totalPages = Math.max(1, Math.ceil(app.filtered.length / PAGE_SIZE));
    if (app.page > totalPages) app.page = totalPages;
    if (app.page < 1) app.page = 1;

    renderStatBar();
    renderTable();
    renderPagination();
  }

  /* ====================== 渲染 ====================== */

  function renderStatBar() {
    const now = Date.now();
    let mastered = 0;
    let due = 0;
    let wrongQueue = 0;

    app.filtered.forEach(function (row) {
      const state = row.st;
      if (!state || !Number(state.attempts)) return;
      if (state.mastered) mastered += 1;
      if (state.inWrongQueue) wrongQueue += 1;
      if (state.inWrongQueue || (Number(state.nextReviewAt) || 0) <= now) due += 1;
    });

    els.statBar.innerHTML =
      '当前筛选 <b>' + app.filtered.length + '</b> 题' +
      ' · 已掌握 <b>' + mastered + '</b>' +
      ' · 今日到期 <b>' + due + '</b>' +
      ' · 错题队列 <b>' + wrongQueue + '</b>';
  }

  function headCells() {
    return COLUMNS.map(function (column) {
      if (!column.key) return '<th scope="col">' + esc(column.label) + '</th>';
      const active = app.sortKey === column.key;
      const dir = active ? (app.sortDir === 'asc' ? '↑' : '↓') : '';
      return (
        '<th scope="col" class="sortable' + (active ? ' is-active' : '') + '" data-sort="' + column.key + '"' +
        (active ? ' data-dir="' + dir + '"' : '') + '>' + esc(column.label) + '</th>'
      );
    }).join('');
  }

  function lastResultText(state) {
    if (!state || !state.lastResult) return '—';
    return state.lastResult === 'correct' ? '正确' : '错误';
  }

  function rowHtml(row) {
    const state = row.st;
    const studied = !!(state && Number(state.attempts));
    return (
      '<tr>' +
        '<td class="cell-id">' + esc(row.id) + '</td>' +
        '<td>' + esc(row.subjectName) + '</td>' +
        '<td>' + esc(row.chapterName) + '</td>' +
        '<td>' + esc(row.type) + '</td>' +
        '<td class="cell-text" title="' + esc(row.question) + '">' + esc(preview(row.question, 180)) + '</td>' +
        '<td class="cell-text">' + esc(formatAnswer(row.answer)) + '</td>' +
        '<td class="cell-text">' + esc(row.explanation) + '</td>' +
        '<td class="cell-center">' + (studied ? Number(state.stage) || 0 : '—') + '</td>' +
        '<td class="cell-center">' + (studied ? Number(state.correctStreak) || 0 : '—') + '</td>' +
        '<td class="cell-center">' + (studied ? Number(state.wrongCount) || 0 : '—') + '</td>' +
        '<td class="cell-center">' + (state && state.nextReviewAt ? esc(formatDateTime(state.nextReviewAt)) : '—') + '</td>' +
        '<td class="cell-center">' +
          (studied
            ? (state.inWrongQueue
                ? '<span class="chip chip-warn">是 ' + effectiveReviews(state) + '/' + REVIEW_TARGET + '</span>'
                : '否')
            : '—') +
        '</td>' +
        '<td class="cell-center">' +
          (studied ? (state.mastered ? '<span class="chip chip-ok">已掌握</span>' : '否') : '—') +
        '</td>' +
        '<td class="cell-center">' + lastResultText(state) + '</td>' +
      '</tr>'
    );
  }

  function renderTable() {
    if (!app.filtered.length) {
      els.tableWrap.innerHTML = '<p class="empty-card">没有符合当前筛选条件的题目。</p>';
      return;
    }
    const start = (app.page - 1) * PAGE_SIZE;
    const pageRows = app.filtered.slice(start, start + PAGE_SIZE);
    els.tableWrap.innerHTML =
      '<table class="admin-table">' +
        '<thead><tr>' + headCells() + '</tr></thead>' +
        '<tbody>' + pageRows.map(rowHtml).join('') + '</tbody>' +
      '</table>';
  }

  function renderPagination() {
    if (!app.filtered.length) {
      els.pagination.innerHTML = '';
      return;
    }
    const totalPages = Math.max(1, Math.ceil(app.filtered.length / PAGE_SIZE));
    els.pagination.innerHTML =
      '<span>共 ' + app.filtered.length + ' 条 · 第 ' + app.page + ' / ' + totalPages + ' 页</span>' +
      '<span style="display:flex;gap:8px">' +
        '<button class="btn btn-ghost btn-sm" type="button" data-page="prev"' + (app.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
        '<button class="btn btn-ghost btn-sm" type="button" data-page="next"' + (app.page >= totalPages ? ' disabled' : '') + '>下一页</button>' +
      '</span>';
  }

  function syncSortControls() {
    els.sortKey.value = app.sortKey;
    els.sortDir.textContent = app.sortDir === 'asc' ? '升序 ↑' : '降序 ↓';
    els.sortDir.setAttribute('aria-label', app.sortDir === 'asc' ? '当前升序，点击切换为降序' : '当前降序，点击切换为升序');
  }

  /* ====================== 导出 ====================== */

  function buildJsonFile(subject, rows) {
    const payload = {
      subject: { id: subject.id, name: subject.name },
      exportedAt: new Date().toISOString(),
      count: rows.length,
      questions: rows.map(function (row) {
        const state = row.st;
        return {
          id: row.id,
          chapter: row.chapterId,
          chapterName: row.chapterName,
          type: row.type,
          question: row.question,
          answer: row.answer,
          explanation: row.explanation,
          state: state
            ? {
                stage: Number(state.stage) || 0,
                correctStreak: Number(state.correctStreak) || 0,
                wrongCount: Number(state.wrongCount) || 0,
                nextReviewAt: Number(state.nextReviewAt) || 0,
                nextReviewAtText: state.nextReviewAt ? formatDateTime(state.nextReviewAt) : '',
                lastResult: state.lastResult || null,
                inWrongQueue: !!state.inWrongQueue,
                mastered: !!state.mastered,
              }
            : null,
        };
      }),
    };
    return JSON.stringify(payload, null, 2);
  }

  function buildCsvFile(subject, rows) {
    const header = [
      '科目ID', '科目', '章节ID', '章节', '题目ID', '类型', '题目', '答案', '解析',
      '阶段', '连续答对', '错误次数', '下次复习时间', '今日错题队列', '已掌握', '最近结果',
    ];
    const lines = [header.map(csvCell).join(',')];

    rows.forEach(function (row) {
      const state = row.st;
      const studied = !!(state && Number(state.attempts));
      lines.push(
        [
          subject.id,
          subject.name,
          row.chapterId,
          row.chapterName,
          row.id,
          row.type,
          row.question,
          formatAnswer(row.answer),
          row.explanation,
          studied ? Number(state.stage) || 0 : '',
          studied ? Number(state.correctStreak) || 0 : '',
          studied ? Number(state.wrongCount) || 0 : '',
          state && state.nextReviewAt ? formatDateTime(state.nextReviewAt) : '',
          studied ? (state.inWrongQueue ? '是' : '否') : '',
          studied ? (state.mastered ? '是' : '否') : '',
          lastResultText(state),
        ]
          .map(csvCell)
          .join(',')
      );
    });

    return lines.join('\r\n');
  }

  function buildFile(subject, rows, format) {
    const date = formatDay(Date.now());
    const baseName = 'export-' + subject.id + '-' + date;
    if (format === 'csv') {
      return {
        name: baseName + '.csv',
        mime: 'text/csv',
        content: '\ufeff' + buildCsvFile(subject, rows),
      };
    }
    return {
      name: baseName + '.json',
      mime: 'application/json',
      content: buildJsonFile(subject, rows),
    };
  }

  function downloadFile(name, content, mime) {
    const blob = new Blob([content], { type: mime + ';charset=utf-8' });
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
    }, 10000);
  }

  async function handleExport() {
    if (!app.index || !app.filtered.length) {
      setStatus(els.exportStatus, '当前筛选结果为空，没有可导出的内容。', true);
      return;
    }

    const format = els.exportFormat.value === 'csv' ? 'csv' : 'json';
    const subjectId = els.exportSubject.value || 'all';
    const rows = app.filtered.filter(function (row) {
      return subjectId === 'all' || row.subjectId === subjectId;
    });

    if (!rows.length) {
      setStatus(els.exportStatus, '当前科目在这批筛选结果里没有题目。', true);
      return;
    }

    const groups = new Map();
    rows.forEach(function (row) {
      if (!groups.has(row.subjectId)) groups.set(row.subjectId, []);
      groups.get(row.subjectId).push(row);
    });

    const files = [];
    groups.forEach(function (list, sid) {
      const subject =
        app.index.subjects.find(function (item) {
          return item.id === sid;
        }) || { id: sid, name: sid };
      files.push(buildFile(subject, list, format));
    });

    els.exportBtn.disabled = true;
    setStatus(
      els.exportStatus,
      '正在导出 ' + files.length + ' 个文件；浏览器可能询问是否允许下载多个文件。',
      false
    );

    try {
      for (let i = 0; i < files.length; i += 1) {
        downloadFile(files[i].name, files[i].content, files[i].mime);
        if (i < files.length - 1) await wait(600);
      }
      setStatus(els.exportStatus, '已触发 ' + files.length + ' 个文件下载（' + format.toUpperCase() + '）。', false);
    } catch (err) {
      setStatus(els.exportStatus, '导出失败：' + (err && err.message ? err.message : '未知错误'), true);
    } finally {
      els.exportBtn.disabled = false;
    }
  }

  /* ====================== 重置 ====================== */

  function resetScope(scope) {
    const isAll = scope === 'all';

    if (!isAll && !app.filtered.length) {
      setStatus(els.resetStatus, '当前筛选结果为空，没有可重置的题目。', true);
      return;
    }

    const ids = app.filtered.map(function (row) {
      return row.id;
    });
    const label = isAll ? '全部学习进度' : '当前筛选结果的 ' + ids.length + ' 道题';

    if (!window.confirm('确定要重置' + label + '吗？此操作不可撤销。')) return;
    if (!window.confirm('再次确认：重置后这些题目的阶段、错题队列与已掌握标记都会清空；收藏会保留。继续？')) return;

    app.state = loadState();

    if (isAll) {
      // 收藏是用户手动挑的题，重置进度时保留
      const bookmarks = app.state.bookmarks || {};
      app.state = emptyState();
      app.state.bookmarks = bookmarks;
      if (!saveState()) {
        setStatus(els.resetStatus, '保存失败：浏览器存储不可用。', true);
        return;
      }
    } else {
      ids.forEach(function (id) {
        delete app.state.questions[id];
      });
      if (!saveState()) {
        setStatus(els.resetStatus, '保存失败：浏览器存储不可用。', true);
        return;
      }
    }

    app.page = 1;
    refresh();
    setStatus(els.resetStatus, '已重置' + label + '。', false);
  }

  /* ====================== 错误页 ====================== */

  function renderFileNotice() {
    els.loadErrors.innerHTML =
      '<div class="card error-card">' +
        '<p class="error-title">请通过本地 HTTP 服务器打开此页面</p>' +
        '<p style="margin-top:8px">当前地址以 <code>file://</code> 开头，浏览器会拦截读取 data/ 目录下的 JSON 文件。</p>' +
        '<p class="muted" style="margin-top:10px">在项目文件夹中启动任意静态文件服务器，例如：</p>' +
        '<pre class="notice" style="white-space:pre-wrap">python -m http.server 8000</pre>' +
        '<p class="muted">然后访问 <code>http://localhost:8000/admin.html</code>。</p>' +
        '<div class="btn-row"><a class="btn btn-primary" href="index.html">返回刷题首页</a></div>' +
      '</div>';
    els.tableWrap.innerHTML = '<p class="empty-card">题库未加载。</p>';
    els.exportBtn.disabled = true;
    els.resetFiltered.disabled = true;
    els.resetAll.disabled = true;
  }

  function renderFatal(err) {
    els.loadErrors.innerHTML =
      '<div class="card error-card">' +
        '<p class="error-title">题库加载失败</p>' +
        '<p class="error-msg">' + esc(err && err.message ? err.message : '未知错误') + '</p>' +
        '<p class="muted small" style="margin-top:10px">请确认 data/index.json 与各科目文件存在，并通过本地 HTTP 服务器访问。</p>' +
        '<div class="btn-row"><a class="btn btn-ghost" href="index.html">返回刷题首页</a></div>' +
      '</div>';
    els.tableWrap.innerHTML = '<p class="empty-card">没有可展示的题目。</p>';
    els.totalCount.textContent = '0';
    els.exportBtn.disabled = true;
    els.resetFiltered.disabled = true;
    els.resetAll.disabled = true;
  }

  /* ====================== 事件 ====================== */

  function onFilterChange() {
    app.page = 1;
    refresh();
  }

  function bindEvents() {
    els.search.addEventListener('input', onFilterChange);

    els.filterSubject.addEventListener('change', function () {
      updateChapterOptions();
      app.page = 1;
      refresh();
    });

    [els.filterChapter, els.filterType, els.filterMemory].forEach(function (element) {
      element.addEventListener('change', onFilterChange);
    });

    els.sortKey.addEventListener('change', function () {
      app.sortKey = els.sortKey.value;
      app.sortDir = 'asc';
      syncSortControls();
      app.page = 1;
      refresh();
    });

    els.sortDir.addEventListener('click', function () {
      app.sortDir = app.sortDir === 'asc' ? 'desc' : 'asc';
      syncSortControls();
      app.page = 1;
      refresh();
    });

    els.tableWrap.addEventListener('click', function (event) {
      const node = event.target;
      if (!node || !node.closest) return;
      const header = node.closest('th[data-sort]');
      if (!header) return;
      const key = header.getAttribute('data-sort');
      if (app.sortKey === key) {
        app.sortDir = app.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        app.sortKey = key;
        app.sortDir = 'asc';
      }
      syncSortControls();
      app.page = 1;
      refresh();
    });

    els.pagination.addEventListener('click', function (event) {
      const node = event.target;
      if (!node || !node.closest) return;
      const button = node.closest('[data-page]');
      if (!button) return;
      const totalPages = Math.max(1, Math.ceil(app.filtered.length / PAGE_SIZE));
      if (button.getAttribute('data-page') === 'prev' && app.page > 1) app.page -= 1;
      if (button.getAttribute('data-page') === 'next' && app.page < totalPages) app.page += 1;
      renderTable();
      renderPagination();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    els.exportBtn.addEventListener('click', handleExport);
    els.resetFiltered.addEventListener('click', function () {
      resetScope('filtered');
    });
    els.resetAll.addEventListener('click', function () {
      resetScope('all');
    });
  }

  bindEvents();
  syncSortControls();
  init();
})();
