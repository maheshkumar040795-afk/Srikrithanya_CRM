// ============================================================
// Item suggestions — while typing an item description in the Invoice or
// BOQ / Quotation items table, suggests "Category - Item" from the Suppliers
// list (e.g. typing "butterfly" lists "Butterfly Valve - 10mm", …).
// Purely a convenience: any description can still be typed by hand.
// Supplier rates are purchase prices, so they are deliberately NOT filled
// into (or shown on) client-facing documents.
// ============================================================

const ITEM_SUGGEST_MAX = 60;
const ITEM_SUGGEST_REFRESH_MS = 10 * 60 * 1000;
let itemSuggestLoadedAt = 0;
let itemSuggestLoading = null;   // in-flight promise, so parallel callers share one request
let itemSuggestFailed = false;
let itemSuggestInput = null;     // the description input the dropdown currently belongs to
let itemSuggestMatches = [];
let itemSuggestActive = -1;

/** Loads the supplier list into the shared supplierPricesCache (js/suppliers.js). Never throws. */
function ensureSupplierItems() {
  if (itemSuggestLoading) return itemSuggestLoading;
  if (!isSupplierBackendConfigured()) { itemSuggestFailed = true; return Promise.resolve(); }
  if (supplierPricesCache.length && Date.now() - itemSuggestLoadedAt < ITEM_SUGGEST_REFRESH_MS) return Promise.resolve();
  itemSuggestLoading = callAppsScript({ action: "supplierList" }).then(result => {
    if (!result.success) throw new Error(result.error || "Couldn't load supplier items.");
    supplierPricesCache = result.rows || [];
    itemSuggestLoadedAt = Date.now();
    itemSuggestFailed = false;
  }).catch(err => {
    console.error(err);
    itemSuggestFailed = true;
  }).then(() => { itemSuggestLoading = null; });
  return itemSuggestLoading;
}

/** "Butterfly Valve" + "10mm" → "Butterfly Valve - 10mm"; no repeat if the item already names its category. */
function supplierItemLabel(row) {
  const category = String(row.Category || "").trim();
  const item = String(row.Item || "").trim();
  if (!category || !item) return category || item;
  return item.toLowerCase().includes(category.toLowerCase()) ? item : `${category} - ${item}`;
}

/** Every typed word must appear in the category/item, in any order. A number only matches
 *  from its first digit, so "50mm" finds 50mm but not 150mm. One entry per item, however
 *  many companies have quoted it. */
function findSupplierItems(query) {
  const words = String(query || "").toLowerCase().split(/[\s\-–,]+/).filter(Boolean);
  if (!words.length) return [];
  const unique = new Map();
  supplierPricesCache.forEach(row => {
    const label = supplierItemLabel(row);
    if (!label) return;
    const key = label.toLowerCase().replace(/\s+/g, " ");
    const unit = String(row.Unit || "").trim();
    const seen = unique.get(key);
    if (seen) { if (!seen.unit) seen.unit = unit; return; }
    const spaced = `${row.Category || ""} ${row.Item || ""}`.toLowerCase();
    const joined = spaced.replace(/\s+/g, "");
    const matches = words.every(w => {
      if (!/^\d/.test(w)) return spaced.includes(w) || joined.includes(w);
      const startsNumber = (text) => {
        for (let i = text.indexOf(w); i >= 0; i = text.indexOf(w, i + 1)) {
          if (i === 0 || !/[\d.]/.test(text[i - 1])) return true;
        }
        return false;
      };
      return startsNumber(spaced) || startsNumber(spaced.replace(/(\d)\s+(?=[a-z])/g, "$1"));
    });
    if (matches) unique.set(key, { label, unit, first: key.startsWith(words[0]) ? 0 : 1 });
  });
  return Array.from(unique.values())
    .sort((a, b) => a.first - b.first || a.label.localeCompare(b.label, "en", { numeric: true }))
    .slice(0, ITEM_SUGGEST_MAX);
}

// The dropdown lives on <body> with fixed positioning: the items table scrolls
// sideways on small screens and would otherwise clip it.
function itemSuggestList() {
  let list = document.getElementById("itemSuggestList");
  if (!list) {
    list = document.createElement("div");
    list.id = "itemSuggestList";
    list.className = "autocomplete-list item-suggest-list";
    // mousedown + preventDefault keeps focus in the input, so blur doesn't close the list first
    list.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const el = e.target.closest(".autocomplete-item");
      if (el) pickItemSuggestion(Number(el.getAttribute("data-index")));
    });
    document.body.appendChild(list);
  }
  return list;
}

function positionItemSuggest() {
  if (!itemSuggestInput) return;
  const list = itemSuggestList();
  const r = itemSuggestInput.getBoundingClientRect();
  const width = Math.min(Math.max(r.width, 300), window.innerWidth - 16);
  const below = window.innerHeight - r.bottom - 12;
  const above = r.top - 12;
  const openUp = below < 180 && above > below;
  list.style.width = `${width}px`;
  list.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
  list.style.maxHeight = `${Math.min(280, openUp ? above : below)}px`;
  list.style.top = openUp ? "auto" : `${r.bottom + 4}px`;
  list.style.bottom = openUp ? `${window.innerHeight - r.top + 4}px` : "auto";
}

function closeItemSuggest() {
  itemSuggestInput = null;
  itemSuggestMatches = [];
  itemSuggestActive = -1;
  const list = document.getElementById("itemSuggestList");
  if (list) list.classList.remove("open");
}

function refreshItemSuggest(input) {
  const query = input.value.trim();
  if (query.length < 2) { closeItemSuggest(); return; }
  itemSuggestInput = input;
  itemSuggestActive = -1;
  itemSuggestMatches = findSupplierItems(query);
  const list = itemSuggestList();

  if (itemSuggestMatches.length) {
    list.innerHTML = itemSuggestMatches.map((m, i) => `
      <div class="autocomplete-item" data-index="${i}">
        <div class="ac-name">${escapeHtml(m.label)}</div>
        ${m.unit ? `<div class="ac-sub">Unit: ${escapeHtml(m.unit)}</div>` : ""}
      </div>
    `).join("");
  } else if (!supplierPricesCache.length && itemSuggestLoading) {
    list.innerHTML = '<div class="autocomplete-empty">Loading items from Suppliers…</div>';
  } else if (!supplierPricesCache.length && itemSuggestFailed) {
    list.innerHTML = '<div class="autocomplete-empty">Couldn\'t load items from Suppliers. You can type the description manually.</div>';
  } else {
    closeItemSuggest(); // nothing similar in Suppliers — stay out of the way of manual typing
    return;
  }
  list.scrollTop = 0;
  positionItemSuggest();
  list.classList.add("open");
}

function pickItemSuggestion(index) {
  const input = itemSuggestInput;
  const match = itemSuggestMatches[index];
  if (!input || !match) return;
  closeItemSuggest();
  const setValue = (el, value) => {
    el.value = value;
    // runs the table's own input handler, which stores the value on the row and refreshes totals
    const ev = new Event("input", { bubbles: true });
    ev.fromItemSuggest = true;
    el.dispatchEvent(ev);
  };
  setValue(input, match.label);
  const unitInput = input.closest("tr").querySelector('input[data-field="unit"]'); // BOQ only; invoices have no unit
  if (unitInput && match.unit) setValue(unitInput, match.unit);
}

function wireItemSuggest(bodyId) {
  const body = document.getElementById(bodyId);
  const isDescription = (el) => el.matches && el.matches('input[data-field="description"]');

  body.addEventListener("focusin", (e) => {
    if (!isDescription(e.target)) return;
    e.target.setAttribute("autocomplete", "off");
    ensureSupplierItems();
  });
  body.addEventListener("input", (e) => {
    if (e.fromItemSuggest || !isDescription(e.target)) return;
    const input = e.target;
    const pending = ensureSupplierItems();
    refreshItemSuggest(input);
    if (!supplierPricesCache.length) {
      pending.then(() => { if (document.activeElement === input) refreshItemSuggest(input); });
    }
  });
  body.addEventListener("focusout", (e) => { if (e.target === itemSuggestInput) closeItemSuggest(); });
  body.addEventListener("keydown", (e) => {
    if (e.target !== itemSuggestInput || !itemSuggestMatches.length) return;
    const items = itemSuggestList().querySelectorAll(".autocomplete-item");
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      itemSuggestActive = e.key === "ArrowDown"
        ? Math.min(itemSuggestActive + 1, items.length - 1)
        : Math.max(itemSuggestActive - 1, 0);
      items.forEach((it, i) => it.classList.toggle("active", i === itemSuggestActive));
      items[itemSuggestActive].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && itemSuggestActive >= 0) {
      e.preventDefault();
      pickItemSuggestion(itemSuggestActive);
    } else if (e.key === "Escape") {
      closeItemSuggest();
    }
  });
}

function wireItemSuggestions() {
  wireItemSuggest("itemsBody");
  wireItemSuggest("boqItemsBody");
  window.addEventListener("scroll", positionItemSuggest, true);
  window.addEventListener("resize", positionItemSuggest);
}
