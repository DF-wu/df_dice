import { createDiceApp, openStorage } from "./app.js";

createDiceApp({
  document: window.document,
  storage: openStorage(window),
  clipboard: window.navigator.clipboard ?? null,
});
