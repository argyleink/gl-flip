/**
 * CustomSelect - Aligned Dropdown Select Component
 *
 * Adapted directly from Adam Argyle's Nice Select (https://nerdy.dev/nice-select)
 * with WeakMap offset caching, scrollability detection, and deferred anchor-offset
 * updates so GlFlip's iOS 27 close morph always collapses from the picker's true rect.
 */

const CONFIG = Object.freeze({
  pickerBorder: 1,
  pickerPadding: 8,

  itemHeight: 40, // 38px block-size + 2px border (1px top + 1px bottom)
  itemGap: 2,

  // Optgroups (grouped options)
  legendHeight: 35, // 10px top + ~9px cap + 10px bottom + 6px margin-block-end
  optgroupBorder: 1, // Border between optgroups (border-block-start on non-first)
  optgroupTopPad: 10, // 2px margin-block-start + 8px padding-block-start below divider
  optgroupGap: 8, // Padding between optgroups (padding-block-end on non-last)
  optgroupGapScrollable: 0,

  // Scrolling threshold (380px max - 16px padding - 2px borders)
  maxContentHeight: 380 - 18,
});

const offsetCaches = new WeakMap();
const pendingScrollTops = new WeakMap();

function calculateOffsets(select, isScrollable = false) {
  const cache = new Map();
  offsetCaches.set(select, cache);

  let offset = CONFIG.pickerBorder + CONFIG.pickerPadding;

  const wrapper = select.querySelector(".list");
  if (!wrapper) return 0;

  const optgroups = wrapper.querySelectorAll("optgroup");
  const lastOptgroup = optgroups[optgroups.length - 1];
  const allVisibleOptions = wrapper.querySelectorAll("option:not([hidden])");
  const lastOption = allVisibleOptions[allVisibleOptions.length - 1];

  let isFirstOptgroup = true;

  for (const child of wrapper.children) {
    if (child.tagName === "OPTION" && !child.hidden) {
      cache.set(child.value, offset);
      offset += CONFIG.itemHeight;
      if (child !== lastOption) offset += CONFIG.itemGap;
    } else if (child.tagName === "OPTGROUP") {
      if (!isFirstOptgroup) offset += CONFIG.optgroupBorder + CONFIG.optgroupTopPad;
      isFirstOptgroup = false;

      if (child.querySelector("legend")) offset += CONFIG.legendHeight;

      const groupOptions = child.querySelectorAll("option:not([hidden])");
      const lastGroupOption = groupOptions[groupOptions.length - 1];

      for (const opt of groupOptions) {
        cache.set(opt.value, offset);
        offset += CONFIG.itemHeight;
        if (opt !== lastGroupOption) offset += CONFIG.itemGap;
      }

      if (child !== lastOptgroup) offset += CONFIG.optgroupGap;
      else if (isScrollable) offset += CONFIG.optgroupGapScrollable;
    }
  }

  return offset + CONFIG.pickerPadding + CONFIG.pickerBorder;
}

function determineScrollability(select) {
  const contentHeight = calculateOffsets(select, false);
  const maxHeight = Math.min(CONFIG.maxContentHeight, globalThis.innerHeight * 0.8);
  const isScrollable = contentHeight > maxHeight;

  select.classList.toggle("scrollable", isScrollable);
  if (isScrollable) calculateOffsets(select, true);
}

export function getOffset(select, scrollTop = 0) {
  const selectedOption = select.selectedOptions[0];
  if (!selectedOption || selectedOption.hidden) return 0;

  const cache = offsetCaches.get(select);
  const baseOffset = cache?.get(selectedOption.value) ?? 0;
  return Math.max(0, baseOffset - scrollTop);
}

export function updateOffset(select, scrollTop = 0) {
  const offset = getOffset(select, scrollTop);
  select.style.setProperty("--_select-anchor-offset", `${offset}px`);
}

function handleChange(event) {
  const select = event.currentTarget;
  const wrapper = select.querySelector(".list");
  const scrollTop = wrapper?.scrollTop ?? 0;
  pendingScrollTops.set(select, scrollTop);

  // When GlFlip manages the morph, demo.js calls commitPendingOffset() after the
  // close animation settles so the closing droplet leaves from its real resting rect.
  const stage = select.closest(".sl-stage");
  if (stage?.dataset.glSelect === "active") return;

  select.addEventListener(
    "transitionend",
    () => updateOffset(select, scrollTop),
    { once: true },
  );
}

export function commitPendingOffset(select) {
  const scrollTop = pendingScrollTops.get(select) ?? 0;
  pendingScrollTops.delete(select);
  updateOffset(select, scrollTop);
}

export function initSelect(select) {
  determineScrollability(select);
  updateOffset(select);
  select.addEventListener("change", handleChange);
}

export function init(root = document) {
  root.querySelectorAll("select.nice-select").forEach(initSelect);
}

export function refresh(select) {
  determineScrollability(select);
  updateOffset(select);
}

export const _config = CONFIG;
export const _getOffset = getOffset;

export default { init, initSelect, refresh, updateOffset, commitPendingOffset, _config, _getOffset };
