import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDiceApp } from "../src/app.js";
import { dieFace, DIE_VALUES } from "../src/dice.js";
import { parseFavorites } from "../src/favorites.js";
import { renderCurrentRound } from "../src/render.js";
import { calculateStatistics } from "../src/stats.js";

const html = readFileSync("index.html", "utf8");
let app;
let writes;
const find = (selector) => document.querySelector(selector);
const roll = (...values) => values.forEach((value) => find(`.dice[data-value="${value}"]`).click());
const rolls = () => app.getHistory().map((round) => round.rolls);
const press = (target, key, init = {}) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));

function mount(options = {}) {
  document.documentElement.innerHTML = html;
  const data = new Map();
  writes = [];
  const storage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { writes.push(key); data.set(key, value); },
    removeItem: (key) => data.delete(key),
  };
  app = createDiceApp({ document, storage, now: () => 9000, ...options });
}

beforeEach(() => mount());
afterEach(() => app.destroy());

it("repeats the last round in order with one save, by button and by key", () => {
  app.repeatLastRound();
  expect(rolls()).toEqual([]);
  expect(find('[data-quick="repeat"]').disabled).toBe(true);

  roll(6, 1, 3);
  writes.length = 0;
  find('[data-quick="repeat"]').click();
  expect(writes.filter((key) => key === "dice_sessions_v3")).toHaveLength(1);
  press(document, "R");
  expect(rolls()).toEqual([[6, 1, 3], [6, 1, 3], [6, 1, 3]]);
  expect(app.getHistory()[2].at).toEqual([9000, 9000, 9000]);
  expect(app.getStats().sumCounts[10]).toBe(3);

  find("#btnRestore").click();
  expect(rolls()).toHaveLength(2);
  expect(document.activeElement).toBe(find(".dicePanel"));
});

it("does not mix a whole round into an unfinished one", () => {
  roll(1, 2, 3, 4);
  press(document, "r");
  expect(rolls()).toEqual([[1, 2, 3], [4]]);
  expect(find("#exportNote").textContent).toContain("本局還沒完成");
  expect(find('[data-quick="repeat"]').disabled).toBe(true);
});

it("ignores held digit and repeat keys but keeps held Backspace", () => {
  roll(1, 2, 3);
  press(document, "5", { repeat: true });
  press(document, "r", { repeat: true });
  expect(rolls()).toEqual([[1, 2, 3]]);
  press(document, "Backspace", { repeat: true });
  expect(rolls()).toEqual([[1, 2]]);
});

it("saves, records and removes favorite rounds up to the limit", () => {
  for (const value of [1, 2, 3, 4, 5, 6]) {
    roll(value, value, value);
    find('[data-quick="favorite"]').click();
  }
  expect(find('[data-quick="favorite"]').getAttribute("aria-pressed")).toBe("true");
  roll(1, 2, 3);
  find('[data-quick="favorite"]').click();
  expect(app.getFavorites()).toHaveLength(6);
  expect(find("#exportNote").textContent).toContain("最多收藏 6 組");

  find('[data-favorite="4-4-4"]').click();
  expect(rolls().at(-1)).toEqual([4, 4, 4]);
  find('[data-quick="favorite"]').click();
  find('[data-unfavorite="1-1-1"]').click();
  expect(app.getFavorites()).toEqual(["2-2-2", "3-3-3", "5-5-5", "6-6-6"]);

  roll(1);
  expect(find('[data-favorite="2-2-2"]').disabled).toBe(true);
  find(".quick-rounds .hint").click();
  expect(rolls().at(-1)).toEqual([1]);
});

it("accepts only valid stored favorites", () => {
  expect(parseFavorites({})).toEqual([]);
  expect(parseFavorites(["1-2-3", "1-2-3", "1-2-7", 5, '1-2-3"><b>', "6-6-6"])).toEqual(["1-2-3", "6-6-6"]);
});

it("can bring back a cleared or deleted round until the next record", () => {
  roll(1, 2, 3, 4, 5, 6);
  find('[data-delete-round="0"]').click();
  expect(rolls()).toEqual([[4, 5, 6]]);
  find("#btnRestore").click();
  expect(rolls()).toEqual([[1, 2, 3], [4, 5, 6]]);
  expect(find("#btnRestore").hidden).toBe(true);

  find("#btnReset").click();
  expect(rolls()).toEqual([]);
  roll(2);
  find("#btnRestore").click();
  expect(rolls()).toEqual([[2]]);
});

it("keeps a storage warning visible instead of the success message", () => {
  app.destroy();
  mount({ storage: {
    getItem: () => writes.at(-1) ?? null,
    setItem: (key, value) => {
      if (key === "dice_history") throw new Error("Full");
      writes.push(value);
    },
    removeItem: () => { throw new Error("Full"); },
  } });
  roll(1, 2, 3);
  find("#btnReset").click();
  expect(find("#exportNote").textContent).toContain("副本更新失敗");
  find("#btnRestore").click();
  expect(rolls()).toEqual([[1, 2, 3]]);
  expect(find("#exportNote").textContent).toContain("副本更新失敗");
});

it("moves between tabs with the keyboard and keeps focus after re-rendering", () => {
  roll(1, 2, 3, 4, 5, 6);
  const tab = (key) => find(`[data-tab="${key}"]`);
  tab("overview").focus();
  for (const [key, expected] of [["ArrowLeft", "trend"], ["ArrowRight", "overview"], ["End", "trend"], ["Home", "overview"], ["x", "overview"]]) {
    press(document.activeElement, key);
    expect(document.activeElement).toBe(tab(expected));
    expect(app.getUi().activeTab).toBe(expected);
  }
  expect(document.querySelectorAll('[role="tab"][tabindex="0"]')).toHaveLength(1);
  press(find("#statsPanel"), "ArrowRight");
  expect(app.getUi().activeTab).toBe("overview");

  find('[data-filter="big"]').focus();
  document.activeElement.click();
  expect(document.activeElement).toBe(find('[data-filter="big"]'));

  find('[data-delete-round="1"]').focus();
  document.activeElement.click();
  expect(document.activeElement).toBe(find(".dicePanel"));
});

it("reports a rejected clipboard write", async () => {
  app.destroy();
  mount({ clipboard: { writeText: () => Promise.reject(new Error("Denied")) } });
  app.copySummary();
  await vi.waitFor(() => expect(find("#exportNote").textContent).toContain("無法複製"));
});

it("draws the right number of pips and animates only the new die", () => {
  const host = document.createElement("div");
  for (const value of DIE_VALUES) {
    host.innerHTML = dieFace(value);
    expect(host.querySelectorAll("circle")).toHaveLength(value);
    expect(host.firstChild.getAttribute("aria-label")).toBe(String(value));
  }
  host.innerHTML = renderCurrentRound(calculateStatistics([{ rolls: [4, 5] }]), { fresh: true });
  expect([...host.querySelectorAll(".die")].map((die) => die.classList.contains("is-fresh"))).toEqual([false, true]);
  host.innerHTML = renderCurrentRound(calculateStatistics([{ rolls: [4, 5, 6] }]), { fresh: true });
  expect(host.querySelectorAll(".die.is-fresh")).toHaveLength(3);
  expect(host.querySelector(".seal").textContent).toBe("大");
});

it("changes nothing and offers no restore when a repeat cannot be saved", () => {
  app.destroy();
  let full = false;
  mount({ storage: {
    getItem: () => writes.at(-1) ?? null,
    setItem: (key, value) => {
      if (full) throw new Error("Full");
      if (key === "dice_sessions_v3") writes.push(value);
    },
    removeItem: () => {},
  } });
  roll(1, 2, 3);
  full = true;
  app.repeatLastRound();
  expect(rolls()).toEqual([[1, 2, 3]]);
  expect(find("#btnRestore").hidden).toBe(true);
  expect(find("#exportNote").textContent).toContain("儲存失敗");
});

it.each([
  ["clearing all rounds", "#btnReset", [[1, 2, 3], [4, 5]]],
  ["deleting the only round", '[data-delete-round="0"]', [[1, 2, 3]]],
])("keeps restore available when undo is pressed on empty history after %s", (_name, action, expected) => {
  roll(...expected.flat());
  const before = app.getHistory();
  find(action).click();
  expect(app.getHistory()).toEqual([]);
  writes.length = 0;

  press(document, "Backspace");
  press(document, "Backspace", { repeat: true });
  app.undo();
  app.reset();
  expect(writes).toEqual([]);
  expect(find("#btnRestore").hidden).toBe(false);

  find("#btnRestore").click();
  expect(app.getHistory()).toEqual(before);
  press(document, "Backspace");
  expect(rolls().flat()).toEqual(expected.flat().slice(0, -1));
});

it.each(['[data-quick="repeat"]', '[data-quick="favorite"]', '[data-favorite="1-2-3"]'])(
  "moves focus to the dice pad when a digit disables %s", (selector) => {
    roll(1, 2, 3);
    find('[data-quick="favorite"]').click();
    find(selector).focus();
    press(document.activeElement, "4");
    expect(find(selector).disabled).toBe(true);
    expect(document.activeElement).toBe(find(".dicePanel"));
  },
);

it.each(["#btnUndo", "#btnReset"])("moves focus to the dice pad when %s empties the history", (selector) => {
  roll(1);
  find(selector).focus();
  document.activeElement.click();
  expect(find(selector).disabled).toBe(true);
  expect(document.activeElement).toBe(find(".dicePanel"));
});

it("moves focus to the dice pad when a digit withdraws the focused restore button", () => {
  roll(1, 2, 3);
  find("#btnReset").click();
  find("#btnRestore").focus();
  press(document.activeElement, "4");
  expect(find("#btnRestore").hidden).toBe(true);
  expect(document.activeElement).toBe(find(".dicePanel"));
});
