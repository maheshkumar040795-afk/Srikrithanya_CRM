// ============================================================
// Convert a saved BOQ / Quotation into an Invoice.
// The quote itself is kept; the new invoice remembers where it came
// from (sourceBoqId / sourceBoqNo / sourceDocType), which is what marks
// it as "From QTN-…" in Invoice History. The quote remembers the
// invoice (convertedInvoiceId), so it can't be billed twice by mistake.
// ============================================================

let quoteToConvert = null;          // the BOQ/Quotation the convert popup is open for
let historyHighlightInvoiceId = null; // row to point out the next time Invoice History renders

/** BOQ/Quotation data → invoice data. Amounts are worked out again from the items (same
 *  formulas as the invoice form), so older quotes with fewer saved fields convert correctly. */
function buildInvoiceFromBoq(boq, boqId, invoiceNo, invoiceDate) {
  const items = (boq.items || []).map(it => {
    const rate = boqUnitRate(normalizeBoqItem(it)); // Unit Rate = Material + Labour
    const qty = Number(it.qty) || 0;
    return { description: it.description || "", hsn: it.hsn || "", qty, rate, amount: qty * rate };
  }).filter(it => it.description.trim() || it.amount);

  // Quotes saved before GST types existed used one "GST %", split evenly into CGST + SGST.
  const legacyHalf = !boq.gstType && boq.gstPercent != null ? Number(boq.gstPercent) / 2 : null;
  // A quote that said "GST: Will be added" becomes a normal CGST + SGST invoice (9% + 9%,
  // editable afterwards), since a tax invoice has to show the GST actually charged.
  const gstType = !boq.gstType || boq.gstType === "WILL_BE_ADDED" ? "CGST_SGST" : boq.gstType;
  const later = boq.gstType === "WILL_BE_ADDED";
  const pct = (value, fallback) => Number(legacyHalf != null ? legacyHalf : (value != null && !later ? value : fallback)) || 0;
  const igstPercent = gstType === "IGST" ? Number(boq.igstPercent != null ? boq.igstPercent : 18) || 0 : 0;
  const cgstPercent = gstType === "CGST_SGST" ? pct(boq.cgstPercent, 9) : 0;
  const sgstPercent = gstType === "CGST_SGST" ? pct(boq.sgstPercent, 9) : 0;

  const subTotal = items.reduce((sum, it) => sum + it.amount, 0);
  const disc = computeDiscount(subTotal, boq.discountPercent);
  const igstAmount = disc.taxable * igstPercent / 100;
  const cgstAmount = disc.taxable * cgstPercent / 100;
  const sgstAmount = disc.taxable * sgstPercent / 100;
  const netTotal = disc.taxable + igstAmount + cgstAmount + sgstAmount;

  // The quote has one "Phone / Email" box; the invoice has separate fields. Anything the
  // quote left blank is filled from the onboarded client of the same name, if there is one.
  const contact = String(boq.clientContact || "").trim();
  const name = String(boq.clientName || "").trim();
  const client = (clientsCache || []).find(c => (c.name || "").trim().toLowerCase() === name.toLowerCase()) || {};

  return {
    invoiceNo, invoiceDate,
    orderNo: "", orderDate: "", clientPoNo: "", clientPoDate: "", lrNo: "", transport: "",
    salesOrderNo: "", salesOrderDate: "",
    buyerName: name,
    buyerAddress: boq.clientAddress || client.address || "",
    buyerGstin: boq.clientGstin || client.gstin || "",
    buyerEmail: contact.includes("@") ? contact : (client.email || ""),
    buyerPhone: contact && !contact.includes("@") ? contact : (client.contact || ""),
    deliveryAddress: "", logisticsName: "", deliveryGstin: "",
    items,
    subTotal,
    discountPercent: disc.discountPercent,
    discountAmount: disc.discount,
    taxableValue: disc.taxable,
    gstType, igstPercent, igstAmount, cgstPercent, cgstAmount, sgstPercent, sgstAmount,
    netTotal,
    netAmountWords: numberToWordsIndian(netTotal),
    termsEnabled: !!(boq.termsEnabled && boq.termsText),
    termsText: boq.termsEnabled && boq.termsText ? boq.termsText : "",
    sourceBoqId: boqId,
    sourceBoqNo: boq.boqNo || "",
    sourceDocType: boq.docType === "QUOTATION" ? "QUOTATION" : "BOQ"
  };
}

/** Button cell for a row of the Saved BOQs & Quotations table. */
function convertButtonHtml(boq) {
  return boq.convertedInvoiceId
    ? `<button class="convert-btn done" data-action="convert" title="Already converted — open the invoice">✓ View Invoice</button>`
    : `<button class="convert-btn" data-action="convert" title="Create an invoice from this">Convert as Invoice</button>`;
}

async function handleConvertClick(boq) {
  if (boq.convertedInvoiceId) {
    try {
      const inv = await db.collection("invoices").doc(boq.convertedInvoiceId).get();
      if (inv.exists) { showInvoiceInHistory(boq.convertedInvoiceId); return; }
      // that invoice was deleted — fall through and allow converting again
    } catch (err) {
      console.error(err);
      showToast(friendlyFirestoreError(err, "open the invoice"), "error");
      return;
    }
  }
  openConvertModal(boq);
}

function openConvertModal(boq) {
  const short = getBoqDocMeta(boq.docType).short;
  if (!String(boq.clientName || "").trim()) {
    showToast(`This ${short} has no client name. Edit it, add the client, save, then convert.`, "error");
    return;
  }
  quoteToConvert = boq;
  document.getElementById("cv_title").textContent = `Convert ${short} ${boq.boqNo || ""} as Invoice`;
  document.getElementById("cv_client").textContent = boq.clientName;
  document.getElementById("cv_total").textContent = fmtMoney(buildInvoiceFromBoq(boq, boq.id, "", "").netTotal);
  document.getElementById("cv_invoiceNo").value = "";
  document.getElementById("cv_invoiceDate").value = todayISO();
  const last = document.getElementById("cv_lastNo");
  last.textContent = "";
  document.getElementById("convertInvoiceModal").classList.add("open");
  document.getElementById("cv_invoiceNo").focus();
  db.collection("invoices").orderBy("createdAt", "desc").limit(1).get().then(snap => {
    if (quoteToConvert === boq && snap.docs.length) last.textContent = `Last invoice created: ${snap.docs[0].data().invoiceNo || "—"}`;
  }).catch(() => {}); // only a hint
}

async function confirmConvertToInvoice() {
  const boq = quoteToConvert;
  if (!boq) return;
  const invoiceNo = document.getElementById("cv_invoiceNo").value.trim();
  const invoiceDate = document.getElementById("cv_invoiceDate").value;
  if (!invoiceNo) { showToast("Enter an invoice number.", "error"); return; }
  if (!invoiceDate) { showToast("Choose the invoice date.", "error"); return; }

  const btn = document.getElementById("confirmConvertBtn");
  if (btn.disabled) return;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';
  try {
    const same = await db.collection("invoices").where("invoiceNo", "==", invoiceNo).limit(1).get();
    if (same.docs.length) { showToast(`Invoice number ${invoiceNo} is already used.`, "error"); return; }

    const user = auth.currentUser;
    const boqRef = db.collection("boqs").doc(boq.id);
    const invRef = db.collection("invoices").doc();
    // One transaction: the invoice and the mark on the quote are saved together, and two
    // people pressing Convert at the same moment can't create two invoices.
    const existingId = await db.runTransaction(async (tx) => {
      const snap = await tx.get(boqRef);
      if (!snap.exists) throw new Error("it was deleted. Refresh the list.");
      const latest = snap.data();
      if (latest.convertedInvoiceId) {
        const old = await tx.get(db.collection("invoices").doc(latest.convertedInvoiceId));
        if (old.exists) return latest.convertedInvoiceId;
      }
      const data = buildInvoiceFromBoq(latest, boq.id, invoiceNo, invoiceDate);
      if (!data.buyerName) throw new Error("it has no client name.");
      if (!data.items.length) throw new Error("it has no items.");
      tx.set(invRef, Object.assign(data, {
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        createdBy: user ? user.email : null
      }));
      tx.update(boqRef, { convertedInvoiceId: invRef.id });
      return null;
    });

    closeModal("convertInvoiceModal");
    quoteToConvert = null;
    showToast(existingId ? "This was already converted. Showing its invoice." : `Invoice ${invoiceNo} created.`, "success");
    showInvoiceInHistory(existingId || invRef.id);
  } catch (err) {
    console.error(err);
    showToast(friendlyFirestoreError(err, "convert"), "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Create Invoice";
  }
}

function showInvoiceInHistory(invoiceId) {
  historyHighlightInvoiceId = invoiceId;
  document.getElementById("historySearch").value = "";
  switchView("historyView"); // loads the list; renderHistory then points out the row
}

/** "From QTN-001" tag for Invoice History; empty for invoices created directly. */
function invoiceSourceTagHtml(inv) {
  if (!inv.sourceBoqId) return "";
  const short = getBoqDocMeta(inv.sourceDocType).short;
  return `<div><span class="pill from-quote" title="Converted from ${short} ${escapeHtml(inv.sourceBoqNo || "")}">From ${escapeHtml(inv.sourceBoqNo || short)}</span></div>`;
}

/** After an invoice made from a quote is deleted, let that quote be converted again. */
function releaseConvertedQuote(inv) {
  if (!inv.sourceBoqId) return;
  db.collection("boqs").doc(inv.sourceBoqId).update({ convertedInvoiceId: null })
    .catch(err => console.warn("Couldn't reset the quote:", err)); // e.g. the quote was deleted too
}

function wireConvertModal() {
  document.getElementById("confirmConvertBtn").addEventListener("click", confirmConvertToInvoice);
  document.getElementById("cv_invoiceNo").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); confirmConvertToInvoice(); }
  });
}
