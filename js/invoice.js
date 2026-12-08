// ============================================================
// Invoice builder — items, totals, save, preview, print, PDF,
// email draft, WhatsApp share.
// ============================================================

// Fixed seller / bank details (from Srikrithanya's invoice format).
// Edit these constants if the company's registered details change.
const SELLER = {
  name: "SRIKRITHANYA PRIVATE LIMITED",
  address: "No. 15, Shanthipuram, 4th Street, Thirumullaivoyal, Chennai – 600062",
  phone: "88070 03061 / 93446 43061",
  email: "letsconnectsrikrithanya@gmail.com",
  gstin: "33ABNCS1923P1ZV",
  state: "Tamil Nadu",
  stateCode: "33"
};
const BANK = {
  name: "Union Bank of India",
  accountName: "SRIKRITHANYA PRIVATE LIMITED",
  accountNo: "112915140000010",
  branch: "Sathyamurthi Nagar, Thirumullaivoyal",
  ifsc: "UBIN0811297"
};

let currentInvoiceId = null; // Firestore doc id when editing; null for a brand-new invoice
let currentEditingDocRef = null;
let itemRows = []; // [{ id, description, hsn, qty, rate }]

// ---------------- Items table ----------------
function addItemRow(prefill) {
  const row = Object.assign({
    id: uid("item"),
    description: "",
    hsn: "",
    qty: 1,
    rate: 0
  }, prefill || {});
  itemRows.push(row);
  renderItemsTable();
}

// Inserts a blank item directly above the row with this id — e.g. with items
// 1–4 already entered, "insert" on row 2 puts a new empty item in position 2
// and the old 2–4 move down to 3–5. Order is saved exactly as shown.
function insertItemRowAbove(id) {
  const idx = itemRows.findIndex(r => r.id === id);
  if (idx < 0) return;
  itemRows.splice(idx, 0, { id: uid("item"), description: "", hsn: "", qty: 1, rate: 0 });
  renderItemsTable();
  focusNewItemRow("itemsBody", idx);
}

function removeItemRow(id) {
  itemRows = itemRows.filter(r => r.id !== id);
  if (itemRows.length === 0) addItemRow();
  else renderItemsTable();
}

function renderItemsTable() {
  const body = document.getElementById("itemsBody");
  body.innerHTML = "";
  itemRows.forEach((row, idx) => {
    const amount = (Number(row.qty) || 0) * (Number(row.rate) || 0);
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="col-sl">${idx + 1}</td>
      <td><input type="text" value="${escapeHtml(row.description)}" placeholder="e.g. Fire hydrant valve — supply &amp; installation" data-field="description" data-id="${row.id}" /></td>
      <td class="col-hsn"><input type="text" value="${escapeHtml(row.hsn)}" placeholder="HSN/SAC" data-field="hsn" data-id="${row.id}" /></td>
      <td class="col-qty"><input type="number" min="0" step="1" value="${row.qty}" data-field="qty" data-id="${row.id}" /></td>
      <td class="col-rate"><input type="number" min="0" step="0.01" value="${row.rate}" data-field="rate" data-id="${row.id}" /></td>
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
      const row = itemRows.find(r => r.id === id);
      if (!row) return;
      row[field] = (field === "qty" || field === "rate") ? Number(e.target.value) : e.target.value;
      recalcTotals();
      // only refresh the amount cell + row numbers, not the whole table (keeps focus)
      const amountCell = e.target.closest("tr").querySelector(".col-amt");
      amountCell.textContent = fmtMoney((Number(row.qty) || 0) * (Number(row.rate) || 0));
    });
  });
  body.querySelectorAll("[data-remove]").forEach(btn => {
    btn.addEventListener("click", (e) => removeItemRow(e.target.getAttribute("data-remove")));
  });
  body.querySelectorAll("[data-insert]").forEach(btn => {
    btn.addEventListener("click", (e) => insertItemRowAbove(e.currentTarget.getAttribute("data-insert")));
  });

  recalcTotals();
}

// ---------------- GST type (IGST / CGST+SGST / Exempted) ----------------
// Shows/hides the right input boxes and totals rows for the selected GST type.
function updateInvoiceGstTypeUI() {
  const gstType = document.getElementById("f_gstType").value;
  document.getElementById("f_gstInputsCgstSgst").style.display = gstType === "CGST_SGST" ? "" : "none";
  document.getElementById("f_gstInputsIgst").style.display = gstType === "IGST" ? "" : "none";
  document.getElementById("t_igstRow").style.display = gstType === "IGST" ? "" : "none";
  document.getElementById("t_cgstRow").style.display = gstType === "CGST_SGST" ? "" : "none";
  document.getElementById("t_sgstRow").style.display = gstType === "CGST_SGST" ? "" : "none";
}

function wireInvoiceGstTypeControls() {
  document.getElementById("f_gstType").addEventListener("change", () => { updateInvoiceGstTypeUI(); recalcTotals(); });
  document.getElementById("f_cgstPercent").addEventListener("input", recalcTotals);
  document.getElementById("f_sgstPercent").addEventListener("input", recalcTotals);
  document.getElementById("f_igstPercent").addEventListener("input", recalcTotals);
  document.getElementById("f_discountPercent").addEventListener("input", recalcTotals);
  updateInvoiceGstTypeUI();
}

function recalcTotals() {
  const subTotal = itemRows.reduce((sum, r) => sum + (Number(r.qty) || 0) * (Number(r.rate) || 0), 0);
  // Discount % is taken off the Sub Total; GST is charged on what's left (Taxable Value).
  const disc = computeDiscount(subTotal, document.getElementById("f_discountPercent").value);
  const taxable = disc.taxable;
  const gstType = document.getElementById("f_gstType").value;

  let igstPercent = 0, cgstPercent = 0, sgstPercent = 0;
  let igst = 0, cgst = 0, sgst = 0;

  if (gstType === "IGST") {
    igstPercent = Number(document.getElementById("f_igstPercent").value) || 0;
    igst = taxable * igstPercent / 100;
  } else if (gstType === "CGST_SGST") {
    cgstPercent = Number(document.getElementById("f_cgstPercent").value) || 0;
    sgstPercent = Number(document.getElementById("f_sgstPercent").value) || 0;
    cgst = taxable * cgstPercent / 100;
    sgst = taxable * sgstPercent / 100;
  }
  // EXEMPTED — igst/cgst/sgst all stay 0

  const total = taxable + igst + cgst + sgst;

  const showDisc = disc.discount > 0;
  document.getElementById("t_subRow").style.display = showDisc ? "" : "none";
  document.getElementById("t_discRow").style.display = showDisc ? "" : "none";
  document.getElementById("t_subTotal").textContent = fmtMoney(subTotal);
  document.getElementById("t_discLabel").textContent = `Less: Discount @ ${disc.discountPercent}%`;
  document.getElementById("t_discount").textContent = "− " + fmtMoney(disc.discount);
  document.getElementById("t_taxable").textContent = fmtMoney(taxable);
  document.getElementById("t_igstLabel").textContent = `IGST @ ${igstPercent}%`;
  document.getElementById("t_igst").textContent = fmtMoney(igst);
  document.getElementById("t_cgstLabel").textContent = `CGST @ ${cgstPercent}%`;
  document.getElementById("t_cgst").textContent = fmtMoney(cgst);
  document.getElementById("t_sgstLabel").textContent = `SGST @ ${sgstPercent}%`;
  document.getElementById("t_sgst").textContent = fmtMoney(sgst);
  document.getElementById("t_total").textContent = fmtMoney(total);
  document.getElementById("t_words").textContent = "Amount in words: " + numberToWordsIndian(total);

  return { subTotal, discountPercent: disc.discountPercent, discount: disc.discount, taxable, gstType, igstPercent, igst, cgstPercent, cgst, sgstPercent, sgst, total };
}

// ---------------- Invoice numbering ----------------
async function reserveNextInvoiceNumber() {
  const counterRef = db.collection("counters").doc("invoices");
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(counterRef);
    const next = doc.exists ? (doc.data().value || 0) + 1 : 1;
    tx.set(counterRef, { value: next }, { merge: true });
    return "SRK" + String(next).padStart(3, "0");
  });
}

// ---------------- Form <-> data ----------------
function resetInvoiceForm(newNumber) {
  currentInvoiceId = null;
  itemRows = [];
  document.getElementById("f_invoiceNo").value = newNumber || "";
  document.getElementById("f_invoiceDate").value = todayISO();
  document.getElementById("f_orderNo").value = "";
  document.getElementById("f_orderDate").value = todayISO();
  document.getElementById("f_clientPoNo").value = "";
  document.getElementById("f_clientPoDate").value = "";
  document.getElementById("f_lrNo").value = "";
  document.getElementById("f_transport").value = "";
  document.getElementById("f_salesOrderNo").value = "";
  document.getElementById("f_salesOrderDate").value = todayISO();
  document.getElementById("f_buyerName").value = "";
  document.getElementById("f_buyerAddress").value = "";
  document.getElementById("f_buyerGstin").value = "";
  document.getElementById("f_buyerEmail").value = "";
  document.getElementById("f_buyerPhone").value = "";
  document.getElementById("f_deliveryAddress").value = "";
  document.getElementById("f_logisticsName").value = "";
  document.getElementById("f_deliveryGstin").value = "";
  document.getElementById("f_gstType").value = "CGST_SGST";
  document.getElementById("f_cgstPercent").value = 9;
  document.getElementById("f_sgstPercent").value = 9;
  document.getElementById("f_igstPercent").value = 18;
  document.getElementById("f_discountPercent").value = 0;
  updateInvoiceGstTypeUI();
  setTermsState("f", false, "");
  addItemRow();
}

function startNewInvoice() {
  resetInvoiceForm();
  document.getElementById("f_invoiceNo").focus();
}

function collectFormData() {
  const totals = recalcTotals();
  return {
    invoiceNo: document.getElementById("f_invoiceNo").value,
    invoiceDate: document.getElementById("f_invoiceDate").value,
    orderNo: document.getElementById("f_orderNo").value,
    orderDate: document.getElementById("f_orderDate").value,
    clientPoNo: document.getElementById("f_clientPoNo").value,
    clientPoDate: document.getElementById("f_clientPoDate").value,
    lrNo: document.getElementById("f_lrNo").value,
    transport: document.getElementById("f_transport").value,
    salesOrderNo: document.getElementById("f_salesOrderNo").value,
    salesOrderDate: document.getElementById("f_salesOrderDate").value,
    buyerName: document.getElementById("f_buyerName").value,
    buyerAddress: document.getElementById("f_buyerAddress").value,
    buyerGstin: document.getElementById("f_buyerGstin").value,
    buyerEmail: document.getElementById("f_buyerEmail").value,
    buyerPhone: document.getElementById("f_buyerPhone").value,
    deliveryAddress: document.getElementById("f_deliveryAddress").value,
    logisticsName: document.getElementById("f_logisticsName").value,
    deliveryGstin: document.getElementById("f_deliveryGstin").value,
    items: itemRows.map(r => ({
      description: r.description, hsn: r.hsn, qty: Number(r.qty) || 0, rate: Number(r.rate) || 0,
      amount: (Number(r.qty) || 0) * (Number(r.rate) || 0)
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
    ...getTermsData("f")
  };
}

function loadInvoiceIntoForm(data, docId) {
  currentInvoiceId = docId || null;
  document.getElementById("f_invoiceNo").value = data.invoiceNo || "";
  document.getElementById("f_invoiceDate").value = data.invoiceDate || todayISO();
  document.getElementById("f_orderNo").value = data.orderNo || "";
  document.getElementById("f_orderDate").value = data.orderDate || "";
  document.getElementById("f_clientPoNo").value = data.clientPoNo || "";
  document.getElementById("f_clientPoDate").value = data.clientPoDate || "";
  document.getElementById("f_lrNo").value = data.lrNo || "";
  document.getElementById("f_transport").value = data.transport || "";
  document.getElementById("f_salesOrderNo").value = data.salesOrderNo || "";
  document.getElementById("f_salesOrderDate").value = data.salesOrderDate || "";
  document.getElementById("f_buyerName").value = data.buyerName || "";
  document.getElementById("f_buyerAddress").value = data.buyerAddress || "";
  document.getElementById("f_buyerGstin").value = data.buyerGstin || "";
  document.getElementById("f_buyerEmail").value = data.buyerEmail || "";
  document.getElementById("f_buyerPhone").value = data.buyerPhone || "";
  document.getElementById("f_deliveryAddress").value = data.deliveryAddress || "";
  document.getElementById("f_logisticsName").value = data.logisticsName || "";
  document.getElementById("f_deliveryGstin").value = data.deliveryGstin || "";
  // Older invoices saved before GST type existed always used a fixed 9% + 9% CGST/SGST split.
  document.getElementById("f_gstType").value = data.gstType || "CGST_SGST";
  document.getElementById("f_cgstPercent").value = data.cgstPercent != null ? data.cgstPercent : 9;
  document.getElementById("f_sgstPercent").value = data.sgstPercent != null ? data.sgstPercent : 9;
  document.getElementById("f_igstPercent").value = data.igstPercent != null ? data.igstPercent : 18;
  // Records saved before the discount option have no discountPercent — treat as 0.
  document.getElementById("f_discountPercent").value = Number(data.discountPercent) || 0;
  updateInvoiceGstTypeUI();
  // Invoices saved before T&C existed have no terms fields — treat as off.
  setTermsState("f", !!(data.termsEnabled && data.termsText), data.termsText || "");
  itemRows = (data.items || []).map(it => Object.assign({ id: uid("item") }, it));
  if (itemRows.length === 0) addItemRow();
  else renderItemsTable();
}

async function saveInvoice() {
  const data = collectFormData();
  if (!data.invoiceNo.trim()) { showToast("Enter an invoice number before saving.", "error"); return; }
  if (!data.buyerName.trim()) { showToast("Add a buyer name before saving.", "error"); return; }
  if (data.items.every(i => !i.description.trim())) { showToast("Add at least one item.", "error"); return; }

  const btn = document.getElementById("saveInvoiceBtn");
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.innerHTML = '<span class="spinner"></span>';

  try {
    const user = auth.currentUser;
    if (currentInvoiceId) {
      await db.collection("invoices").doc(currentInvoiceId).set(Object.assign({}, data, {
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: user ? user.email : null
      }), { merge: true });
      showToast("Invoice updated.", "success");
    } else {
      const docRef = await db.collection("invoices").add(Object.assign({}, data, {
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        createdBy: user ? user.email : null
      }));
      currentInvoiceId = docRef.id;
      showToast("Invoice saved.", "success");
    }
    if (typeof loadHistory === "function") loadHistory();
  } catch (err) {
    console.error(err);
    showToast("Couldn't save — check your Firebase setup.", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

// ---------------- Rendering the printable invoice sheet ----------------
function renderInvoiceGstRowsHtml(data) {
  const gstType = data.gstType || "CGST_SGST"; // older saved invoices predate GST type and used a fixed 9%+9% split
  const fmt = (n) => Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 });
  if (gstType === "IGST") {
    return `<tr><td class="lbl-cell">IGST Amount @ ${data.igstPercent != null ? data.igstPercent : 0}%</td><td class="val-cell">₹${fmt(data.igstAmount)}</td></tr>`;
  }
  if (gstType === "EXEMPTED") {
    return `<tr><td class="lbl-cell">GST</td><td class="val-cell">Exempted (₹0.00)</td></tr>`;
  }
  const cgstPercent = data.cgstPercent != null ? data.cgstPercent : 9;
  const sgstPercent = data.sgstPercent != null ? data.sgstPercent : 9;
  return `
    <tr><td class="lbl-cell">CGST Amount @ ${cgstPercent}%</td><td class="val-cell">₹${fmt(data.cgstAmount)}</td></tr>
    <tr><td class="lbl-cell">SGST Amount @ ${sgstPercent}%</td><td class="val-cell">₹${fmt(data.sgstAmount)}</td></tr>
  `;
}

function renderInvoiceHTML(data) {
  const itemsHtml = (data.items || []).map((it, idx) => `
    <tr>
      <td class="center">${idx + 1}</td>
      <td>${escapeHtml(it.description)}</td>
      <td class="center">${escapeHtml(it.hsn)}</td>
      <td class="center">${it.qty}</td>
      <td class="num">${Number(it.rate).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
      <td class="num">${Number(it.amount).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
    </tr>
  `).join("");

  return `
    <div class="inv-title">TAX INVOICE</div>
    <table class="inv-head-table">
      <tr>
        <td style="width:70px;"><img src="assets/logo.png" alt="logo" /></td>
        <td>
          <div class="inv-co-name">${SELLER.name}</div>
          <div><strong>Office Address:</strong> ${SELLER.address}</div>
          <div><strong>E-Mail:</strong> ${SELLER.email}</div>
          <div><strong>GSTIN/UIN:</strong> ${SELLER.gstin}</div>
          <div><strong>Reference No (IRN):</strong> ${escapeHtml(data.invoiceNo)}</div>
        </td>
      </tr>
    </table>

    <table class="inv-meta-table">
      <tr>
        <td>
          <div class="lbl">SELLER</div>
          <div><strong>${SELLER.name}</strong></div>
          <div>${SELLER.address}</div>
          <div>Ph: ${SELLER.phone}</div>
          <div><strong>GSTIN/UIN:</strong> ${SELLER.gstin}</div>
          <div><strong>State:</strong> ${SELLER.state}, Code: ${SELLER.stateCode}</div>
        </td>
        <td>
          <div><span class="lbl">Order No:</span> ${escapeHtml(data.orderNo || "—")}</div>
          <div><span class="lbl">Order Date:</span> ${fmtDate(data.orderDate)}</div>
          <div><span class="lbl">Client P.O. No:</span> ${escapeHtml(data.clientPoNo || "—")}</div>
          <div><span class="lbl">Client P.O. Date:</span> ${data.clientPoDate ? fmtDate(data.clientPoDate) : "—"}</div>
          <div><span class="lbl">L.R. No:</span> ${escapeHtml(data.lrNo || "—")}</div>
          <div><span class="lbl">Transport:</span> ${escapeHtml(data.transport || "—")}</div>
        </td>
      </tr>
      <tr>
        <td>
          <div class="lbl">BUYER</div>
          <div><strong>${escapeHtml(data.buyerName || "—")}</strong></div>
          <div>${escapeHtml(data.buyerAddress || "")}</div>
          <div><strong>GSTIN/UIN:</strong> ${escapeHtml(data.buyerGstin || "—")}</div>
        </td>
        <td>
          <div><span class="lbl">Sales Order No:</span> ${escapeHtml(data.salesOrderNo || "—")}</div>
          <div><span class="lbl">Sales Order Date:</span> ${data.salesOrderDate ? fmtDate(data.salesOrderDate) : "—"}</div>
          <div style="margin-top:6px;"><span class="lbl">Invoice Date:</span> ${fmtDate(data.invoiceDate)}</div>
        </td>
      </tr>
      ${(data.deliveryAddress || data.logisticsName || data.deliveryGstin) ? `
      <tr>
        <td>
          <div class="lbl">DELIVERY ADDRESS</div>
          <div>${escapeHtml(data.deliveryAddress || "Same as buyer address")}</div>
          <div><strong>GSTIN/UIN:</strong> ${escapeHtml(data.deliveryGstin || "—")}</div>
        </td>
        <td>
          <div><span class="lbl">Logistics Name:</span> ${escapeHtml(data.logisticsName || "—")}</div>
        </td>
      </tr>
      ` : ""}
    </table>

    <table class="items-print">
      <thead>
        <tr>
          <th style="width:28px;">SI No</th>
          <th>Description of Goods / Services</th>
          <th style="width:100px;">HSN / SAC</th>
          <th style="width:50px;">Qty</th>
          <th style="width:80px;">Rate</th>
          <th style="width:90px;">Amount</th>
        </tr>
      </thead>
      <tbody>${itemsHtml}</tbody>
    </table>

    <table class="totals-print">
      ${renderDiscountPrintRowsHtml(data)}
      <tr><td class="lbl-cell">Taxable Value</td><td class="val-cell">₹${Number(data.taxableValue).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td></tr>
      ${renderInvoiceGstRowsHtml(data)}
      <tr><td class="lbl-cell" style="font-size:12.5px;">Total (Net Amount)</td><td class="val-cell" style="font-size:12.5px;">₹${Number(data.netTotal).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td></tr>
    </table>
    <div class="words-cell"><strong>Net Amount in Words:</strong> ${escapeHtml(data.netAmountWords)}</div>
    <div class="cert-cell">Certified that the particulars given above are true and correct, and the amount indicated represents the price actually charged.</div>
    ${renderTermsPrintHtml(data)}

    <table class="bank-table">
      <tr>
        <td style="width:60%;">
          <div class="lbl">Bank Details – ${SELLER.name}</div>
          <div><strong>Bank Name:</strong> ${BANK.name}</div>
          <div><strong>Account No:</strong> ${BANK.accountNo}</div>
          <div><strong>Branch:</strong> ${BANK.branch}</div>
          <div><strong>IFSC Code:</strong> ${BANK.ifsc}</div>
          <div class="small-muted">We accept payments by Cheque / DD / NEFT.</div>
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

function currentInvoiceDataOrNull() {
  const data = collectFormData();
  if (!data.buyerName.trim() && data.items.every(i => !i.description.trim())) return null;
  return data;
}

// ---------------- Buyer autocomplete (suggests onboarded clients from js/clients.js) ----------------
// Purely a convenience — the Buyer Name/Address fields stay plain free-text inputs, so
// anyone not yet onboarded as a client can still be typed in manually.
let buyerAutocompleteActiveIndex = -1;

function filterClientsByField(query, field) {
  const q = (query || "").trim().toLowerCase();
  const source = clientsCache || [];
  if (!q) return source.slice(0, 8);
  return source.filter(c => (c[field] || "").toLowerCase().includes(q)).slice(0, 8);
}

function renderAutocompleteList(listEl, matches, hasQuery) {
  buyerAutocompleteActiveIndex = -1;
  if (matches.length === 0) {
    listEl.innerHTML = `<div class="autocomplete-empty">${
      hasQuery ? "No matching client — you can enter the details manually." : "No clients onboarded yet."
    }</div>`;
  } else {
    listEl.innerHTML = matches.map(c => `
      <div class="autocomplete-item" data-id="${escapeHtml(c.id)}">
        <div class="ac-name">${escapeHtml(c.name)}</div>
        <div class="ac-sub">${escapeHtml(c.address || "No address on file")}</div>
      </div>
    `).join("");
    listEl.querySelectorAll(".autocomplete-item").forEach(item => {
      // mousedown (not click) + preventDefault fires before the input's blur, so the
      // selection registers before the dropdown would otherwise close on focus loss.
      item.addEventListener("mousedown", (e) => {
        e.preventDefault();
        applyClientToBuyerFields(item.getAttribute("data-id"));
        closeAutocomplete(listEl);
      });
    });
  }
  listEl.classList.add("open");
}

function closeAutocomplete(listEl) {
  listEl.classList.remove("open");
  buyerAutocompleteActiveIndex = -1;
}

function applyClientToBuyerFields(clientId) {
  const client = (clientsCache || []).find(c => c.id === clientId);
  if (!client) return;
  document.getElementById("f_buyerName").value = client.name || "";
  document.getElementById("f_buyerAddress").value = client.address || "";
  if (client.email) document.getElementById("f_buyerEmail").value = client.email;
  if (client.contact) document.getElementById("f_buyerPhone").value = client.contact;
  if (client.gstin) document.getElementById("f_buyerGstin").value = client.gstin;
}

function wireBuyerAutocomplete() {
  const nameInput = document.getElementById("f_buyerName");
  const addressInput = document.getElementById("f_buyerAddress");
  const nameList = document.getElementById("buyerNameSuggestions");
  const addressList = document.getElementById("buyerAddressSuggestions");
  const pairs = [[nameInput, nameList, "name"], [addressInput, addressList, "address"]];

  async function ensureClientsLoaded() {
    if (!clientsCache.length && typeof loadClientsCache === "function") {
      await loadClientsCache();
    }
  }

  pairs.forEach(([input, list, field]) => {
    const refresh = () => renderAutocompleteList(list, filterClientsByField(input.value, field), !!input.value.trim());
    input.addEventListener("focus", async () => { await ensureClientsLoaded(); refresh(); });
    input.addEventListener("input", refresh);
    input.addEventListener("blur", () => { setTimeout(() => closeAutocomplete(list), 150); });

    input.addEventListener("keydown", (e) => {
      if (!list.classList.contains("open")) return;
      const items = Array.from(list.querySelectorAll(".autocomplete-item"));
      if (!items.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        buyerAutocompleteActiveIndex = Math.min(buyerAutocompleteActiveIndex + 1, items.length - 1);
        items.forEach((it, i) => it.classList.toggle("active", i === buyerAutocompleteActiveIndex));
        items[buyerAutocompleteActiveIndex].scrollIntoView({ block: "nearest" });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        buyerAutocompleteActiveIndex = Math.max(buyerAutocompleteActiveIndex - 1, 0);
        items.forEach((it, i) => it.classList.toggle("active", i === buyerAutocompleteActiveIndex));
        items[buyerAutocompleteActiveIndex].scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter") {
        if (buyerAutocompleteActiveIndex >= 0) {
          e.preventDefault();
          applyClientToBuyerFields(items[buyerAutocompleteActiveIndex].getAttribute("data-id"));
          closeAutocomplete(list);
        }
      } else if (e.key === "Escape") {
        closeAutocomplete(list);
      }
    });
  });
}

// ---------------- Preview / Print ----------------
let currentPreviewData = null; // whichever invoice's data is currently shown in the preview modal

/** Page settings shared by the Invoice preview and the downloaded PDF (identical pages). */
function invoicePdfOpts(data) {
  return {
    footerLeft: SELLER.name + " · Tax Invoice No: " + (data.invoiceNo || "—"),
    contLabel: "Tax Invoice No: " + (data.invoiceNo || "—") + " — continued"
  };
}

function openPreview(data) {
  data = data || collectFormData();
  currentPreviewData = data;
  document.getElementById("previewModal").classList.add("open");
  // Preview shows the exact A4 pages the PDF download will contain.
  renderPagedPreview(document.getElementById("invoiceSheetPreview"), renderInvoiceHTML(data), invoicePdfOpts(data));
}

function printInvoice() {
  const data = collectFormData();
  document.getElementById("invoiceSheetPrint").innerHTML = renderInvoiceHTML(data);
  window.print();
}

// ---------------- PDF generation (shared by download + share) ----------------
const PDF_OPTS = {
  margin: 8,
  image: { type: "jpeg", quality: 0.98 },
  html2canvas: { scale: 2, useCORS: true, allowTaint: false },
  jsPDF: { unit: "mm", format: "a4", orientation: "portrait" }
};

function waitForImages(container) {
  const imgs = Array.from(container.querySelectorAll("img"));
  return Promise.all(imgs.map(img => {
    if (img.complete && img.naturalWidth > 0) return Promise.resolve();
    return new Promise(resolve => {
      img.addEventListener("load", resolve, { once: true });
      img.addEventListener("error", resolve, { once: true });
    });
  }));
}

/** Renders `data` into the persistent off-screen sheet (#invoiceSheetPrint), waits for
 *  images, and resolves a PDF Blob. Reusing this always-in-DOM element (rather than an
 *  ephemeral appended div) avoids a html2canvas quirk where a freshly-created off-screen
 *  element sometimes measures as zero height. */
async function buildInvoicePdfFile(data) {
  if (typeof html2pdf === "undefined") {
    throw new Error("The PDF library didn't load — check your internet connection and reload the page.");
  }
  data = data || collectFormData();
  const sheet = document.getElementById("invoiceSheetPrint");
  sheet.innerHTML = renderInvoiceHTML(data);
  await waitForImages(sheet);
  // Force a layout flush before handing off to html2canvas.
  void sheet.offsetHeight;

  // Page-aware export (js/pdf-pages.js): real A4 pages, header row repeated,
  // no split rows / totals / bank + signature block. Same output on laptop and mobile.
  const blob = await buildPagedPdfBlob(sheet.innerHTML, invoicePdfOpts(data));
  const filename = (data.invoiceNo || "invoice") + ".pdf";
  return { blob, filename, data };
}

// ---------------- Download ----------------
async function downloadInvoicePdf(data) {
  const btn = document.getElementById("downloadPdfBtn");
  if (btn) btn.disabled = true;
  showToast("Preparing PDF…");
  try {
    const { blob, filename } = await buildInvoicePdfFile(data);
    triggerBlobDownload(blob, filename);
    showToast("PDF downloaded.", "success");
  } catch (err) {
    console.error(err);
    showToast(err.message || "Couldn't generate the PDF.", "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
