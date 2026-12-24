import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { createDiceApp, openStorage } from "../src/app.js";

const html = readFileSync("index.html", "utf8");
const apps = [];
const text = (selector) => document.querySelector(selector).textContent;
const click = (selector) => document.querySelector(selector).click();
const roll = (...values) => values.forEach((value) => click(`.dice[data-value="${value}"]`));

function memoryStorage(initial = {}, denied = () => false) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: vi.fn((key) => {
      if (denied(key)) throw new DOMException("Denied", "SecurityError");
      return data.get(key) ?? null;
    }),
    setItem: vi.fn((key, value) => data.set(key, value)),
    removeItem: vi.fn((key) => data.delete(key)),
  };
}

function mount(storage, options = {}) {
  document.documentElement.innerHTML = html;
  const downloads = [];
  const app = createDiceApp({
    document,
    storage,
    now: () => 9000,
    downloader: (_doc, name, content) => downloads.push({ name, content }),
    ...options,
  });
  apps.push(app);
  return { app, downloads };
}

afterEach(() => {
  apps.splice(0).forEach((app) => app.destroy());
  vi.restoreAllMocks();
});

it("starts a usable temporary dashboard when every read is denied, without touching stored data", () => {
  const stored = { dice_sessions_v3: "kept", dice_history: "kept", dice_ui: "kept", dice_favorites: "kept" };
  const storage = memoryStorage(stored, () => true);
  const { app, downloads } = mount(storage);

  expect(document.querySelector("#storageNotice").hidden).toBe(false);
  expect(text("#storageNotice")).toContain("只留在這個分頁");

  roll(1, 2, 3, 4);
  click('[data-tab="faces"]');
  click('[data-filter="small"]');
  click('[data-theme-key="paper"]');
  click("#btnUndo");
  click('[data-quick="favorite"]');
  document.querySelector("#sessionName").value = "Second";
  click("#btnCreateSession");

  expect(document.querySelectorAll("#sessionSelect option")).toHaveLength(2);
  expect(app.getUi()).toEqual({ activeTab: "faces", filter: "small", theme: "paper" });
  expect(app.getFavorites()).toEqual(["1-2-3"]);
  click("#btnExportJson");
  expect(JSON.parse(downloads[0].content).sessions[0].history).toEqual([{ rolls: [1, 2, 3], at: [9000, 9000, 9000] }]);

  expect(Object.fromEntries(storage.data)).toEqual(stored);
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(storage.removeItem).not.toHaveBeenCalled();
});

it("does not offer an empty file as a backup while stored data is unreadable", () => {
  const { downloads } = mount(memoryStorage({}, () => true));
  click("#btnExportJson");
  expect(downloads).toEqual([]);
  expect(text("#exportNote")).toContain("還沒有紀錄");
});

it.each(["df_dice_state_v2", "dice_history", "dice_history_backup"])("keeps old data when only %s cannot be read", (key) => {
  const source = JSON.stringify([{ rolls: [1, 2, 3] }]);
  const storage = memoryStorage({ dice_history: source }, (requested) => requested === key);
  const { app } = mount(storage);
  roll(6);
  expect(app.getHistory()[0].rolls).toEqual([6]);
  expect(Object.fromEntries(storage.data)).toEqual({ dice_history: source });
});

it.each(["dice_ui", "dice_favorites"])("still saves records when only %s cannot be read", (key) => {
  const storage = memoryStorage({ [key]: "kept" }, (requested) => requested === key);
  mount(storage);
  expect(document.querySelector("#storageNotice").hidden).toBe(true);
  expect(text("#exportNote")).toContain("偏好設定無法讀取");
  roll(4, 5, 6);
  click('[data-tab="sums"]');
  click('[data-quick="favorite"]');
  expect(storage.data.get(key)).toBe("kept");
  expect(JSON.parse(storage.data.get("dice_sessions_v3")).sessions[0].history[0].rolls).toEqual([4, 5, 6]);
});

it("applies a preference for this visit when it cannot be written", () => {
  const storage = memoryStorage();
  const { app } = mount(storage);
  storage.setItem.mockImplementation(() => { throw new Error("Quota exceeded"); });
  click('[data-theme-key="neon"]');
  expect(app.getUi().theme).toBe("neon");
  expect(document.documentElement.dataset.theme).toBe("neon");
  expect(text("#exportNote")).toContain("偏好設定無法儲存");
});

it("pauses recording with a visible notice when stored records are malformed", () => {
  const storage = memoryStorage({ dice_sessions_v3: "{" });
  const { app } = mount(storage);
  roll(1);
  expect(app.getHistory()).toEqual([]);
  expect(text("#storageNotice")).toContain("記錄功能已暫停");
  expect(storage.data.get("dice_sessions_v3")).toBe("{");
});

it("opens real storage, and an unreadable one when the getter throws or returns null", () => {
  const real = memoryStorage();
  expect(openStorage({ localStorage: real })).toBe(real);

  const denied = { get localStorage() { throw new DOMException("Denied", "SecurityError"); } };
  for (const view of [denied, { localStorage: null }]) {
    const storage = openStorage(view);
    expect(() => storage.getItem("x")).toThrow();
    const { app } = mount(storage);
    roll(2, 2, 5);
    expect(app.getStats().completedRounds).toBe(1);
    expect(document.querySelector("#storageNotice").hidden).toBe(false);
  }
});

it("starts the real entry point when the localStorage getter throws", async () => {
  document.documentElement.innerHTML = html;
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Denied", "SecurityError");
  });
  await import("../src/main.js");
  roll(3);
  expect(text("#rollStatus")).toContain("還有 2 顆");
  expect(text("#storageNotice")).toContain("只留在這個分頁");
});

it("persists records, preferences and favorites across a reload", () => {
  const storage = memoryStorage();
  const first = mount(storage);
  roll(4, 5, 6, 1);
  click("#btnUndo");
  click('[data-quick="favorite"]');
  click('[data-tab="trend"]');
  first.app.destroy();

  const { app } = mount(storage);
  expect(app.getHistory()).toEqual([{ rolls: [4, 5, 6], at: [9000, 9000, 9000] }]);
  expect(app.getUi().activeTab).toBe("trend");
  expect(app.getFavorites()).toEqual(["4-5-6"]);
  expect(document.querySelector("#storageNotice").hidden).toBe(true);
  expect(Object.keys(JSON.parse(storage.data.get("dice_ui")))).toEqual(["activeTab", "filter", "theme"]);
});

it("works in a page without the storage notice element", () => {
  document.documentElement.innerHTML = html;
  document.querySelector("#storageNotice").remove();
  const app = createDiceApp({ document, storage: memoryStorage({}, () => true) });
  apps.push(app);
  roll(5);
  expect(app.getHistory()[0].rolls).toEqual([5]);
});

it.each(["dice_sessions_v3", "df_dice_state_v2", "dice_history"])(
  "reads but never writes preferences when only %s is denied", (key) => {
    const stored = {
      dice_ui: JSON.stringify({ activeTab: "sums", filter: "big", theme: "neon" }),
      dice_favorites: JSON.stringify(["6-6-6"]),
    };
    const storage = memoryStorage(stored, (requested) => requested === key);
    const { app } = mount(storage);
    expect(app.getUi()).toEqual({ activeTab: "sums", filter: "big", theme: "neon" });
    expect(app.getFavorites()).toEqual(["6-6-6"]);

    roll(1, 2, 3);
    click('[data-theme-key="paper"]');
    click('[data-tab="faces"]');
    click('[data-filter="small"]');
    click('[data-quick="favorite"]');
    expect(app.getUi()).toEqual({ activeTab: "faces", filter: "small", theme: "paper" });
    expect(app.getFavorites()).toEqual(["6-6-6", "1-2-3"]);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(Object.fromEntries(storage.data)).toEqual(stored);
  },
);
