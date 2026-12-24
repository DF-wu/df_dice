export const FAVORITES_STORAGE_KEY = "dice_favorites";
export const FAVORITES_LIMIT = 6;

const COMBO = /^[1-6]-[1-6]-[1-6]$/;

export function toCombo(rolls) {
  return rolls.join("-");
}

export function fromCombo(combo) {
  return combo.split("-").map(Number);
}

export function parseFavorites(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }
  return [...new Set(raw.filter((entry) => typeof entry === "string" && COMBO.test(entry)))].slice(0, FAVORITES_LIMIT);
}
