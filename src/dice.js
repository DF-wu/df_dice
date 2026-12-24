import { DIE_MAX, DIE_MIN } from "./history.js";

// Pip positions on a 60 × 60 face.
const PIPS = {
  1: [[30, 30]],
  2: [[17, 17], [43, 43]],
  3: [[16, 16], [30, 30], [44, 44]],
  4: [[17, 17], [43, 17], [17, 43], [43, 43]],
  5: [[16, 16], [44, 16], [30, 30], [16, 44], [44, 44]],
  6: [[17, 15], [43, 15], [17, 30], [43, 30], [17, 45], [43, 45]],
};

export const DIE_VALUES = Array.from({ length: DIE_MAX - DIE_MIN + 1 }, (_value, index) => DIE_MIN + index);

// Dice used in Taiwan and Hong Kong paint the one and the four red.
export function dieFace(value, { className = "", decorative = false } = {}) {
  const radius = value === 1 ? 10 : 6;
  const tone = value === 1 || value === 4 ? " is-red" : "";
  const access = decorative ? 'aria-hidden="true"' : `role="img" aria-label="${value}"`;
  const pips = PIPS[value].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${radius}" />`).join("");
  return `<svg class="die${tone}${className === "" ? "" : ` ${className}`}" viewBox="0 0 60 60" ${access}><rect x="1" y="1" width="58" height="58" rx="13" />${pips}</svg>`;
}
