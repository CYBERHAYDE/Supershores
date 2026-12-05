/* Supershores approvals + sales log tools. Loads after sync.js. It adds:
   1. Discount requests: staff send a discount for approval. The sale is saved at full price as "pending", a receipt
      prints, and the admin approves or rejects from his own account. No admin password is typed on a staff phone.
   2. Reprint a receipt for any sale in the Sales log.
   3. Select mode in the Sales log: tick several sales, print one combined receipt or one invoice. */
const AP = window.AP = { sel: new Set(), selMode: false, pending: [], pd: null, shown: [] };

/* ---------- small helpers ---------- */
AP.toast = msg => {
  const d = document.createElement('div');
  d.textContent = msg;
  d.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:10050;background:#1f2a44;color:#fff;padding:10px 16px;border-radius:10px;font:600 13px sans-serif;max-width:88vw;box-shadow:0 4px 16px rgba(0,0,0,.25)';
  document.body.append(d); setTimeout(() => d.remove(), 5000);
};
AP.nowTime = () => new Date().toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' });
AP.fmtDate = iso => receiptDate({ isoDate: iso });
AP.byId = id => sales.find(s => s.id === id);
AP.disc = s => (s.discount ? +s.discount.amount || 0 : 0);
AP.gross = s => (+s.subtotal || 0) + AP.disc(s);          // line total before any discount
(function css() {
  const st = document.createElement('style');
  st.textContent = '.ap-c{width:28px}#salesLogBody td{vertical-align:top}#apBar{gap:6px;flex-wrap:wrap;align-items:center}#apChip{position:fixed;left:8px;bottom:104px;z-index:61;font:600 12px sans-serif;padding:6px 12px;border-radius:99px;border:1px solid #c9a227;background:#fff7dc;color:#5c4400;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.15)}.ap-req{border:1px solid var(--paper-line,#ddd);border-radius:10px;padding:10px;margin:8px 0;text-align:left}.ap-req small{color:var(--muted,#666)}';
  document.head.append(st);
})();

/* ---------- 1. Staff: send a discount for approval ---------- */
{
  const _req = requestDiscount, _clear = clearDiscount, _complete = completeSale, _toggle = toggleDiscountBox;
  requestDiscount = function () {
    if (role() === 'admin') return _req();              // admins still apply their own discounts directly
    const type = document.getElementById('discountType').value;
    const value = Number(document.getElementById('discountValue').value);
    const reason = document.getElementById('discountReason').value.trim();
    if (!value || value <= 0) return alert('Enter a discount value.');
    const raw = cart.reduce((s, c) => s + c.price * c.qty, 0);
    if (!raw) return alert('Add items to the cart first.');
    const amount = type === 'percent' ? Math.round(raw * value / 100) : value;
    if (amount <= 0 || amount > raw) return alert('That discount is bigger than the sale.');
    AP.pd = { amount, reason };
    document.getElementById('discountAppliedNote').textContent = `Discount ${naira(amount)} will wait for admin approval. The sale is saved at full price.`;
    document.getElementById('discountToggleBtn').style.display = 'none';
    document.getElementById('discountBox').classList.remove('open');
    logActivity(`Discount requested by ${currentUser.name} (${currentUser.id}) — ${naira(amount)}${reason ? ` (${reason})` : ''}`);
  };
  clearDiscount = function () { AP.pd = null; _clear(); };
  toggleDiscountBox = function () {
    _toggle();
    const b = document.querySelector('#discountBox button.gold');
    if (b) b.textContent = role() === 'admin' ? 'Apply discount' : 'Send for admin approval';
  };
  completeSale = function () {
    const pd = AP.pd, before = sales.length;
    if (pd) {
      const raw = cart.reduce((s, c) => s + c.price * c.qty, 0);
      if (pd.amount > raw) { alert('The cart changed and the requested discount is now bigger than the sale. Request it again.'); clearDiscount(); return; }
    }
    _complete();
    if (pd && sales.length > before) {
      const s = sales[sales.length - 1];
      s.pendingDiscount = { amount: pd.amount, reason: pd.reason };
      s.discountStatus = 'Pending';
      persistSales();                                   // sync reads these two fields when it queues the sale
      lastSale = s; showReceipt(s);
    }
  };
}

/* ---------- 2. Bring approvals back to the phone that made the sale ---------- */
AP.apply = (s, r) => {
  if (r.status === 'Approved') {
    s.discountStatus = 'Approved';
    s.discount = { amount: r.discount, reason: r.reason, authorizedBy: r.authorizedBy };
    s.subtotal = r.subtotal - r.discount; s.vatAmount = r.vat; s.total = r.total;
    delete s.pendingDiscount; return true;
  }
  if (r.status === 'Rejected') { s.discountStatus = 'Rejected'; return true; }
  return false;
};
AP.save = fn => { SY.merging = true; try { fn(); persistSales(); ssSet('ss_snap', SY.shape()); } finally { SY.merging = false; } };
AP.refresh = async () => {
  if (!currentUser || !navigator.onLine) return;
  const ids = sales.filter(s => s.discountStatus === 'Pending').map(s => s.id).slice(0, 50);
  if (!ids.length) return;
  let d; try { d = await SS.api('discount.status', { token: currentUser.token, saleIds: ids }); } catch (e) { return; }
  let ok = 0, no = 0;
  AP.save(() => ids.forEach(id => { const s = AP.byId(id), r = d.sales[id]; if (s && r && AP.apply(s, r)) { r.status === 'Approved' ? ok++ : no++; } }));
  if (ok) AP.toast(`${ok} discount${ok > 1 ? 's were' : ' was'} approved. Reprint the receipt from the Sales log.`);
  if (no) AP.toast(`${no} discount request${no > 1 ? 's were' : ' was'} rejected. The sale stands at full price.`);
  if (ok || no) renderAll();
};
{ // a sale pulled from another phone while still pending must show as pending here too
  const _ms = SY.mSales;
  SY.mSales = function (p) {
    _ms.call(SY, p);
    (p.sales || []).forEach(x => {
      if (x.DiscountStatus !== 'Pending') return;
      const s = AP.byId(x.SaleID);
      if (s && !s.discountStatus) { s.discountStatus = 'Pending'; s.pendingDiscount = { amount: +x.DiscountRequested || 0, reason: x.DiscountReason || '' }; }
    });
  };
}

/* ---------- 3. Admin: approve from his own account ---------- */
AP.loadPending = async () => {
  if (!currentUser || currentUser.role !== 'admin' || !navigator.onLine) return AP.chip();
  try { AP.pending = await SS.api('discount.pending', { token: currentUser.token }); } catch (e) { return; }
  AP.chip();
};
AP.viewActive = () => { const v = document.getElementById('view-approvals'); return !!(v && v.classList.contains('active')); };
AP.badge = (n, admin) => {
  const t = document.getElementById('tabApprovals'), m = document.getElementById('moreApprovals');
  if (t) t.hidden = !admin; if (m) m.hidden = !admin;
  ['apBadgeTab', 'apBadgeMore', 'apBadgeDot'].forEach(id => { const b = document.getElementById(id); if (b) { b.hidden = !(admin && n > 0); b.textContent = n > 9 ? '9+' : n; } });
};
AP.chip = () => {
  let c = document.getElementById('apChip');
  const n = AP.pending.length, admin = !!(currentUser && currentUser.role === 'admin'), show = admin && n > 0 && !AP.viewActive();
  AP.badge(n, admin); AP.renderView();
  if (!show) { if (c) c.hidden = true; return; }
  if (!c) { c = document.createElement('button'); c.id = 'apChip'; c.onclick = () => switchView('approvals'); document.body.append(c); }
  c.hidden = false; c.textContent = `⏳ ${n} discount${n > 1 ? 's' : ''} waiting for you`;
};
AP.open = () => {
  const list = AP.pending;
  if (!list.length) { ssClose(); return AP.toast('No discounts are waiting.'); }
  ssOverlay(`<h3 style="margin-top:0">Discounts waiting for approval</h3>` + list.map(p => `
    <div class="ap-req"><b>${esc(p.saleId)}</b> <small>${esc(AP.fmtDate(String(p.timestamp).slice(0, 10)))} · ${esc(p.staffName)} (${esc(p.staffId)}) · ${esc(p.payment)}</small>
    <div style="margin:6px 0;font-size:13px">${p.lines.map(l => `${esc(l.name)} × ${l.qty}`).join('<br>')}</div>
    <div>Full price <b>${naira(p.subtotal)}</b><br>Discount asked <b>−${naira(p.requested)}</b>${p.reason ? ` <small>(${esc(p.reason)})</small>` : ''}<br>Customer pays <b>${naira(p.subtotal - p.requested)}</b> if approved</div>
    <div class="row" style="margin-top:8px"><button class="btn sm gold" onclick="AP.decide('${esc(p.saleId)}',true,this)">Approve</button><button class="btn sm ghost" onclick="AP.decide('${esc(p.saleId)}',false,this)">Reject</button></div></div>`).join('') +
    `<div class="row"><button class="btn ghost" onclick="ssClose()">Close</button></div>`, true);
};
AP.decide = async (saleId, approve, btn) => {
  if (!navigator.onLine) return alert('You need an internet connection to approve.');
  const p = AP.pending.find(x => x.saleId === saleId);
  if (btn) { btn.disabled = true; btn.textContent = '...'; }
  try {
    const r = await SS.api('discount.decide', { token: currentUser.token, saleId, approve });
    const s = AP.byId(saleId);
    if (s) AP.save(() => AP.apply(s, { status: r.status, discount: r.discount, subtotal: r.subtotal, vat: r.vat, total: r.total, reason: p ? p.reason : '', authorizedBy: currentUser.id }));
    logActivity(`${approve ? 'Approved' : 'Rejected'} discount on ${saleId}`);
    AP.toast(approve ? `Approved. ${saleId} is now ${naira(r.total)}.` : `Rejected. ${saleId} stays at full price.`);
    AP.pending = AP.pending.filter(x => x.saleId !== saleId); AP.chip(); AP.after(); renderAll();
  } catch (e) {
    alert(e.message); await AP.loadPending(); AP.after();
  }
};
{ const _pull = SY.pull; SY.pull = async function () { const r = await _pull.apply(SY, arguments); AP.refresh(); AP.loadPending(); return r; }; }
setInterval(() => { if (currentUser && !document.hidden) { AP.refresh(); AP.loadPending(); } }, 90000);

/* ---------- 4. Sales log: reprint + select mode ---------- */
AP.reprint = id => {
  const s = AP.byId(id); if (!s) return;
  lastSale = s; showReceipt(s); logActivity(`Reprinted receipt ${id}`);
};
AP.pick = (id, on) => { on ? AP.sel.add(id) : AP.sel.delete(id); AP.bar(); };
AP.toggleMode = () => { AP.selMode = !AP.selMode; if (!AP.selMode) AP.sel.clear(); AP.renderLog(); };
AP.all = () => { AP.shown.filter(s => !s.refunded).forEach(s => AP.sel.add(s.id)); AP.renderLog(); };
AP.none = () => { AP.sel.clear(); AP.renderLog(); };
AP.bar = () => {
  const b = document.getElementById('apBar'); if (!b) return;
  const n = AP.sel.size, off = n ? '' : 'disabled';
  b.innerHTML = `<span class="helptext" style="margin:0"><b>${n}</b> selected</span><button class="btn sm ghost" onclick="AP.all()">Select all shown</button><button class="btn sm ghost" ${off} onclick="AP.none()">Clear</button><button class="btn sm gold" ${off} onclick="AP.combined()">🧾 Generate receipt</button><button class="btn sm gold" ${off} onclick="AP.invoice()">📄 Generate invoice</button>`;
  const all = document.getElementById('apAll'), ids = (AP.shown || []).filter(s => !s.refunded);
  if (all) all.checked = ids.length > 0 && ids.every(s => AP.sel.has(s.id));
};
AP.allToggle = on => { (AP.shown || []).filter(s => !s.refunded).forEach(s => on ? AP.sel.add(s.id) : AP.sel.delete(s.id)); AP.renderLog(); };
AP.looksLikeCode = v => /^(I-[A-Za-z0-9]+-\d+(-[A-Za-z0-9]+)?|[A-Z]{1,3}-[A-Z0-9]{6,}|\d{6,})$/.test(String(v == null ? '' : v).trim());
AP.itemName = l => {   // the real item or service name for a sale line, even if the line only holds an ID or barcode
  const raw = String(l.name == null ? '' : l.name).trim();
  if (raw && !AP.looksLikeCode(raw)) return raw;
  const hit = (l.itemId != null && items.find(i => i.id === l.itemId)) || items.find(i => i.sid === raw || String(i.barcode) === raw);
  return (hit && hit.name) ? String(hit.name) : (raw || 'Item');
};
AP.itemsText = s => (s.lines || []).map(l => AP.itemName(l) + (l.qty > 1 ? ' ×' + l.qty : '')).join(', ');
AP.renderLog = () => {
  const body = document.getElementById('salesLogBody'); if (!body) return;
  const table = body.closest('table'), wrap = table.closest('.tablewrap');
  table.classList.toggle('ap-on', AP.selMode);
  const hr = table.querySelector('thead tr');
  if (hr) hr.innerHTML = '<th class="ap-c"><input type="checkbox" id="apAll" title="Select all shown" onchange="AP.allToggle(this.checked)"></th><th>Receipt #</th><th>Time</th><th>Item</th><th style="text-align:right">Qty</th><th style="text-align:right">Price</th><th style="text-align:right">Total</th><th>Payment</th><th>Staff</th><th></th>';
  if (!document.getElementById('apBar')) { const bar = document.createElement('div'); bar.id = 'apBar'; bar.className = 'searchbar'; wrap.parentNode.insertBefore(bar, wrap); }
  AP.bar();
  const F = filteredSalesLog(), narrowed = !!(F.fb || F.fc), list = F.list.slice().reverse(); AP.shown = list; setTimeout(AP.bar, 0);
  body.innerHTML = list.map(s => {
    const pend = s.discountStatus === 'Pending', rej = s.discountStatus === 'Rejected';
    const act = (s.refunded ? '<span class="pill low">Refunded</span>' : `<button class="btn sm ghost" onclick="refundSale('${esc(s.id)}')">Refund</button>`)
      + ` <button class="btn sm ghost" onclick="AP.reprint('${esc(s.id)}')">🖨 Receipt</button>`
      + (pend ? ' <span class="pill low">Discount pending</span>' : rej ? ' <span class="pill low">Discount rejected</span>' : '');
    const allL = (s.lines && s.lines.length) ? s.lines : [null], part = narrowed ? allL.filter(l => l && F.hit(l)) : allL, L = part.length ? part : [null], shownTotal = narrowed ? part.reduce((a, l) => a + (l ? l.qty * l.price : 0), 0) : s.total, rs = L.length > 1 ? ` rowspan="${L.length}"` : '';
    const lineCells = l => l
      ? `<td style="max-width:240px;white-space:normal;line-height:1.35">${esc(AP.itemName(l))}</td><td style="text-align:right">${l.qty}</td><td class="mono" style="text-align:right">${naira(l.price)}</td>`
      : '<td colspan="3" style="color:var(--muted)">—</td>';
    return `<tr><td class="ap-c"${rs}><input type="checkbox" ${AP.sel.has(s.id) ? 'checked' : ''} ${s.refunded ? 'disabled' : ''} onchange="AP.pick('${esc(s.id)}',this.checked)"></td>`
      + `<td class="mono"${rs}>${esc(s.id)}</td><td${rs}>${esc(saleDay(s))} ${esc(s.time)}</td>${lineCells(L[0])}`
      + `<td class="mono"${rs} style="text-align:right"${narrowed && shownTotal !== s.total ? ` title="Whole sale: ${naira(s.total)}"` : ''}>${naira(shownTotal)}</td><td${rs}>${esc(s.payment)}${s.paidNow>0?` <small>(${naira(s.paidNow)} paid now, ${esc(s.paidVia)})</small>`:''}</td><td${rs}>${esc(s.staff)}</td><td${rs}>${act}</td></tr>`
      + L.slice(1).map(l => `<tr>${lineCells(l)}</tr>`).join('');
  }).join('') + (narrowed && list.length ? `<tr><td class="ap-c"></td><td colspan="5" style="text-align:right"><b>Total for ${esc([F.fb, F.fc].filter(Boolean).join(' · '))} (refunds left out)</b></td><td class="mono" style="text-align:right"><b>${naira(F.matchTotal)}</b></td><td colspan="3"></td></tr>` : '') || '<tr><td colspan="10" style="color:var(--muted);">No sales match.</td></tr>';
};
{ const _rsl = renderSalesLogFilter; renderSalesLogFilter = function () { _rsl(); AP.renderLog(); }; }   // the branch and category filters redraw the table through here
{ const _rr = renderReports; renderReports = function () { _rr(); AP.renderLog(); }; }

/* ---------- 5. Combined receipt and invoice ---------- */
AP.chosen = () => {
  const list = sales.filter(s => AP.sel.has(s.id) && !s.refunded).sort((a, b) => ((a.isoDate || '') + a.time) < ((b.isoDate || '') + b.time) ? -1 : 1);
  if (!list.length) { alert('Tick at least one sale first.'); return null; }
  return list;
};
AP.dateLabel = list => {
  const ds = [...new Set(list.map(s => s.isoDate).filter(Boolean))].sort();
  return ds.length <= 1 ? AP.fmtDate(ds[0]) : `${AP.fmtDate(ds[0])} to ${AP.fmtDate(ds[ds.length - 1])}`;
};
AP.sum = list => {
  const disc = list.reduce((a, s) => a + AP.disc(s), 0), vat = list.reduce((a, s) => a + (+s.vatAmount || 0), 0), total = list.reduce((a, s) => a + (+s.total || 0), 0);
  return { disc, vat, total, gross: list.reduce((a, s) => a + AP.gross(s), 0), pend: list.filter(s => s.discountStatus === 'Pending').length };
};
AP.combined = () => {
  const list = AP.chosen(); if (!list) return;
  const t = AP.sum(list), pays = [...new Set(list.map(s => s.payment))], custs = [...new Set(list.map(s => s.customer).filter(Boolean))];
  const idLabel = (ids => ids.slice(0, 3).join(', ') + (ids.length > 3 ? ` +${ids.length - 3} more` : ''))(list.map(s => s.id));
  const comb = { id: idLabel, combined: true, date: AP.dateLabel(list), time: AP.nowTime(), staff: `${currentUser.name} (${currentUser.id})`,
    payment: pays.length === 1 ? pays[0] : 'Mixed', subtotal: t.gross - t.disc, vatAmount: t.vat, vatRate: list[0].vatRate || 0, total: t.total, customer: custs.join(', '),
    refunded: false, discount: t.disc ? { amount: t.disc, reason: '' } : null, lines: list.flatMap(s => s.lines) };
  const parts = list.map(s => `
    <div class="rmeta" style="font-weight:700"><span>#${esc(s.id)}</span><span>${esc(AP.fmtDate(s.isoDate))} ${esc(s.time)}</span></div>
    ${s.lines.map(l => `<div class="rline"><span class="nm">${esc(l.name)}</span><span>${naira(l.qty * l.price)}</span></div><div class="rline qp"><span>${l.qty} × ${naira(l.price)}</span><span></span></div>`).join('')}
    <div class="rmeta" style="opacity:.75"><span>Sale total${s.discountStatus === 'Pending' ? ' (discount pending)' : ''}</span><span>${naira(s.total)}</span></div><hr>`).join('');
  document.getElementById('receiptContent').innerHTML = `
    ${settings.logo ? `<div style="text-align:center;margin-bottom:6px;"><img src="${settings.logo}" style="max-height:44px;max-width:120px;object-fit:contain;"></div>` : ''}
    <div class="rlogo">${esc(settings.name)}</div><div class="raddr">${esc(settings.address)}<br>${esc(settings.phone)}</div><hr>
    <div class="rmeta"><span>Date</span><span>${esc(comb.date)}</span></div>
    <div class="rmeta"><span>Printed</span><span>${esc(AP.fmtDate(todayIso()))} ${esc(comb.time)}</span></div>
    ${comb.customer ? `<div class="rmeta"><span>Customer</span><span>${esc(comb.customer)}</span></div>` : ''}<hr>${parts}
    ${t.disc ? `<div class="rmeta" style="color:var(--sage);"><span>Discounts</span><span>−${naira(t.disc)}</span></div>` : ''}
    ${t.vat ? `<div class="rmeta"><span>VAT</span><span>${naira(t.vat)}</span></div>` : ''}
    <div class="rtotal"><span>TOTAL</span><span>${naira(t.total)}</span></div>
    <div class="rmeta" style="margin-top:6px;"><span>Payment</span><span>${esc(comb.payment)}</span></div>
    ${t.pend ? `<div class="rmeta" style="font-size:11px"><span>${t.pend} sale${t.pend > 1 ? 's have' : ' has'} a discount waiting for admin approval, shown at full price.</span><span></span></div>` : ''}
    <div class="rfoot">${esc(settings.footer)}</div>`;
  lastSale = comb; document.getElementById('receiptOverlay').classList.add('active');
  logActivity(`Printed combined receipt for ${list.map(s => s.id).join(', ')}`);
};
AP.invoice = () => {
  const list = AP.chosen(); if (!list) return;
  const custs = [...new Set(list.map(s => s.customer).filter(Boolean))];
  const bill = prompt('Bill to (customer name). Leave empty to skip:', custs.length === 1 ? custs[0] : '');
  if (bill === null) return;
  const t = AP.sum(list), credit = list.filter(s => s.payment === 'Credit').reduce((a, s) => a + (+s.total || 0), 0);
  const no = `INV-${todayIso().replace(/-/g, '')}-${list[0].id}`;
  const rows = list.flatMap(s => s.lines.map(l => `<tr><td>${esc(s.id)}</td><td>${esc(AP.fmtDate(s.isoDate))}</td><td>${esc(l.name)}</td><td style="text-align:right">${l.qty}</td><td style="text-align:right">${naira(l.price)}</td><td style="text-align:right">${naira(l.qty * l.price)}</td></tr>`)).join('');
  const tot = (a, b, bold) => `<tr><td colspan="5" style="text-align:right;${bold ? 'font-weight:700' : ''}">${a}</td><td style="text-align:right;${bold ? 'font-weight:700' : ''}">${b}</td></tr>`;
  document.getElementById('reportPrintContent').innerHTML = `
    <div class="rp-head">${settings.logo ? `<img src="${settings.logo}">` : ''}<div style="flex:1"><div class="rp-biz">${esc(settings.name)}</div><div class="rp-meta">${esc(settings.address)} · ${esc(settings.phone)}</div></div>
      <div style="text-align:right"><div class="rp-biz">INVOICE</div><div class="rp-meta">No. ${esc(no)}<br>Date: ${esc(AP.fmtDate(todayIso()))}</div></div></div>
    ${bill.trim() ? `<p class="rp-meta" style="font-size:13px"><b>Bill to:</b> ${esc(bill.trim())}</p>` : ''}
    <p class="rp-meta">Sales dated ${esc(AP.dateLabel(list))}</p>
    <table><thead><tr><th>Receipt</th><th>Date</th><th>Item</th><th style="text-align:right">Qty</th><th style="text-align:right">Unit price</th><th style="text-align:right">Amount</th></tr></thead>
    <tbody>${rows}${tot('Subtotal', naira(t.gross))}${t.disc ? tot('Discount', '−' + naira(t.disc)) : ''}${t.vat ? tot('VAT', naira(t.vat)) : ''}${tot('TOTAL', naira(t.total), true)}</tbody></table>
    <p class="rp-meta" style="font-size:12px">${credit ? `Of this, ${naira(credit)} was sold on credit. The rest was paid at the time of sale.` : 'Paid in full at the time of sale.'}${t.pend ? ` ${t.pend} sale${t.pend > 1 ? 's have' : ' has'} a discount waiting for admin approval, shown at full price.` : ''}</p>
    <div class="rp-foot">${esc(settings.footer || '')}<br>Printed ${new Date().toLocaleString('en-NG')} by ${esc(currentUser.name)}</div>`;
  lastPrintPlainText = `INVOICE ${no} — ${settings.name}\nDate: ${AP.fmtDate(todayIso())}\n${bill.trim() ? 'Bill to: ' + bill.trim() + '\n' : ''}\n` +
    list.flatMap(s => s.lines.map(l => `${s.id} ${AP.fmtDate(s.isoDate)} ${l.name} x${l.qty} = ${naira(l.qty * l.price)}`)).join('\n') + `\n\nTOTAL: ${naira(t.total)}`;
  document.getElementById('reportPrintOverlay').classList.add('active');
  logActivity(`Printed invoice ${no} for ${list.map(s => s.id).join(', ')}`);
};

/* ---------- 6. Type the quantity in the cart ---------- */
AP.setQty = (id, v) => {
  const line = cart.find(c => c.id === id), item = items.find(i => i.id === id);
  if (!line || !item) return;
  const n = Math.floor(Number(v)), max = itemAvailable(item);
  if (v === '' || isNaN(n)) return renderCart();
  if (n <= 0 || max < 1) cart = cart.filter(c => c.id !== id);
  else if (n > max) { line.qty = max; AP.toast(`Only ${max} in stock.`); }
  else line.qty = n;
  renderCart();
};

/* ---------- 7. Audit log: click a row for a plain-English explanation ---------- */
AP.nice = s => String(s || '').replace(/CostPrice/g, 'cost price').replace(/SellingPrice/g, 'selling price').replace(/ReorderThreshold/g, 'reorder level')
  .replace(/CurrentStock/g, 'stock count').replace(/ExpiryDate/g, 'expiry date').replace(/TrackBatches/g, 'batch tracking').replace(/PhotoURL/g, 'photo')
  .replace(/BundleJSON/g, 'bundle contents').replace(/\bKind\b/g, 'type').replace(/\bBarcode\b/g, 'barcode').replace(/\bUnit\b/g, 'unit').replace(/\bCategory\b/g, 'category')
  .replace(/\bBranch\b/g, 'branch').replace(/\bName\b/g, 'name');
// [pattern, title, what it means, optional flag text]. First match wins.
AP.rules = [
  [/^Failed login/i, 'Wrong password tried', 'Someone tried to sign in with a wrong staff ID or password.', 'If this keeps happening for the same ID, reset that person\'s password.'],
  [/^Blocked action/i, 'Action blocked', 'Someone tried to do something their account is not allowed to do. The system stopped it.', 'Worth asking the person what they were trying to do.'],
  [/^Login/i, 'Signed in', 'This person signed in to the app.'],
  [/^Registered sale|^Sale registered/i, 'Sale made', 'A sale was recorded and the stock was reduced.'],
  [/^Printed receipt|^Reprinted receipt|^Printed combined|^Printed invoice/i, 'Receipt or invoice printed', 'A receipt or invoice was printed or shown again. Nothing was changed.'],
  [/^Refunded sale|^Sale voided/i, 'Sale cancelled', 'A sale was cancelled and the items went back into stock.', 'Cancelled sales are worth a quick check.'],
  [/^Discount requested/i, 'Discount asked for', 'A staff member asked for a discount on a sale. It waits for an admin to approve.'],
  [/^Discount approved|^Approved discount/i, 'Discount approved', 'An admin approved a discount. The sale total went down by that amount.'],
  [/^Discount rejected|^Rejected discount/i, 'Discount rejected', 'An admin said no to a discount. The sale stays at full price.'],
  [/^Discount authorized/i, 'Discount approved with admin password', 'An admin approved a discount by entering his password.'],
  [/^Oversold/i, 'Sold more than was in stock', 'Two phones sold the last items at about the same time, so the stock count went below zero.', 'Count the shelf and correct the stock.'],
  [/^Negative stock/i, 'Stock went below zero', 'After this change the stock count is less than zero.', 'Count the shelf and correct the stock.'],
  [/^Cash mismatch|^Closed the day/i, 'Day closed', 'The cash was counted and compared with what the sales say it should be.'],
  [/^Restocked/i, 'Stock added', 'New stock was added to a product.'],
  [/^Item edited|^Edited "/i, 'Product changed', 'Something on a product was changed. The old and new values are shown below.'],
  [/^Edit conflict/i, 'Two people edited the same product', 'Two phones changed the same product before they synced. The later change was kept.', 'Check the product to make sure it looks right.'],
  [/^Item created|^Added new product/i, 'New product added', 'A new product was added to the list.'],
  [/^Item removed|^Deleted product/i, 'Product removed', 'A product was taken off the stock list. Past sales still keep its name.'],
  [/^Item restored/i, 'Product brought back', 'A removed product was put back on the stock list.'],
  [/^Item photo changed|^Business logo changed/i, 'Photo changed', 'A product photo or the business logo was changed.'],
  [/^Imported products/i, 'Products imported from a file', 'Several products were added or restocked from a file in one go.'],
  [/^Expense added|^Logged expense/i, 'Expense recorded', 'Money spent by the business was written down.'],
  [/^Expense reversed|^Deleted expense/i, 'Expense removed', 'An expense was cancelled. The original entry is kept with a reversal beside it.'],
  [/^Customer added|^Added customer/i, 'Customer added', 'A new customer was added to the debtors list.'],
  [/^Debtor payment|^Recorded payment/i, 'Customer paid', 'A customer paid part or all of what they owe.'],
  [/^Staff added/i, 'New staff account', 'A new staff or admin account was created.'],
  [/^Staff deleted/i, 'Staff account deleted', 'A staff account was deleted and can no longer sign in.'],
  [/^Staff deactivated|^Deactivated account/i, 'Account switched off', 'This person can no longer sign in until the account is switched back on.'],
  [/^Staff reactivated|^Reactivated account/i, 'Account switched on', 'This person can sign in again.'],
  [/^Staff edited/i, 'Staff account changed', 'A staff member\'s name or role was changed.'],
  [/^Passcode reset|^Reset password/i, 'Password reset', 'A new password was given to this person. The old one no longer works.'],
  [/^Passcode changed/i, 'Password changed', 'This person changed their own password.'],
  [/^Access changed/i, 'Staff access changed', 'The list of things this staff member is allowed to do was changed.'],
  [/^Setting changed|^Added branch|^Removed branch/i, 'Setting changed', 'A business setting was changed.'],
  [/^Payment receipt submitted/i, 'Subscription payment sent', 'A payment receipt was sent for the app subscription.'],
  [/^Exported/i, 'Data exported', 'Information was downloaded as a file.']
];
AP.explain = a => {
  const text = AP.nice(a).replace(/\(([^()]*?) to ([^()]*?)\)/g, '— changed from $1 to $2'), r = AP.rules.find(x => x[0].test(a));
  const m = /^([^(:]*?)(?: \(([^)]*)\))?(?:: (.*))?$/.exec(text) || [];
  return { title: r ? r[1] : 'Activity', what: r ? r[2] : 'This action was recorded by the system.', flag: r && r[3] || '', headline: (m[1] || text).trim(), extra: [m[2], m[3]].filter(Boolean).join(' · ') };
};
AP.when = e => { const d = e.iso ? new Date(e.iso) : null; return d && !isNaN(d) ? d.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : e.time; };
AP.logAt = i => AP.logList[i];
AP.logOpen = i => {
  const e = AP.logAt(i); if (!e) return;
  const x = AP.explain(e.action), who = String(e.user || '').replace(/\s*\((.*)\)$/, ''), id = (/\((.*)\)$/.exec(e.user || '') || [])[1] || '';
  ssOverlay(`<h3 style="margin-top:0">${esc(x.title)}</h3>
    <p style="margin:6px 0">${esc(x.what)}</p>
    ${x.flag ? `<p style="margin:6px 0;padding:8px;border-radius:8px;background:#fff7dc;color:#5c4400;font-size:13px">⚠ ${esc(x.flag)}</p>` : ''}
    <div class="ap-req"><div><small>Who</small><br><b>${esc(who)}</b>${id ? ` <small>(${esc(id)}, ${e.role === 'admin' ? 'admin' : esc(e.role)})</small>` : ''}</div>
    <div style="margin-top:6px"><small>When</small><br><b>${esc(AP.when(e))}</b></div>
    <div style="margin-top:6px"><small>What was recorded</small><br>${esc(x.headline)}${x.extra ? `<br><span style="color:var(--muted,#666)">${esc(x.extra)}</span>` : ''}</div></div>
    <div class="row"><button class="btn ghost" onclick="ssClose()">Close</button></div>`, true);
};
{
  const _ra = renderActivity;
  renderActivity = function () {
    if (role() !== 'admin') return;
    AP.logList = activityLog.slice().reverse();
    document.getElementById('activityBody').innerHTML = AP.logList.map((e, i) =>
      `<tr style="cursor:pointer" onclick="AP.logOpen(${i})"><td class="mono">${esc(e.time)}</td><td>${esc(e.user)}</td><td><span class="rolebadge ${esc(e.role)}">${esc(e.role)}</span></td><td>${esc(e.action)} <small style="color:var(--muted,#666)">›</small></td></tr>`).join('')
      || '<tr><td colspan="4" style="color:var(--muted);">No activity yet.</td></tr>';
  };
  // keep the full date and time on every entry so the detail card can show it
  const _la = logActivity;
  logActivity = function (a) { _la.apply(this, arguments); const last = activityLog[activityLog.length - 1]; if (last && !last.iso) last.iso = new Date().toISOString(); };
  const _ma = SY.mAudit;
  SY.mAudit = function (rows) {
    _ma.apply(SY, arguments);
    const all = ssGet('ss_audit', []).slice().sort((a, b) => a.t < b.t ? -1 : 1);
    activityLog.forEach((e, i) => { if (all[i]) e.iso = all[i].t; });
  };
}

/* first look after sign-in */
setTimeout(() => { if (currentUser) { AP.refresh(); AP.loadPending(); } }, 4000);

/* ---------- 8. Approvals tab (admin only) ---------- */
AP.after = () => { if (AP.viewActive()) AP.renderView(); else AP.pending.length ? AP.open() : ssClose(); };
AP.renderView = () => {
  const box = document.getElementById('apList'); if (!box || !AP.viewActive()) return;
  box.innerHTML = AP.pending.length ? AP.pending.map(p => {
    const when = `${AP.fmtDate(String(p.timestamp).slice(0, 10))} ${new Date(p.timestamp).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })}`;
    return `<div class="ap-req"><div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><b>${esc(p.saleId)}</b><small>${esc(when)} · ${esc(p.staffName)} (${esc(p.staffId)}) · ${esc(p.payment)}</small></div>
      <div style="margin:8px 0;font-size:13px;line-height:1.5">${p.lines.map(l => `${esc(l.name)} × ${l.qty} <span style="color:var(--muted)">@ ${naira(l.price)}</span>`).join('<br>')}</div>
      <div>Full price <b>${naira(p.subtotal)}</b><br>Discount asked <b>−${naira(p.requested)}</b>${p.reason ? ` <small>(${esc(p.reason)})</small>` : ''}<br>Customer pays <b>${naira(p.subtotal - p.requested)}</b> if approved</div>
      <div class="row" style="margin-top:10px"><button class="btn sm gold" onclick="AP.decide('${esc(p.saleId)}',true,this)">Approve</button><button class="btn sm ghost" onclick="AP.decide('${esc(p.saleId)}',false,this)">Reject</button></div></div>`;
  }).join('') : '<p class="helptext">No discounts are waiting. When a staff member asks for one at the till, it will appear here.</p>';
};
AP.refreshView = async () => {
  if (!navigator.onLine) return AP.toast('You are offline. Connect to the internet to see new requests.');
  await AP.loadPending(); AP.toast(AP.pending.length ? `${AP.pending.length} waiting.` : 'Nothing is waiting.');
};
(function () {
  const st = document.createElement('style');
  st.textContent = '.ap-badge{background:#b3261e;color:#fff;border-radius:99px;padding:1px 7px;font:700 11px sans-serif;margin-left:6px;vertical-align:middle}.ap-badge[hidden]{display:none}#bottomNav button{position:relative}#apBadgeDot{position:absolute;top:2px;right:14%;margin:0}';
  document.head.append(st);
  const tab = document.createElement('button'); tab.id = 'tabApprovals'; tab.dataset.view = 'approvals'; tab.hidden = true;
  tab.innerHTML = 'Approvals <span class="ap-badge" id="apBadgeTab" hidden></span>';
  document.getElementById('tabExpenses').insertAdjacentElement('afterend', tab);
  const more = document.createElement('button'); more.className = 'sheetitem'; more.id = 'moreApprovals'; more.hidden = true; more.setAttribute('onclick', "fromMore('approvals')");
  more.innerHTML = '<span class="ic">✅</span> <span>Approvals</span> <span class="ap-badge" id="apBadgeMore" hidden></span>';
  document.getElementById('moreExpenses').insertAdjacentElement('afterend', more);
  const view = document.createElement('div'); view.className = 'view'; view.id = 'view-approvals';
  view.innerHTML = '<h2 class="viewtitle">Discount approvals</h2><p class="viewsub">Discounts staff asked for at the till. Each sale is already saved at full price. Approve to take the discount off, or reject to keep the full price.</p><div class="row" style="margin-bottom:12px"><button class="btn sm ghost" onclick="AP.refreshView()">↻ Refresh</button></div><div id="apList"></div>';
  document.getElementById('view-expenses').insertAdjacentElement('afterend', view);
  const moreBtn = document.querySelector('#bottomNav button[onclick="openMore()"]');
  if (moreBtn) { const dot = document.createElement('span'); dot.id = 'apBadgeDot'; dot.className = 'ap-badge'; dot.hidden = true; moreBtn.append(dot); }
})();
{ const _sv = switchView; switchView = function (name) { _sv(name); if (name === 'approvals') AP.loadPending(); }; }
{ const _ra = renderAll; renderAll = function () { _ra(); AP.renderView(); }; }
{ const _arl = applyRoleLocks; applyRoleLocks = function () { _arl(); AP.badge(AP.pending.length, !!(currentUser && currentUser.role === 'admin')); }; }


/* ---------- 9. Today's sales inside the Register Sale window (everyone) ---------- */
AP.renderToday = () => {
  const box = document.getElementById('todaySalesBody'); if (!box) return;
  const list = sales.filter(s => s.isoDate === todayIso()).slice().reverse();
  const live = list.filter(s => !s.refunded), total = live.reduce((a, s) => a + (+s.total || 0), 0);
  document.getElementById('todaySalesNote').textContent = list.length ? `${live.length} sale${live.length === 1 ? '' : 's'} today, ${naira(total)} (refunds left out)` : '';
  box.innerHTML = list.map(s => `<tr><td class="mono">${esc(s.id)}</td><td>${esc(s.time)}</td><td style="white-space:normal;max-width:260px;font-size:13px">${esc(AP.itemsText(s))}</td><td class="mono" style="text-align:right">${naira(s.total)}</td><td>${esc(s.payment)}</td><td>${esc(s.staff)}</td><td>${s.refunded ? '<span class="pill low">Refunded</span>' : s.discountStatus === 'Pending' ? '<span class="pill low">Discount pending</span>' : ''} <button class="btn sm ghost" onclick="AP.reprint('${esc(s.id)}')">🖨 Receipt</button></td></tr>`).join('')
    || '<tr><td colspan="7" style="color:var(--muted)">No sales yet today.</td></tr>';
};
(function () {
  const v = document.getElementById('view-sale'); if (!v) return;
  const p = document.createElement('div'); p.className = 'panel'; p.id = 'todaySalesPanel'; p.style.marginTop = '14px';
  p.innerHTML = '<h3 style="margin-top:0">Sales made today</h3><p class="helptext" id="todaySalesNote" style="margin:0 0 8px"></p><div class="tablewrap"><table><thead><tr><th>Receipt #</th><th>Time</th><th>Items</th><th style="text-align:right">Total</th><th>Payment</th><th>Staff</th><th></th></tr></thead><tbody id="todaySalesBody"></tbody></table></div>';
  v.append(p);
})();
{ const _ra2 = renderAll; renderAll = function () { _ra2(); AP.renderToday(); }; }
{ const _cs2 = completeSale; completeSale = function () { _cs2(); AP.renderToday(); }; }


/* ---------- 10. Print the inventory list (follows the search, category and branch filters) ---------- */
AP.printInventory = mode => {
  const q = (document.getElementById('invSearch').value || '').toLowerCase(), br = document.getElementById('invBranch').value, cat = document.getElementById('invCategory').value;
  const list = items.filter(i => (!cat || i.category === cat) && (!br || i.branch === br) && (String(i.name).toLowerCase().includes(q) || String(i.category).toLowerCase().includes(q) || String(i.barcode || '').includes(q)))
    .slice().sort((a, b) => String(a.category || '').localeCompare(String(b.category || '')) || String(a.name).localeCompare(String(b.name)));
  if (!list.length) return alert('Nothing to print. No items match the current search or filters.');
  const admin = role() === 'admin', count = mode === 'count';
  const withCost = admin && !count && confirm('Include cost price and stock value on this printout?\n\nOK = include.  Cancel = leave them out (safer if the paper will be shared).');
  const stockOf = i => i.service ? null : (i.bundle ? bundleAvailableStock(i) : i.stock);
  const anyExpiry = list.some(i => i.expiry);
  const heads = ['#', 'Item', 'Category', 'Branch', 'Stock'].concat(count ? ['Counted', 'Difference'] : ['Reorder at']).concat(['Price']).concat(withCost ? ['Cost', 'Stock value (cost)'] : []).concat(anyExpiry && !count ? ['Expiry'] : []).concat(count ? [] : ['Status']);
  let valCost = 0, valSell = 0, low = 0;
  const rows = list.map((i, n) => {
    const st = stockOf(i), isLow = st !== null && st <= i.reorder; if (isLow) low++;
    if (st !== null && st > 0) { valSell += st * i.price; valCost += st * (+i.cost || 0); }
    return [n + 1, esc(i.name) + (i.unit && i.unit !== 'piece' ? ` <small>(${esc(i.unit)})</small>` : ''), esc(i.category || ''), esc(i.branch || ''), st === null ? '—' : st]
      .concat(count ? ['________', '________'] : [i.service ? '—' : i.reorder]).concat([naira(i.price)])
      .concat(withCost ? [naira(+i.cost || 0), st === null ? '—' : naira(Math.max(0, st) * (+i.cost || 0))] : [])
      .concat(anyExpiry && !count ? [esc(i.expiry || '')] : []).concat(count ? [] : [i.service ? 'Service' : isLow ? 'LOW' : 'OK']);
  });
  const filt = [cat, br, q && `"${q}"`].filter(Boolean).map(esc).join(' · ');
  const foot = count ? 'Count each item on the shelf, write the number under Counted, then enter any difference as a stock adjustment.'
    : `${list.length} item${list.length === 1 ? '' : 's'}, ${low} at or below reorder level.` + (withCost ? ` Stock value at cost ${naira(valCost)}, at selling price ${naira(valSell)}.` : '');
  showPrintableReport(count ? 'Stock count sheet' : 'Inventory list', `${esc(AP.fmtDate(todayIso()))}${filt ? ' · ' + filt : ' · All items'}`, heads, rows, foot);
  logActivity(count ? 'Printed stock count sheet' : 'Printed inventory list');
};
(function () {
  const bar = document.querySelector('#view-inventory .searchbar'); if (!bar || document.getElementById('invPrintBtn')) return;
  const add = bar.querySelector('.btn.gold');
  const b1 = document.createElement('button'); b1.className = 'btn ghost'; b1.id = 'invPrintBtn'; b1.textContent = '🖨 Print'; b1.onclick = () => AP.printInventory('list');
  const b2 = document.createElement('button'); b2.className = 'btn ghost'; b2.id = 'invCountBtn'; b2.textContent = '📋 Count sheet'; b2.onclick = () => AP.printInventory('count');
  bar.insertBefore(b1, add); bar.insertBefore(b2, add);
})();


/* ---------- 11. Admin only: record a sale for an earlier day ---------- */
AP.BACK_DAYS = 90;
AP.bdCfg = () => {
  const on = document.getElementById('bdOn');
  return { on: !!(on && on.checked && role() === 'admin'), date: (document.getElementById('bdDate') || {}).value || '', time: (document.getElementById('bdTime') || {}).value || '12:00', reason: ((document.getElementById('bdWhy') || {}).value || '').trim() };
};
AP.bdToggle = () => { const f = document.getElementById('bdFields'), on = document.getElementById('bdOn').checked; f.hidden = !on; if (on && !document.getElementById('bdDate').value) document.getElementById('bdDate').value = localIso(new Date(Date.now() - 864e5)); };
AP.bdReset = () => { const o = document.getElementById('bdOn'); if (!o) return; o.checked = false; document.getElementById('bdFields').hidden = true; document.getElementById('bdWhy').value = ''; };
AP.bdShow = () => { const b = document.getElementById('bdBox'); if (b) { b.hidden = role() !== 'admin'; if (b.hidden) AP.bdReset(); } };
(function () {
  const btn = document.getElementById('completeSaleBtn'); if (!btn || document.getElementById('bdBox')) return;
  const box = document.createElement('div'); box.id = 'bdBox'; box.hidden = true; box.style.cssText = 'margin:10px 0;padding:10px 12px;border:1px dashed var(--paper-line,#cdd5e4);border-radius:10px';
  box.innerHTML = `<label style="display:flex;gap:8px;align-items:center;cursor:pointer;font-size:14px"><input type="checkbox" id="bdOn" style="width:auto;flex:0 0 18px" onchange="AP.bdToggle()"> <span>Record this sale for an earlier day <small style="color:var(--muted,#666)">(admin only)</small></span></label>
    <div id="bdFields" hidden style="margin-top:8px"><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><div><label style="font-size:13px">Date it was sold</label><input type="date" id="bdDate" min="${localIso(new Date(Date.now() - AP.BACK_DAYS * 864e5))}" max="${todayIso()}"></div><div><label style="font-size:13px">Time</label><input type="time" id="bdTime" value="12:00"></div></div>
    <label style="font-size:13px;margin-top:8px;display:block">Why is it being added late?</label><input type="text" id="bdWhy" maxlength="120" placeholder="e.g. forgotten at the time of sale">
    <p class="helptext" style="margin:6px 0 0">It will show on that day's reports and receipt. Stock is taken off now.</p></div>`;
  btn.parentNode.insertBefore(box, btn);
})();
{
  const _cs4 = completeSale;
  completeSale = function () {
    const b = AP.bdCfg(), today = todayIso(); let ts = null;
    if (b.on && b.date && b.date !== today) {
      if (b.date > today) return alert('The sale date cannot be in the future.');
      if (b.date < localIso(new Date(Date.now() - AP.BACK_DAYS * 864e5))) return alert(`A sale can only be recorded up to ${AP.BACK_DAYS} days back.`);
      if (b.reason.length < 3) return alert('Type a short reason for adding this sale late.');
      ts = new Date(`${b.date}T${b.time || '12:00'}:00`); if (isNaN(ts)) return alert('Check the date and time.');
    } else if (b.on && !b.date) return alert('Pick the date the sale really happened.');
    const before = sales.length; _cs4();
    if (ts && sales.length > before) {
      const s = sales[sales.length - 1];
      s.isoDate = b.date; s.date = ts.toLocaleDateString('en-NG', { weekday: 'short' }); s.time = ts.toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' });
      s.backdated = true; s.backTs = ts.toISOString(); s.backReason = b.reason;
      persistSales();                                    // sync picks up the date and the reason from here
      AP.bdReset(); lastSale = s; showReceipt(s); AP.renderToday && AP.renderToday();
    }
  };
  const _fs = SY.fixSale; SY.fixSale = function (o, r) { _fs.call(SY, o, r); if (r && r.dayClosed) AP.toast('Sale saved for that day. That day was already closed, so its cash count may need rechecking.'); };
  const _raB = renderAll; renderAll = function () { _raB(); AP.bdShow(); };
  if (AP.rules) AP.rules.unshift([/^Sale backdated/i, 'Sale added for an earlier day', 'An admin recorded a sale that was missed at the time, and gave it the date it really happened. It counts in that day\'s reports.', 'Check the reason shown below. If that day was already closed, its cash count may need rechecking.']);
}
AP.bdShow();
