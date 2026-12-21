// ============================================================
// BOQ — Bill of Quantities / quotations. Items with Qty × Unit Rate
// (Unit Rate = Material Rate + Labour Rate),
// a user-entered GST % (split evenly into CGST + SGST), save to
// Firestore, and export as a formatted PDF. Reuses SELLER, BANK,
// PDF_OPTS and waitForImages from js/invoice.js.
// ============================================================

let currentBoqId = null;
let boqItemRows = []; // [{ id, description, hsn, unit, qty, materialRate, labourRate, rate }]

// Unit Rate = Material Rate + Labour Rate; Amount = Qty × Unit Rate.
// `rate` is kept on every item (= unit rate) so older code / records keep working.
function boqUnitRate(r) { return (Number(r.materialRate) || 0) + (Number(r.labourRate) || 0); }
function boqAmount(r) { return (Number(r.qty) || 0) * boqUnitRate(r); }

/** Older BOQs/Quotations only stored a single `rate` — treat it as the Material Rate. */
function normalizeBoqItem(it) {
  const out = Object.assign({}, it);
  if (out.materialRate === undefined && out.labourRate === undefined) {
    out.materialRate = Number(out.rate) || 0;
    out.labourRate = 0;
  }
  out.materialRate = Number(out.materialRate) || 0;
  out.labourRate = Number(out.labourRate) || 0;
  out.rate = boqUnitRate(out);
  return out;
}
let allBoqs = [];

// ---------------- Items table ----------------

function addBoqItemRow(prefill) {
  const row = Object.assign({
    id: uid("boqitem"),
    description: "",
    hsn: "",
    unit: "",
    qty: 1,
    materialRate: 0,
    labourRate: 0,
    rate: 0
  }, prefill || {});
  boqItemRows.push(row);
  renderBoqItemsTable();
}

// Inserts a blank item directly above the row with this id — e.g. with items
// 1–4 already entered, "insert" on row 2 puts a new empty item in position 2
// and the old 2–4 move down to 3–5. Order is saved exactly as shown.
function insertBoqItemRowAbove(id) {
  const idx = boqItemRows.findIndex(r => r.id === id);
  if (idx < 0) return;
  boqItemRows.splice(idx, 0, { id: uid("boqitem"), description: "", hsn: "", unit: "", qty: 1, materialRate: 0, labourRate: 0, rate: 0 });
  renderBoqItemsTable();
  focusNewItemRow("boqItemsBody", idx);
}

function removeBoqItemRow(id) {
  boqItemRows = boqItemRows.filter(r => r.id !== id);
  if (boqItemRows.length === 0) addBoqItemRow();
  else renderBoqItemsTable();
}

function renderBoqItemsTable() {
  const body = document.getElementById("boqItemsBody");
  body.innerHTML = "";
  boqItemRows.forEach((row, idx) => {
    const amount = boqAmount(row);
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="col-sl">${idx + 1}</td>
      <td><input type="text" value="${escapeHtml(row.description)}" placeholder="e.g. Supply and installation of fire hydrant piping" data-field="description" data-id="${row.id}" /></td>
      <td class="col-hsn"><input type="text" value="${escapeHtml(row.hsn || "")}" placeholder="HSN/SAC" data-field="hsn" data-id="${row.id}" /></td>
      <td class="col-unit"><input type="text" value="${escapeHtml(row.unit)}" placeholder="Rmt / No / LS" data-field="unit" data-id="${row.id}" /></td>
      <td class="col-qty"><input type="number" min="0" step="1" value="${row.qty}" data-field="qty" data-id="${row.id}" /></td>
      <td class="col-rate"><input type="number" min="0" step="0.01" value="${row.materialRate}" data-field="materialRate" data-id="${row.id}" aria-label="Rate" /></td>
      <td class="col-rate col-labour"><input type="number" min="0" step="0.01" value="${row.labourRate}" data-field="labourRate" data-id="${row.id}" aria-label="Labour rate" /></td>
      <td class="col-unitrate">${fmtMoney(boqUnitRate(row))}</td>
      <td class="col-amt">${fmtMoney(amount)}</td>
      <td class="col-row-actions">
        <div class="item-row-actions">
          <button type="button" class="row-insert" data-insert="${row.id}" title="Insert a new item above this one" aria-label="Insert item above item ${idx + 1}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
          <button type="button" class="row-remove" data-remove="${row.id}" title="Remove item" aria-label="Remove item ${idx + 1}">✕</button>
        </div>
      </td>
    `;
    body.appendChild(tr);
  });

  body.querySelectorAll("input").forEach(inp => {
    inp.addEventListener("input", (e) => {
      const id = e.target.getAttribute("data-id");
      const field = e.target.getAttribute("data-field");
      const row = boqItemRows.find(r => r.id === id);
      if (!row) return;
      row[field] = (field === "qty" || field === "materialRate" || field === "labourRate") ? Number(e.target.value) : e.target.value;
      row.rate = boqUnitRate(row);
      recalcBoqTotals();
      const tr = e.target.closest("tr");
      tr.querySelector(".col-unitrate").textContent = fmtMoney(boqUnitRate(row));
      tr.querySelector(".col-amt").textContent = fmtMoney(boqAmount(row));
    });
  });
  body.querySelectorAll("[data-remove]").forEach(btn => {
    btn.addEventListener("click", (e) => removeBoqItemRow(e.target.getAttribute("data-remove")));
  });
  body.querySelectorAll("[data-insert]").forEach(btn => {
    btn.addEventListener("click", (e) => insertBoqItemRowAbove(e.currentTarget.getAttribute("data-insert")));
  });

  recalcBoqTotals();
}

// ---------------- Optional Labour Rate column ----------------
// Off by default: one "Rate" column on the form and the printed document. Ticking
// Columns → Labour Rate splits it into Material Rate + Labour Rate = Unit Rate.
// The choice is saved with each BOQ/Quotation (showLabour).

function isBoqLabourShown() {
  return document.getElementById("b_showLabour").checked;
}

function setBoqLabourShown(show) {
  document.getElementById("b_showLabour").checked = show;
  document.getElementById("boqItemsTable").setAttribute("data-labour", show ? "on" : "off");
  document.getElementById("b_rateHeading").textContent = show ? "Material Rate (₹)" : "Rate (₹)";
  document.getElementById("b_rateFormula").textContent = show
    ? "Unit Rate = Material Rate + Labour Rate · Amount = Qty × Unit Rate."
    : "Amount = Qty × Rate.";
}

function wireBoqColumnChooser() {
  const chooser = document.getElementById("b_columnChooser");
  document.getElementById("b_showLabour").addEventListener("change", (e) => {
    const show = e.target.checked;
    if (!show && boqItemRows.some(r => Number(r.labourRate))) {
      // A hidden labour rate must not stay inside the totals, so it is removed, not just hidden.
      if (!confirm("This will remove the labour rates you entered, and the total will change. Continue?")) {
        e.target.checked = true;
        return;
      }
      boqItemRows.forEach(r => { r.labourRate = 0; r.rate = boqUnitRate(r); });
    }
    setBoqLabourShown(show);
    renderBoqItemsTable();
    chooser.open = false;
  });
  document.addEventListener("click", (e) => { if (!chooser.contains(e.target)) chooser.open = false; });
  chooser.addEventListener("keydown", (e) => { if (e.key === "Escape") chooser.open = false; });
}

// ---------------- GST type (IGST / CGST+SGST / Exempted) ----------------
function updateBoqGstTypeUI() {
  const gstType = document.getElementById("b_gstType").value;
  document.getElementById("b_gstInputsCgstSgst").style.display = gstType === "CGST_SGST" ? "" : "none";
  document.getElementById("b_gstInputsIgst").style.display = gstType === "IGST" ? "" : "none";
  document.getElementById("b_igstRow").style.display = gstType === "IGST" ? "" : "none";
  document.getElementById("b_cgstRow").style.display = gstType === "CGST_SGST" ? "" : "none";
  document.getElementById("b_sgstRow").style.display = gstType === "CGST_SGST" ? "" : "none";
  document.getElementById("b_gstLaterRow").style.display = gstType === "WILL_BE_ADDED" ? "" : "none";
  document.getElementById("b_totalLabel").textContent = gstType === "WILL_BE_ADDED" ? "Total (excluding GST)" : "Total (Net Amount)";
}

function wireBoqGstTypeControls() {
  document.getElementById("b_gstType").addEventListener("change", () => { updateBoqGstTypeUI(); recalcBoqTotals(); });
  document.getElementById("b_cgstPercent").addEventListener("input", recalcBoqTotals);
  document.getElementById("b_sgstPercent").addEventListener("input", recalcBoqTotals);
  document.getElementById("b_igstPercent").addEventListener("input", recalcBoqTotals);
  document.getElementById("b_discountPercent").addEventListener("input", recalcBoqTotals);
  updateBoqGstTypeUI();
}

function recalcBoqTotals() {
  const subTotal = boqItemRows.reduce((sum, r) => sum + boqAmount(r), 0);
  // Discount % is taken off the Sub Total; GST is charged on what's left (Taxable Value).
  const disc = computeDiscount(subTotal, document.getElementById("b_discountPercent").value);
  const taxable = disc.taxable;
  const gstType = document.getElementById("b_gstType").value;

  let igstPercent = 0, cgstPercent = 0, sgstPercent = 0;
  let igst = 0, cgst = 0, sgst = 0;

  if (gstType === "IGST") {
    igstPercent = Number(document.getElementById("b_igstPercent").value) || 0;
    igst = taxable * igstPercent / 100;
  } else if (gstType === "CGST_SGST") {
    cgstPercent = Number(document.getElementById("b_cgstPercent").value) || 0;
    sgstPercent = Number(document.getElementById("b_sgstPercent").value) || 0;
    cgst = taxable * cgstPercent / 100;
    sgst = taxable * sgstPercent / 100;
  }
  // EXEMPTED / WILL_BE_ADDED — no GST in this total (WILL_BE_ADDED prints "GST: Will be added")

  const total = taxable + igst + cgst + sgst;

  const showDisc = disc.discount > 0;
  document.getElementById("b_subRow").style.display = showDisc ? "" : "none";
  document.getElementById("b_discRow").style.display = showDisc ? "" : "none";
  document.getElementById("b_subTotal").textContent = fmtMoney(subTotal);
  document.getElementById("b_discLabel").textContent = `Less: Discount @ ${disc.discountPercent}%`;
  document.getElementById("b_discount").textContent = "− " + fmtMoney(disc.discount);
  document.getElementById("b_taxable").textContent = fmtMoney(taxable);
  document.getElementById("b_igstLabel").textContent = `IGST @ ${igstPercent}%`;
  document.getElementById("b_igst").textContent = fmtMoney(igst);
  document.getElementById("b_cgstLabel").textContent = `CGST @ ${cgstPercent}%`;
  document.getElementById("b_cgst").textContent = fmtMoney(cgst);
  document.getElementById("b_sgstLabel").textContent = `SGST @ ${sgstPercent}%`;
  document.getElementById("b_sgst").textContent = fmtMoney(sgst);
  document.getElementById("b_total").textContent = fmtMoney(total);
  document.getElementById("b_words").textContent = "Amount in words: " + numberToWordsIndian(total);

  return { subTotal, discountPercent: disc.discountPercent, discount: disc.discount, taxable, gstType, igstPercent, igst, cgstPercent, cgst, sgstPercent, sgst, total };
}

// ---------------- Document type (BOQ / Quotation) ----------------
// Same form, same Firestore collection — docType only changes the wording
// on the screen and on the printed/PDF document. Older records have no
// docType and are treated as "BOQ".

function getBoqDocMeta(docType) {
  if (docType === "QUOTATION") {
    return { type: "QUOTATION", short: "Quotation", title: "QUOTATION", refLabel: "QUOTATION REF", noLabel: "Quotation No", dateWord: "quotation" };
  }
  return { type: "BOQ", short: "BOQ", title: "BILL OF QUANTITIES (BOQ)", refLabel: "BOQ REF", noLabel: "BOQ No", dateWord: "BOQ" };
}

function updateBoqDocTypeUI() {
  const meta = getBoqDocMeta(document.getElementById("b_docType").value);
  document.getElementById("b_detailsHeading").textContent = meta.short + " details";
  document.getElementById("b_noLabel").textContent = meta.noLabel + ".";
  document.getElementById("b_dateLabel").textContent = meta.short + " Date";
  document.getElementById("b_boqNo").placeholder = meta.type === "QUOTATION" ? "e.g. QTN-001" : "e.g. BOQ-001";
  document.getElementById("saveBoqBtn").textContent = "Save " + meta.short;
  document.getElementById("newBoqBtn").textContent = "New " + meta.short;
}

function wireBoqDocTypeControl() {
  document.getElementById("b_docType").addEventListener("change", updateBoqDocTypeUI);
  updateBoqDocTypeUI();
}

// ---------------- BOQ numbering ----------------

async function reserveNextBoqNumber() {
  const counterRef = db.collection("counters").doc("boqs");
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(counterRef);
    const next = doc.exists ? (doc.data().value || 0) + 1 : 1;
    tx.set(counterRef, { value: next }, { merge: true });
    return "BOQ-" + String(next).padStart(3, "0");
  });
}

// ---------------- Form <-> data ----------------

function resetBoqForm(newNumber) {
  currentBoqId = null;
  boqItemRows = [];
  // Keep whichever document type the user last picked when starting a new one
  updateBoqDocTypeUI();
  document.getElementById("b_boqNo").value = newNumber || "";
  document.getElementById("b_boqDate").value = todayISO();
  document.getElementById("b_projectName").value = "";
  document.getElementById("b_projectLocation").value = "";
  document.getElementById("b_clientName").value = "";
  document.getElementById("b_clientAddress").value = "";
  document.getElementById("b_clientContact").value = "";
  document.getElementById("b_clientGstin").value = "";
  document.getElementById("b_gstType").value = "CGST_SGST";
  document.getElementById("b_cgstPercent").value = 9;
  document.getElementById("b_sgstPercent").value = 9;
  document.getElementById("b_igstPercent").value = 18;
  document.getElementById("b_discountPercent").value = 0;
  updateBoqGstTypeUI();
  setBoqLabourShown(false);
  setTermsState("b", false, "");
  addBoqItemRow();
}

function startNewBoq() {
  resetBoqForm();
  document.getElementById("b_boqNo").focus();
}

function collectBoqFormData() {
  const totals = recalcBoqTotals();
  return {
    docType: document.getElementById("b_docType").value || "BOQ",
    boqNo: document.getElementById("b_boqNo").value,
    boqDate: document.getElementById("b_boqDate").value,
    projectName: document.getElementById("b_projectName").value,
    projectLocation: document.getElementById("b_projectLocation").value,
    clientName: document.getElementById("b_clientName").value,
    clientAddress: document.getElementById("b_clientAddress").value,
    clientContact: document.getElementById("b_clientContact").value,
    clientGstin: document.getElementById("b_clientGstin").value,
    showLabour: isBoqLabourShown(),
    items: boqItemRows.map(r => ({
      description: r.description, hsn: String(r.hsn || "").trim(), unit: r.unit, qty: Number(r.qty) || 0,
      materialRate: Number(r.materialRate) || 0,
      labourRate: Number(r.labourRate) || 0,
      rate: boqUnitRate(r),          // Unit Rate
      amount: boqAmount(r)
    })),
    subTotal: totals.subTotal,
    discountPercent: totals.discountPercent,
    discountAmount: totals.discount,
    taxableValue: totals.taxable,
    gstType: totals.gstType,
    igstPercent: totals.igstPercent,
    igstAmount: totals.igst,
    cgstPercent: totals.cgstPercent,
    cgstAmount: totals.cgst,
    sgstPercent: totals.sgstPercent,
    sgstAmount: totals.sgst,
    netTotal: totals.total,
    netAmountWords: numberToWordsIndian(totals.total),
    ...getTermsData("b")
  };
}

function loadBoqIntoForm(data, docId) {
  currentBoqId = docId || null;
  document.getElementById("b_docType").value = data.docType === "QUOTATION" ? "QUOTATION" : "BOQ";
  updateBoqDocTypeUI();
  document.getElementById("b_boqNo").value = data.boqNo || "";
  document.getElementById("b_boqDate").value = data.boqDate || todayISO();
  document.getElementById("b_projectName").value = data.projectName || "";
  document.getElementById("b_projectLocation").value = data.projectLocation || "";
  document.getElementById("b_clientName").value = data.clientName || "";
  document.getElementById("b_clientAddress").value = data.clientAddress || "";
  document.getElementById("b_clientContact").value = data.clientContact || "";
  document.getElementById("b_clientGstin").value = data.clientGstin || "";
  // Older BOQs saved before GST type existed used a single "GST %" split evenly into CGST + SGST.
  if (!data.gstType && data.gstPercent != null) {
    document.getElementById("b_gstType").value = "CGST_SGST";
    document.getElementById("b_cgstPercent").value = data.gstPercent / 2;
    document.getElementById("b_sgstPercent").value = data.gstPercent / 2;
  } else {
    document.getElementById("b_gstType").value = data.gstType || "CGST_SGST";
    document.getElementById("b_cgstPercent").value = data.cgstPercent != null ? data.cgstPercent : 9;
    document.getElementById("b_sgstPercent").value = data.sgstPercent != null ? data.sgstPercent : 9;
  }
  document.getElementById("b_igstPercent").value = data.igstPercent != null ? data.igstPercent : 18;
  // Records saved before the discount option have no discountPercent — treat as 0.
  document.getElementById("b_discountPercent").value = Number(data.discountPercent) || 0;
  updateBoqGstTypeUI();
  // BOQs/Quotations saved before T&C existed have no terms fields — treat as off.
  setTermsState("b", !!(data.termsEnabled && data.termsText), data.termsText || "");
  boqItemRows = (data.items || []).map(it => Object.assign({ id: uid("boqitem") }, normalizeBoqItem(it)));
  // Saved before the column was optional: show it only if labour was actually charged.
  setBoqLabourShown(data.showLabour != null ? !!data.showLabour : boqItemRows.some(r => Number(r.labourRate)));
  if (boqItemRows.length === 0) addBoqItemRow();
  else renderBoqItemsTable();
}

async function saveBoq() {
  const data = collectBoqFormData();
  const meta = getBoqDocMeta(data.docType);
  if (!data.boqNo.trim()) { showToast(`Enter a ${meta.short} number before saving.`, "error"); return; }
  if (!data.projectName.trim() && !data.clientName.trim()) {
    showToast("Add a project name or client name before saving.", "error");
    return;
  }
  if (data.items.every(i => !i.description.trim())) {
    showToast("Add at least one item.", "error");
    return;
  }

  const btn = document.getElementById("saveBoqBtn");
  const original = "Save " + meta.short;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';

  try {
    const user = auth.currentUser;
    if (currentBoqId) {
      await db.collection("boqs").doc(currentBoqId).set(Object.assign({}, data, {
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: user ? user.email : null
      }), { merge: true });
      showToast(`${meta.short} updated.`, "success");
    } else {
      const docRef = await db.collection("boqs").add(Object.assign({}, data, {
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        createdBy: user ? user.email : null
      }));
      currentBoqId = docRef.id;
      showToast(`${meta.short} saved.`, "success");
    }
    loadBoqList();
  } catch (err) {
    console.error(err);
    showToast(friendlyFirestoreError(err, "save"), "error");
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

// ---------------- Saved BOQs list ----------------

async function loadBoqList() {
  const body = document.getElementById("boqListBody");
  const empty = document.getElementById("boqListEmpty");
  try {
    const snap = await db.collection("boqs").orderBy("createdAt", "desc").limit(200).get();
    allBoqs = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
  } catch (err) {
    console.error(err);
    body.innerHTML = "";
    empty.style.display = "block";
    empty.querySelector("div").textContent = friendlyFirestoreError(err, "load BOQs");
    return;
  }
  empty.querySelector("div").textContent = "No BOQs or quotations saved yet.";
  renderBoqList(allBoqs);
}

function renderBoqList(list) {
  const body = document.getElementById("boqListBody");
  const empty = document.getElementById("boqListEmpty");
  body.innerHTML = "";
  if (!list.length) {
    empty.style.display = "block";
    return;
  }
  empty.style.display = "none";
  list.forEach(b => {
    const meta = getBoqDocMeta(b.docType);
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${escapeHtml(b.boqNo)}</strong></td>
      <td><span class="pill ${meta.type === "QUOTATION" ? "doc-quotation" : "doc-boq"}">${meta.short}</span></td>
      <td>${escapeHtml(b.projectName || "—")}</td>
      <td>${escapeHtml(b.clientName || "—")}</td>
      <td>${fmtDate(b.boqDate)}</td>
      <td>${fmtMoney(b.netTotal)}</td>
      <td>${escapeHtml((b.createdBy || "—").split("@")[0])}</td>
      <td>${convertButtonHtml(b)}</td>
      <td>
        <div class="row-actions">
          <button class="icon-btn" data-action="preview" title="Preview">👁</button>
          <button class="icon-btn" data-action="edit" title="Edit">✎</button>
          <button class="icon-btn" data-action="download" title="Download PDF">⬇</button>
          <button class="icon-btn" data-action="delete" title="Delete">🗑</button>
        </div>
      </td>
    `;
    tr.querySelectorAll("[data-action]").forEach(btn => {
      btn.addEventListener("click", () => handleBoqListAction(btn.getAttribute("data-action"), b));
    });
    body.appendChild(tr);
  });
}

function handleBoqListAction(action, b) {
  if (action === "convert") {
    handleConvertClick(b);
    return;
  }
  if (action === "preview") {
    openBoqPreview(b);
    return;
  }
  if (action === "edit") {
    loadBoqIntoForm(b, b.id);
    showToast(`Editing ${getBoqDocMeta(b.docType).short} ${b.boqNo}`, "success");
    return;
  }
  if (action === "download") {
    downloadBoqPdf(b);
    return;
  }
  if (action === "delete") {
    const shortName = getBoqDocMeta(b.docType).short;
    if (!confirm(`Delete ${shortName} ${b.boqNo}? This can't be undone.`)) return;
    db.collection("boqs").doc(b.id).delete().then(() => {
      showToast(`${shortName} deleted.`, "success");
      loadBoqList();
    }).catch(err => {
      console.error(err);
      showToast(friendlyFirestoreError(err, "delete"), "error");
    });
  }
}

function wireBoqSearch() {
  document.getElementById("boqSearch").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    if (!q) { renderBoqList(allBoqs); return; }
    renderBoqList(allBoqs.filter(b =>
      (b.boqNo || "").toLowerCase().includes(q) ||
      getBoqDocMeta(b.docType).short.toLowerCase().includes(q) ||
      (b.projectName || "").toLowerCase().includes(q) ||
      (b.clientName || "").toLowerCase().includes(q)
    ));
  });
}

// ---------------- Client autocomplete (reuses clientsCache from js/clients.js) ----------------

function wireBoqClientAutocomplete() {
  const input = document.getElementById("b_clientName");
  const list = document.getElementById("boqClientNameSuggestions");
  let activeIndex = -1;

  const applyClient = (clientId) => {
    const client = (clientsCache || []).find(c => c.id === clientId);
    if (!client) return;
    input.value = client.name || "";
    document.getElementById("b_clientAddress").value = client.address || "";
    applyClientGstin("b_clientGstin", client);
    if (client.contact) document.getElementById("b_clientContact").value = client.contact;
    else if (client.email) document.getElementById("b_clientContact").value = client.email;
  };

  const refresh = () => {
    activeIndex = -1;
    const matches = filterClientsByField(input.value, "name");
    const hasQuery = !!input.value.trim();
    if (matches.length === 0) {
      list.innerHTML = `<div class="autocomplete-empty">${hasQuery ? "No matching client — you can enter the details manually." : "No clients onboarded yet."}</div>`;
    } else {
      list.innerHTML = matches.map(c => `
        <div class="autocomplete-item" data-id="${escapeHtml(c.id)}">
          <div class="ac-name">${escapeHtml(c.name)}</div>
          <div class="ac-sub">${escapeHtml(c.address || "No address on file")}</div>
        </div>
      `).join("");
      list.querySelectorAll(".autocomplete-item").forEach(item => {
        item.addEventListener("mousedown", (e) => {
          e.preventDefault();
          applyClient(item.getAttribute("data-id"));
          list.classList.remove("open");
        });
      });
    }
    list.classList.add("open");
  };

  input.addEventListener("focus", async () => {
    if (!clientsCache.length && typeof loadClientsCache === "function") await loadClientsCache();
    refresh();
  });
  input.addEventListener("input", refresh);
  input.addEventListener("blur", () => { setTimeout(() => list.classList.remove("open"), 150); });
}

// ---------------- Rendering the printable BOQ sheet ----------------

function renderBoqGstRowsHtml(data) {
  // Older saved BOQs predate GST type and used a single "GST %" split evenly into CGST + SGST.
  const gstType = data.gstType || (data.gstPercent != null ? "CGST_SGST" : "CGST_SGST");
  const fmt = (n) => Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 });
  if (gstType === "IGST") {
    return `<tr><td class="lbl-cell">IGST @ ${data.igstPercent != null ? data.igstPercent : 0}%</td><td class="val-cell">₹${fmt(data.igstAmount)}</td></tr>`;
  }
  if (gstType === "EXEMPTED") {
    return `<tr><td class="lbl-cell">GST</td><td class="val-cell">Exempted (₹0.00)</td></tr>`;
  }
  if (gstType === "WILL_BE_ADDED") {
    return `<tr><td class="lbl-cell">GST</td><td class="val-cell">Will be added</td></tr>`;
  }
  const cgstPercent = data.cgstPercent != null ? data.cgstPercent : (data.gstPercent != null ? data.gstPercent / 2 : 9);
  const sgstPercent = data.sgstPercent != null ? data.sgstPercent : (data.gstPercent != null ? data.gstPercent / 2 : 9);
  return `
    <tr><td class="lbl-cell">CGST @ ${cgstPercent}%</td><td class="val-cell">₹${fmt(data.cgstAmount)}</td></tr>
    <tr><td class="lbl-cell">SGST @ ${sgstPercent}%</td><td class="val-cell">₹${fmt(data.sgstAmount)}</td></tr>
  `;
}

function renderBoqHTML(data) {
  const meta = getBoqDocMeta(data.docType);
  const money = v => Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Material / Labour / Unit Rate columns print only when Labour Rate was switched on.
  // Documents saved before these options existed (no showLabour / no hsn) keep the layout
  // they had, so anything already sent to a client prints unchanged.
  const split = data.showLabour != null
    ? !!data.showLabour
    : (data.items || []).some(it => it.materialRate !== undefined || it.labourRate !== undefined);
  const withHsn = (data.items || []).some(it => it.hsn !== undefined);
  const itemsHtml = (data.items || []).map((it, idx) => {
    const n = split ? normalizeBoqItem(it) : it;
    return `
    <tr>
      <td class="center">${idx + 1}</td>
      <td>${escapeHtml(it.description)}</td>
      ${withHsn ? `<td class="center">${escapeHtml(it.hsn || "")}</td>` : ""}
      <td class="center">${escapeHtml(it.unit)}</td>
      <td class="center">${it.qty}</td>
      ${split ? `
      <td class="num">${money(n.materialRate)}</td>
      <td class="num">${money(n.labourRate)}</td>
      <td class="num">${money(n.rate)}</td>
      <td class="num">${money((Number(it.qty) || 0) * n.rate)}</td>` : `
      <td class="num">${money(it.rate)}</td>
      <td class="num">${money(it.amount)}</td>`}
    </tr>
  `;
  }).join("");
  const hsnHead = withHsn ? `<th style="width:58px;">HSN / SAC</th>` : "";
  const headHtml = split ? `
          <th style="width:28px;">Sl No</th>
          <th>Description of Work / Item</th>
          ${hsnHead}
          <th style="width:44px;">Unit</th>
          <th style="width:40px;">Qty</th>
          <th style="width:76px;">Material Rate</th>
          <th style="width:72px;">Labour Rate</th>
          <th style="width:78px;">Unit Rate</th>
          <th style="width:88px;">Amount</th>` : `
          <th style="width:28px;">Sl No</th>
          <th>Description of Work / Item</th>
          ${hsnHead}
          <th style="width:60px;">Unit</th>
          <th style="width:50px;">Qty</th>
          <th style="width:80px;">Rate</th>
          <th style="width:90px;">Amount</th>`;

  return `
    <div class="inv-title">${meta.title}</div>
    <table class="inv-head-table">
      <tr>
        <td style="width:70px;"><img src="assets/logo.png" alt="logo" /></td>
        <td>
          <div class="inv-co-name">${SELLER.name}</div>
          <div><strong>Office Address:</strong> ${SELLER.address}</div>
          <div><strong>E-Mail:</strong> ${SELLER.email} &nbsp;|&nbsp; <strong>Ph:</strong> ${SELLER.phone}</div>
          <div><strong>GSTIN/UIN:</strong> ${SELLER.gstin}</div>
        </td>
      </tr>
    </table>

    <table class="inv-meta-table">
      <tr>
        <td>
          <div class="lbl">${meta.refLabel}</div>
          <div><span class="lbl">${meta.noLabel}:</span> ${escapeHtml(data.boqNo)}</div>
          <div><span class="lbl">Date:</span> ${fmtDate(data.boqDate)}</div>
          <div><span class="lbl">Project Name:</span> ${escapeHtml(data.projectName || "—")}</div>
          <div><span class="lbl">Project Location:</span> ${escapeHtml(data.projectLocation || "—")}</div>
        </td>
        <td>
          <div class="lbl">CLIENT / BUYER</div>
          <div><strong>${escapeHtml(data.clientName || "—")}</strong></div>
          <div>${escapeHtml(data.clientAddress || "")}</div>
          <div><span class="lbl">Contact:</span> ${escapeHtml(data.clientContact || "—")}</div>
          <div><span class="lbl">GSTIN/UIN:</span> ${escapeHtml(data.clientGstin || "—")}</div>
        </td>
      </tr>
    </table>

    <table class="items-print">
      <thead>
        <tr>${headHtml}
        </tr>
      </thead>
      <tbody>${itemsHtml}</tbody>
    </table>

    <table class="totals-print">
      ${renderDiscountPrintRowsHtml(data)}
      <tr><td class="lbl-cell">Taxable Value</td><td class="val-cell">₹${Number(data.taxableValue).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td></tr>
      ${renderBoqGstRowsHtml(data)}
      <tr><td class="lbl-cell" style="font-size:12.5px;">${data.gstType === "WILL_BE_ADDED" ? "Total (excluding GST)" : "Total (Net Amount)"}</td><td class="val-cell" style="font-size:12.5px;">₹${Number(data.netTotal).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td></tr>
    </table>
    <div class="words-cell"><strong>${data.gstType === "WILL_BE_ADDED" ? "Amount in Words (excluding GST):" : "Net Amount in Words:"}</strong> ${escapeHtml(data.netAmountWords)}</div>
    ${renderTermsPrintHtml(data)}

    <table class="bank-table">
      <tr>
        <td style="width:60%;">
          <div class="lbl">Bank Details – ${SELLER.name}</div>
          <div><strong>Bank Name:</strong> ${BANK.name}</div>
          <div><strong>Account No:</strong> ${BANK.accountNo}</div>
          <div><strong>Branch:</strong> ${BANK.branch}</div>
          <div><strong>IFSC Code:</strong> ${BANK.ifsc}</div>
          <div class="small-muted">Rates exclude GST unless stated otherwise; valid for 30 days from the ${meta.dateWord} date.</div>
        </td>
        <td class="sig-cell">
          <div class="sig-stamp-wrap seal-only">
            <img src="assets/company-seal.png" class="sig-seal" alt="Company seal with signature" />
          </div>
          <div class="small-muted">Authorized Signatory</div>
        </td>
      </tr>
    </table>
  `;
}

// ---------------- Preview ----------------

let currentBoqPreviewData = null;

function openBoqPreview(data) {
  data = data || collectBoqFormData();
  currentBoqPreviewData = data;
  document.getElementById("boqPreviewTitle").textContent = getBoqDocMeta(data.docType).short + " preview";
  document.getElementById("boqPreviewModal").classList.add("open");
  // Preview shows the exact A4 pages the PDF download will contain.
  renderPagedPreview(document.getElementById("boqSheetPreview"), renderBoqHTML(data), boqPdfOpts(data));
}

// ---------------- PDF export (reuses PDF_OPTS + waitForImages from js/invoice.js) ----------------

/** Page settings shared by the BOQ / Quotation preview and the downloaded PDF. */
function boqPdfOpts(data) {
  const meta = getBoqDocMeta(data.docType);
  return {
    footerLeft: SELLER.name + " · " + meta.noLabel + ": " + (data.boqNo || "—"),
    contLabel: meta.noLabel + ": " + (data.boqNo || "—") + " — continued"
  };
}

async function buildBoqPdfFile(data) {
  if (typeof html2pdf === "undefined") {
    throw new Error("The PDF library didn't load — check your internet connection and reload the page.");
  }
  data = data || collectBoqFormData();
  const sheet = document.getElementById("boqSheetPrint");
  sheet.innerHTML = renderBoqHTML(data);
  await waitForImages(sheet);
  void sheet.offsetHeight; // force layout flush before html2canvas, same fix as the invoice sheet
  const meta = getBoqDocMeta(data.docType);
  const blob = await buildPagedPdfBlob(sheet.innerHTML, boqPdfOpts(data));
  const filename = (data.boqNo || meta.short) + ".pdf";
  return { blob, filename, data };
}

async function downloadBoqPdf(data) {
  const btn = document.getElementById("downloadBoqPdfBtn");
  if (btn) btn.disabled = true;
  showToast("Preparing PDF…");
  try {
    const { blob, filename } = await buildBoqPdfFile(data);
    triggerBlobDownload(blob, filename);
    showToast("PDF downloaded.", "success");
  } catch (err) {
    console.error(err);
    showToast(err.message || "Couldn't generate the PDF.", "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}
