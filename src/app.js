import {
  emptyState,
  loadSessions,
  mergeBackup,
  newSession,
  readStored,
  SESSION_STORAGE_KEY,
  StorageReadError,
} from "./sessions.js";
import { dieFace, DIE_VALUES } from "./dice.js";
import { downloadText, toCsvText, toJsonText, toSummaryText } from "./export.js";
import { FAVORITES_LIMIT, FAVORITES_STORAGE_KEY, fromCombo, parseFavorites, toCombo } from "./favorites.js";
import { addRoll, isRoundComplete, normalizeHistory, undoLastRoll } from "./history.js";
import {
  HISTORY_FILTERS,
  renderCurrentRound,
  renderHistory,
  renderQuickRounds,
  renderQuickStats,
  renderRollStatus,
  renderStatistics,
  renderStatusChip,
  renderThemePicker,
  TABS,
} from "./render.js";
import { DEFAULT_THEME, isTheme } from "./themes.js";
import { calculateStatistics } from "./stats.js";

export const STORAGE_KEY = "dice_history";
export const UI_STORAGE_KEY = "dice_ui";

const RECOVERY_NOTE = "讀取失敗，原始資料已保留；請先備份瀏覽器儲存資料再繼續。";
const TEMPORARY_NOTICE =
  "瀏覽器不允許讀取儲存空間，這次的紀錄只留在這個分頁，關閉後就會消失。需要保留請匯出 JSON；原本存過的資料沒有變更。";
const RECOVERY_NOTICE = "已存紀錄無法讀取，記錄功能已暫停。原始資料沒有變更，請先備份瀏覽器儲存資料再處理。";

// Attributes that identify a control across re-renders, so keyboard focus can return to it.
const FOCUS_ATTRIBUTES = [
  "data-tab",
  "data-filter",
  "data-theme-key",
  "data-delete-round",
  "data-quick",
  "data-favorite",
  "data-unfavorite",
];

const DEFAULT_UI = { activeTab: "overview", filter: "all", theme: DEFAULT_THEME };

// Browsers may throw from the localStorage getter itself. Hand back a storage whose
// reads fail, so startup takes the same path as any other denied read.
export function openStorage(view) {
  try {
    if (view.localStorage) {
      return view.localStorage;
    }
  } catch {
    // Fall through to the unreadable storage.
  }
  const deny = () => {
    throw new Error("Browser storage is unavailable.");
  };
  return { getItem: deny, setItem: deny, removeItem: deny };
}

function readJson(storage, key) {
  if (!storage) {
    return null;
  }

  const raw = storage.getItem(key);
  if (!raw) {
    return null;
  }

  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// A preference that cannot be read is never written, so the stored value survives.
function openPreference(storage, key) {
  try {
    return { value: readJson(storage, key), readable: true, write: (value) => writeJson(storage, key, value) };
  } catch {
    return { value: null, readable: false, write: () => {} };
  }
}

function parseUi(raw) {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_UI };
  }

  return {
    activeTab: TABS.some((tab) => tab.key === raw.activeTab) ? raw.activeTab : DEFAULT_UI.activeTab,
    filter: HISTORY_FILTERS.some((entry) => entry.key === raw.filter) ? raw.filter : DEFAULT_UI.filter,
    theme: isTheme(raw.theme) ? raw.theme : DEFAULT_UI.theme,
  };
}

function writeJson(storage, key, value) {
  if (!storage) {
    return;
  }
  storage.setItem(key, JSON.stringify(value));
}

function removeKey(storage, key) {
  if (!storage) {
    return;
  }
  storage.removeItem(key);
}

function bindClick(element, handler) {
  if (element) {
    element.addEventListener("click", handler);
  }
}

function setHtml(element, html) {
  if (element) {
    element.innerHTML = html;
  }
}

function createDiceButtons(panel, doc, onAdd) {
  panel.innerHTML = "";

  for (const value of DIE_VALUES) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "dice";
    button.dataset.value = String(value);
    button.setAttribute("aria-label", `記錄骰子 ${value}`);
    button.setAttribute("aria-keyshortcuts", String(value));
    button.innerHTML = dieFace(value, { decorative: true });
    button.addEventListener("click", () => onAdd(value));
    panel.appendChild(button);
  }
}

export function createDiceApp({
  document,
  storage = null,
  storageKey = STORAGE_KEY,
  uiStorageKey = UI_STORAGE_KEY,
  now = () => Date.now(),
  clipboard = null,
  downloader = downloadText,
} = {}) {
  if (!document) {
    throw new Error("Document is required.");
  }

  const dicePanel = document.querySelector(".dicePanel");
  const historiesDiv = document.querySelector(".histories");
  const statsDiv = document.querySelector(".probability");
  const resetButton = document.getElementById("btnReset");
  const undoButton = document.getElementById("btnUndo");

  if (!dicePanel || !historiesDiv || !statsDiv || !resetButton || !undoButton) {
    throw new Error("Required UI elements are missing.");
  }

  const statusChip = document.getElementById("statusChip");
  const currentRoundPanel = document.querySelector(".current-round");
  const quickStatsPanel = document.querySelector(".quick-stats");
  const exportNote = document.getElementById("exportNote");
  const themeBar = document.getElementById("themeBar");
  const quickRounds = document.querySelector(".quick-rounds");
  const rollStatus = document.getElementById("rollStatus");
  const restoreButton = document.getElementById("btnRestore");
  const storageNotice = document.getElementById("storageNotice");

  let lastNote = "";
  let restorable = null;
  let temporary = false;
  let state;
  let savedCanonical = null;
  let loadFailed = false;
  try {
    state = loadSessions(storage, storageKey);
    savedCanonical = storage ? readStored(storage, SESSION_STORAGE_KEY) : null;
  } catch (error) {
    state = emptyState();
    if (error instanceof StorageReadError) {
      temporary = true;
      showStorageNotice(TEMPORARY_NOTICE);
    } else {
      loadFailed = true;
      showStorageNotice(RECOVERY_NOTICE);
      note(RECOVERY_NOTE);
    }
  }
  // Temporary records stay in memory: nothing may overwrite data that could not be read.
  const recordStorage = temporary ? null : storage;
  let history = activeSession().history;
  const sessionSelect = document.getElementById("sessionSelect");
  const sessionName = document.getElementById("sessionName");
  const importInput = document.getElementById("importJson");

  function activeSession() {
    return state.sessions.find((session) => session.id === state.activeSessionId);
  }

  function save(next, options) {
    if (loadFailed) { note(RECOVERY_NOTE); return false; }
    try {
      if (recordStorage && recordStorage.getItem(SESSION_STORAGE_KEY) !== savedCanonical) {
        note("資料已在其他分頁變更，請重新載入後再操作。");
        return false;
      }
      const serialized = JSON.stringify(next);
      recordStorage?.setItem(SESSION_STORAGE_KEY, serialized);
      savedCanonical = serialized;
    } catch {
      note("儲存失敗，原有資料未變更");
      return false;
    }
    state = next;
    history = activeSession().history;
    offerRestore(null);
    note("");
    renderAll(options);
    try {
      if (history.length === 0) removeKey(recordStorage, storageKey);
      else writeJson(recordStorage, storageKey, history);
    } catch {
      note("主備份已儲存，舊版相容副本更新失敗");
    }
    return true;
  }

  function saveHistory(nextHistory, options) {
    const sessions = state.sessions.map((session) =>
      session.id === state.activeSessionId ? { ...session, history: nextHistory } : session,
    );
    return save({ ...state, sessions }, options);
  }

  // For changes larger than one die: keep the previous history until the next save.
  function replaceHistory(nextHistory, message, options) {
    const previous = history;
    if (!saveHistory(nextHistory, options)) return;
    offerRestore(previous);
    if (lastNote === "") note(message);
  }

  function offerRestore(previous) {
    restorable = previous;
    if (restoreButton) restoreButton.hidden = previous === null;
  }

  function restore() {
    if (restorable !== null && saveHistory(restorable)) {
      if (lastNote === "") note("已復原");
      dicePanel.focus();
    }
  }

  function showStorageNotice(message) {
    if (!storageNotice) return;
    storageNotice.textContent = message;
    storageNotice.hidden = false;
  }

  function renderSessions() {
    if (!sessionSelect || !sessionName) return;
    sessionSelect.replaceChildren();
    for (const session of state.sessions) {
      const option = document.createElement("option");
      option.value = session.id;
      option.textContent = session.name;
      option.selected = session.id === state.activeSessionId;
      sessionSelect.append(option);
    }
    sessionName.value = activeSession().name;
  }

  function createSession() {
    const name = sessionName.value.trim();
    if (!name) return note("請輸入對局名稱");
    const session = newSession(name);
    save({ ...state, sessions: [...state.sessions, session], activeSessionId: session.id });
  }

  function renameSession() {
    const name = sessionName.value;
    if (!name.trim()) return note("請輸入對局名稱");
    save({ ...state, sessions: state.sessions.map((session) => session.id === state.activeSessionId ? { ...session, name } : session) });
  }

  function deleteSession() {
    if (!document.defaultView.confirm("確定刪除這個對局及全部紀錄？")) return;
    const sessions = state.sessions.filter((session) => session.id !== state.activeSessionId);
    save(sessions.length === 0 ? emptyState() : { ...state, sessions, activeSessionId: sessions[0].id });
  }

  function importJson() {
    const file = importInput.files[0];
    if (!file) return;
    const reader = new document.defaultView.FileReader();
    reader.onload = () => {
      try {
        const next = mergeBackup(state, JSON.parse(reader.result));
        if (save(next)) note("匯入完成，原有對局與未完成紀錄均已保留");
      } catch {
        note("匯入失敗，請檢查 JSON 備份格式；原有資料未變更");
      }
      importInput.value = "";
    };
    reader.onerror = () => { note("匯入失敗，無法讀取檔案"); importInput.value = ""; };
    reader.readAsText(file);
  }

  const uiPreference = openPreference(storage, uiStorageKey);
  const favoritesPreference = openPreference(storage, FAVORITES_STORAGE_KEY);
  let ui = parseUi(uiPreference.value);
  let favorites = parseFavorites(favoritesPreference.value);
  if (!temporary && !loadFailed && !(uiPreference.readable && favoritesPreference.readable)) {
    note("偏好設定無法讀取，本次使用預設值，原有設定不會被覆寫");
  }
  let stats = calculateStatistics(history);

  function persist(preference, value) {
    // The notice promises that stored data stays as it is, and that includes preferences.
    if (temporary) return;
    try {
      preference.write(value);
    } catch {
      note("偏好設定無法儲存，只在這次使用中有效");
    }
  }

  // Rebuilding a panel, or disabling or hiding the focused control, would drop keyboard
  // focus to the page. Fall back to the pad itself: focusing a die would let a second
  // Enter record it by accident.
  function keepFocus(render) {
    const active = document.activeElement;
    const attribute = FOCUS_ATTRIBUTES.find((name) => active.hasAttribute(name));
    const selector = attribute && `[${attribute}="${active.getAttribute(attribute)}"]`;
    render();
    if (active.isConnected && !active.disabled && !active.hidden) return;
    const replacement = selector && document.querySelector(selector);
    (replacement && !replacement.disabled ? replacement : dicePanel).focus();
  }

  function applyTheme() {
    document.documentElement.dataset.theme = ui.theme;
    keepFocus(() => setHtml(themeBar, renderThemePicker(ui.theme)));
  }

  function renderQuickRoundsPanel() {
    setHtml(quickRounds, renderQuickRounds(stats, favorites));
  }

  function renderPanels({ fresh = false } = {}) {
    stats = calculateStatistics(history);
    keepFocus(() => {
      renderStatistics(statsDiv, stats, { activeTab: ui.activeTab });
      renderHistory(historiesDiv, history, { filter: ui.filter, stats });
      setHtml(statusChip, renderStatusChip(stats));
      setHtml(currentRoundPanel, renderCurrentRound(stats, { fresh }));
      setHtml(quickStatsPanel, renderQuickStats(stats));
      renderQuickRoundsPanel();
      undoButton.disabled = history.length === 0;
      resetButton.disabled = history.length === 0;
    });
    if (rollStatus) rollStatus.textContent = renderRollStatus(stats);
  }

  function renderAll(options) {
    renderSessions();
    renderPanels(options);
  }

  function note(message) {
    lastNote = message;
    if (exportNote) exportNote.textContent = message;
  }

  function add(value) {
    saveHistory(addRoll(history, value, now()), { fresh: true });
  }

  function addWholeRound(rolls) {
    if (history.length > 0 && !isRoundComplete(history.at(-1))) {
      note("本局還沒完成，先補完或撤銷再記錄整局");
      return;
    }
    const stamp = now();
    const next = rolls.reduce((rounds, value) => addRoll(rounds, value, stamp), history);
    replaceHistory(next, `已記錄 ${rolls.join("、")}`, { fresh: true });
  }

  function repeatLastRound() {
    const last = history.at(-1);
    if (last) addWholeRound(last.rolls);
  }

  function setFavorites(next) {
    favorites = next;
    persist(favoritesPreference, favorites);
    keepFocus(renderQuickRoundsPanel);
  }

  function toggleFavorite(combo) {
    if (favorites.includes(combo)) {
      setFavorites(favorites.filter((entry) => entry !== combo));
    } else if (favorites.length >= FAVORITES_LIMIT) {
      note(`最多收藏 ${FAVORITES_LIMIT} 組，請先移除一組`);
    } else {
      setFavorites([...favorites, combo]);
    }
  }

  // Nothing to undo or clear means nothing to save, so an offered restore stays available.
  function undo() {
    if (history.length === 0) return;
    saveHistory(undoLastRoll(history));
  }

  function reset() {
    if (history.length === 0) return;
    replaceHistory([], "已清空這個對局");
  }

  function setTab(tab) {
    ui = { ...ui, activeTab: tab };
    persist(uiPreference, ui);
    renderPanels();
  }

  function setFilter(filter) {
    ui = { ...ui, filter };
    persist(uiPreference, ui);
    renderPanels();
  }

  function setTheme(theme) {
    ui = { ...ui, theme };
    persist(uiPreference, ui);
    applyTheme();
  }

  // An empty file made while stored data is unreadable could be mistaken for a backup.
  function exportBlocked() {
    if (loadFailed) {
      note(RECOVERY_NOTE);
    } else if (temporary && state.sessions.every((session) => session.history.length === 0)) {
      note("這個分頁還沒有紀錄可以匯出");
    } else {
      return false;
    }
    return true;
  }

  function exportJson() {
    if (exportBlocked()) return;
    downloader(document, "dice-history.json", toJsonText(state), "application/json");
    note(`已匯出 ${history.length} 局 JSON`);
  }

  function exportCsv() {
    if (exportBlocked()) return;
    downloader(document, "dice-history.csv", toCsvText(stats, activeSession().name), "text/csv");
    note(`已匯出 ${stats.roundRecords.length} 列 CSV`);
  }

  function copySummary() {
    if (exportBlocked()) return;
    const text = toSummaryText(stats);
    if (clipboard) {
      note("統計摘要已複製到剪貼簿");
      Promise.resolve(clipboard.writeText(text)).catch(() => note("無法複製，請改用匯出功能"));
      return text;
    }
    note("此環境不支援剪貼簿，請改用匯出功能");
    return text;
  }

  function onStatsClick(event) {
    const trigger = event.target.closest("[data-tab]");
    if (trigger) {
      setTab(trigger.dataset.tab);
    }
  }

  function onStatsKeyDown(event) {
    const current = TABS.findIndex((tab) => tab.key === event.target.dataset.tab);
    const target = {
      ArrowLeft: (current + TABS.length - 1) % TABS.length,
      ArrowRight: (current + 1) % TABS.length,
      Home: 0,
      End: TABS.length - 1,
    }[event.key];
    if (current === -1 || target === undefined) return;
    event.preventDefault();
    setTab(TABS[target].key);
    statsDiv.querySelector(`[data-tab="${TABS[target].key}"]`).focus();
  }

  function onQuickRoundsClick(event) {
    const { quick, favorite, unfavorite } = event.target.closest("button")?.dataset ?? {};
    if (quick === "repeat") repeatLastRound();
    else if (quick === "favorite") toggleFavorite(toCombo(history.at(-1).rolls));
    else if (favorite) addWholeRound(fromCombo(favorite));
    else if (unfavorite) toggleFavorite(unfavorite);
  }

  function onHistoryClick(event) {
    const deletion = event.target.closest("[data-delete-round]");
    if (deletion) {
      const target = Number(deletion.dataset.deleteRound);
      replaceHistory(history.filter((_round, index) => index !== target), `已刪除第 ${target + 1} 局`);
      return;
    }
    const trigger = event.target.closest("[data-filter]");
    if (trigger) {
      setFilter(trigger.dataset.filter);
    }
  }

  function onThemeClick(event) {
    const trigger = event.target.closest("[data-theme-key]");
    if (trigger) {
      setTheme(trigger.dataset.themeKey);
    }
  }

  function onKeyDown(event) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.("input, select, textarea, [contenteditable]")) {
      return;
    }

    // A held key must not record a run of dice; holding Backspace may keep undoing.
    const value = Number(event.key);
    if (DIE_VALUES.includes(value)) {
      event.preventDefault();
      if (!event.repeat) add(value);
      return;
    }

    if (event.key.toLowerCase() === "r" && !event.repeat) {
      event.preventDefault();
      repeatLastRound();
      return;
    }

    if (event.key === "Backspace") {
      event.preventDefault();
      undo();
    }
  }

  createDiceButtons(dicePanel, document, add);
  dicePanel.tabIndex = -1;

  resetButton.addEventListener("click", reset);
  undoButton.addEventListener("click", undo);
  statsDiv.addEventListener("click", onStatsClick);
  statsDiv.addEventListener("keydown", onStatsKeyDown);
  historiesDiv.addEventListener("click", onHistoryClick);
  bindClick(quickRounds, onQuickRoundsClick);
  bindClick(restoreButton, restore);
  document.addEventListener("keydown", onKeyDown);
  bindClick(themeBar, onThemeClick);
  bindClick(document.getElementById("btnExportJson"), exportJson);
  bindClick(document.getElementById("btnExportCsv"), exportCsv);
  bindClick(document.getElementById("btnCopySummary"), copySummary);

  bindClick(document.getElementById("btnCreateSession"), createSession);
  bindClick(document.getElementById("btnRenameSession"), renameSession);
  bindClick(document.getElementById("btnDeleteSession"), deleteSession);
  sessionSelect?.addEventListener("change", () => {
    if (!save({ ...state, activeSessionId: sessionSelect.value })) renderSessions();
  });
  importInput?.addEventListener("change", importJson);

  applyTheme();
  renderAll();

  return {
    add,
    undo,
    reset,
    setTab,
    setFilter,
    setTheme,
    exportJson,
    exportCsv,
    copySummary,
    repeatLastRound,
    getFavorites: () => [...favorites],
    getUi: () => ({ ...ui }),
    getStats: () => stats,
    getHistory: () => normalizeHistory(history),
    destroy: () => document.removeEventListener("keydown", onKeyDown),
  };
}
