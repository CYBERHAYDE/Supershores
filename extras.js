/* Supershores extras. Loads after approvals.js.
   1. Part-payment sales: the customer pays some now, the rest is recorded as a debt.
   2. Debtors tab: tap Details to see what each customer bought, paid, owes and who registered it. Debts can be added by hand.
   3. Credit Sales tab: now shows who registered each sale.
   4. Reports: stock and restocking history, using the same date range as the rest of Reports.
   Functions here replace the older ones of the same name in app.js. */

/* ---------- 1. Part payment at the till ---------- */
function saleTotalNow(){
  const raw = cart.reduce((s,c)=>s+c.price*c.qty,0), disc = appliedDiscount ? Math.min(appliedDiscount.amount, raw) : 0, sub = raw - disc;
  return sub + Math.round(sub*(Number(settings.vatRate)||0)/100);
}
function updatePartNote(){
  const el = document.getElementById('partNote'), row = document.getElementById('partPayRow');
  if(!el || !row || row.style.display==='none') return;
  const paid = Number(document.getElementById('partPaid').value)||0, total = saleTotalNow();
  el.textContent = !cart.length ? '' : paid<=0 ? 'Enter what the customer is paying now. The rest is recorded as a debt.'
    : paid>=total ? 'That is the full amount. Choose Cash, Transfer or POS above instead.'
    : `Paying now ${naira(paid)}. ${naira(total-paid)} will be recorded as a debt.`;
}

/* ---------- 2. Credit sales list (who owes what, paid or not, and who registered it) ---------- */
function creditSalesList(){
  const key = n => String(n||'').toLowerCase().trim();
  const pool = {};   // payments made later, spread over a customer's oldest credit sale first
  debtors.forEach(d=>{ pool[key(d.name)] = (d.history||[]).filter(h=>h.type==='payment' && !h.atSale).reduce((a,h)=>a+(+h.amount||0),0); });
  const list = sales.filter(s=>s.payment==='Credit').slice().sort((a,b)=> String(a.isoDate+(a.time||'')) < String(b.isoDate+(b.time||'')) ? -1 : 1);
  return list.map(s=>{
    const k = key(s.customer), total = +s.total||0;
    if(s.refunded) return { sale:s, paid:0, atSale:0, owing:0, status:'Refunded' };
    const atSale = Math.min(total, +s.paidNow||0);                         // paid when the sale was made
    const take = Math.min(total-atSale, Math.max(0, pool[k]||0));          // paid afterwards
    pool[k] = (pool[k]||0) - take;
    const paid = atSale + take, owing = Math.max(0, total - paid);
    return { sale:s, paid, atSale, owing, status: owing<=0 ? 'Paid' : paid>0 ? 'Part paid' : 'Still on credit' };
  });
}
function renderCredit(){
  const body = document.getElementById('creditBody'); if(!body) return;
  const q = (document.getElementById('creditSearch').value||'').toLowerCase();
  const f = document.getElementById('creditFilter').value;
  const all = creditSalesList();
  const rows = all.filter(r=>{
    if(f==='open' && !(r.status==='Still on credit'||r.status==='Part paid')) return false;
    if(f==='paid' && r.status!=='Paid') return false;
    if(!q) return true;
    const items = (r.sale.lines||[]).map(l=>l.name).join(' ');
    return (String(r.sale.customer||'')+' '+items+' '+String(r.sale.staff||'')).toLowerCase().includes(q);
  });
  const sortBy = document.getElementById('creditSort').value;
  const when = r => String(r.sale.isoDate||'') + String(r.sale.time||'');
  if(sortBy==='old') rows.sort((a,b)=> when(a)<when(b) ? -1 : when(a)>when(b) ? 1 : 0);
  else if(sortBy==='name') rows.sort((a,b)=> String(a.sale.customer||'').localeCompare(String(b.sale.customer||'')) || (when(b)<when(a) ? -1 : 1));
  else if(sortBy==='owing') rows.sort((a,b)=> b.owing-a.owing || (when(b)<when(a) ? -1 : 1));
  else rows.sort((a,b)=> when(a)<when(b) ? 1 : when(a)>when(b) ? -1 : 0);
  const owingAll = all.reduce((a,r)=>a+r.owing,0), openCount = all.filter(r=>r.owing>0).length;
  document.getElementById('creditSummary').textContent = `${all.length} credit sale${all.length===1?'':'s'} in total. ${openCount} not fully paid, ${naira(owingAll)} still owed.`;
  body.innerHTML = rows.map(r=>{
    const s = r.sale;
    const items = (s.lines||[]).map(l=>`${esc(l.name)} × ${l.qty}`).join('<br>') || '—';
    const paidTxt = naira(r.paid) + (r.atSale>0 ? `<br><span style="font-size:11px;color:var(--muted);">${naira(r.atSale)} paid at sale${s.paidVia?' ('+esc(s.paidVia)+')':''}</span>` : '');
    return `<tr><td style="white-space:nowrap;">${esc(receiptDate(s))}<br><span class="mono" style="font-size:12px;color:var(--muted);">${esc(s.id)}</span></td>
      <td>${esc(s.customer||'—')}</td><td style="white-space:normal;min-width:160px;">${items}</td>
      <td class="mono">${naira(s.total)}</td><td class="mono">${paidTxt}</td><td class="mono">${naira(r.owing)}</td>
      <td><span class="pill ${r.status==='Paid'?'ok':'low'}">${r.status}</span></td><td style="white-space:normal;">${esc(s.staff||'—')}</td></tr>`;
  }).join('') || `<tr><td colspan="8" style="color:var(--muted);">No credit sales to show.</td></tr>`;
}

/* ---------- 3. Debtors: details, and debts added by hand ---------- */
const openDebtors = new Set();
function toggleDebtorDetails(id){ if(openDebtors.has(id)) openDebtors.delete(id); else openDebtors.add(id); renderDebtors(); }
function debtorDetailsHtml(d){
  const key = n => String(n||'').toLowerCase().trim();
  const sRows = creditSalesList().filter(r=>key(r.sale.customer)===key(d.name)).reverse().map(r=>{
    const s = r.sale, items = (s.lines||[]).map(l=>`${esc(l.name)} × ${l.qty}`).join(', ') || '—';
    return `<tr><td>${esc(receiptDate(s))}</td><td style="white-space:normal">${items}</td><td class="mono">${naira(s.total)}</td><td class="mono">${naira(r.paid)}</td><td class="mono">${naira(r.owing)}</td><td style="white-space:normal">${esc(s.staff||'')}</td></tr>`;
  });
  const mRows = (d.history||[]).filter(h=>h.type==='sale' && !h.saleId).map(h=>
    `<tr><td>${esc(h.date||'')}</td><td style="white-space:normal">${esc(h.note||'Added by hand')}</td><td class="mono">${naira(h.amount)}</td><td>—</td><td>—</td><td style="white-space:normal">${esc(h.by||'')}</td></tr>`);
  const pRows = (d.history||[]).filter(h=>h.type==='payment' && !h.atSale).map(h=>
    `<tr><td>${esc(h.date||'')}</td><td>Payment received</td><td>—</td><td class="mono">${naira(h.amount)}</td><td>—</td><td></td></tr>`);
  const all = sRows.concat(mRows, pRows);
  return `<div class="tablewrap"><table class="ledger" style="font-size:13px;"><thead><tr><th>Date</th><th>Goods or note</th><th>Total</th><th>Paid</th><th>Left</th><th>Registered by</th></tr></thead><tbody>${all.join('') || '<tr><td colspan="6" style="color:var(--muted);">Nothing recorded yet.</td></tr>'}</tbody></table></div>`
    + (d.notes ? `<p class="helptext" style="margin:6px 0 0;">Note: ${esc(d.notes)}</p>` : '');
}
function renderDebtors(){
  const q = (document.getElementById('debtorSearch')?.value||'').toLowerCase();
  const rows = debtors.filter(d=>String(d.name).toLowerCase().includes(q)).filter(d=>!(d.balance<=0 && d.history && d.history.length>0));
  document.getElementById('debtorsBody').innerHTML = rows.map(d=>`
    <tr><td class="mono">${esc(d.id)}</td><td>${esc(d.name)}</td><td>${esc(d.phone||'—')}</td>
    <td class="mono" style="color:${d.balance>0?'var(--stamp)':'var(--sage)'};">${naira(d.balance)}</td>
    <td style="white-space:nowrap;"><button class="btn sm ghost" onclick="toggleDebtorDetails('${d.id}')">${openDebtors.has(d.id)?'Hide':'Details'}</button> <button class="btn sm ghost" onclick="recordPayment('${d.id}')" ${d.balance<=0?'disabled':''}>Record payment</button></td></tr>
    ${openDebtors.has(d.id) ? `<tr><td colspan="5" style="background:var(--paper,#faf7f0);">${debtorDetailsHtml(d)}</td></tr>` : ''}`).join('')
    || `<tr><td colspan="5" style="color:var(--muted);">${t('noDebtorsYet')}</td></tr>`;
}
function submitNewDebtor(){
  const name = document.getElementById('newDebtorName').value.trim();
  const phone = document.getElementById('newDebtorPhone').value.trim();
  const note = (document.getElementById('newDebtorNote').value||'').trim();
  const owed = Number(document.getElementById('newDebtorOwed').value)||0;
  if(!name){ alert('Please enter a customer name.'); return; }
  if(owed<0){ alert('The amount owed cannot be negative.'); return; }
  if(owed>0 && !note){ alert('Say what the debt is for: the goods, the service, or a short comment.'); return; }
  const existed = debtors.some(x=>String(x.name).toLowerCase()===name.toLowerCase());
  if(note && !(owed>0) && existed){ alert('To add a debt for a customer who is already listed, enter the amount owed as well.'); return; }
  const d = findOrCreateDebtor(name, phone);
  if(phone) d.phone = phone;
  if(owed>0){
    d.balance += owed;
    d.history.push({ date: todayIso(), type:'sale', amount: owed, note, by: `${currentUser.name} (${currentUser.id})` });
  } else if(note){ d.notes = note; }
  persistDebtors();
  logActivity(owed>0 ? `Added customer "${name}" with a debt of ${naira(owed)}: ${note}` : `Added customer "${name}" to the debtor ledger`);
  ['newDebtorName','newDebtorPhone','newDebtorNote','newDebtorOwed'].forEach(id=>{ document.getElementById(id).value=''; });
  toggleAddDebtorBox();
  renderDebtors();
}

/* ---------- 4. Reports: stock and restocking history ---------- */
function stockActionLabel(m){
  if(m.Type==='IN') return m.Reason==='Purchase' ? 'Restock' : m.Reason==='Opening stock' ? 'Opening stock' : m.Reason==='Void' ? 'Returned (sale cancelled)' : 'Stock added ('+(m.Reason||'correction')+')';
  if(m.Type==='OUT') return m.Reason==='Sale' ? 'Sold' : 'Taken out ('+(m.Reason||'')+')';
  return 'Transfer'+(m.Branch||m.ToBranch ? ' ('+(m.Branch||'')+' to '+(m.ToBranch||'')+')' : '');
}
function renderStockReport(range){
  const body = document.getElementById('stockLogBody'); if(!body) return;
  const f = (document.getElementById('stockFilter')||{}).value || 'all';
  const isRestock = m => m.Type==='IN' && (m.Reason==='Purchase' || m.Reason==='Opening stock');
  const isSale = m => m.Reason==='Sale' || m.Reason==='Void';
  const inRng = ssGet('ss_mov',[]).filter(m=>{ const day = localIso(new Date(m.Timestamp)); return day>=range.from && day<=range.to; });
  const restocked = inRng.filter(isRestock).reduce((a,m)=>a+m.Quantity,0);
  const sold = inRng.filter(m=>m.Reason==='Sale').reduce((a,m)=>a+m.Quantity,0) - inRng.filter(m=>m.Reason==='Void').reduce((a,m)=>a+m.Quantity,0);
  const other = inRng.filter(m=>m.Type==='OUT' && m.Reason!=='Sale').reduce((a,m)=>a+m.Quantity,0);
  const el = document.getElementById('stockSummary');
  if(el) el.textContent = `${inRng.length} stock action${inRng.length===1?'':'s'} in this period: ${restocked} unit${restocked===1?'':'s'} restocked, ${sold} sold, ${other} taken out for other reasons.`;
  const rows = inRng.filter(m=> f==='restock' ? isRestock(m) : f==='sale' ? isSale(m) : f==='other' ? (!isRestock(m) && !isSale(m)) : true)
    .sort((a,b)=> String(b.Timestamp) < String(a.Timestamp) ? -1 : 1);
  const bySid = {}; items.forEach(i=>{ if(i.sid) bySid[i.sid] = i; });
  body.innerHTML = rows.map(m=>{
    const it = bySid[m.ItemID], d = new Date(m.Timestamp);
    const qty = m.Type==='IN' ? '+'+m.Quantity : m.Type==='OUT' ? '−'+m.Quantity : m.Quantity;
    const who = m.StaffName ? `${esc(m.StaffName)} (${esc(m.StaffID)})` : esc(m.StaffID||'');
    return `<tr><td style="white-space:nowrap;">${esc(localIso(d))} ${esc(d.toLocaleTimeString('en-NG',{hour:'2-digit',minute:'2-digit'}))}</td>
      <td>${esc(it ? it.name : m.ItemID)}</td><td>${esc(stockActionLabel(m))}</td>
      <td class="mono" style="color:${m.Type==='IN'?'var(--sage)':'var(--stamp)'};">${qty}</td>
      <td style="white-space:normal;">${esc(m.Party||'')}${m.LinkedSaleID?' '+esc(m.LinkedSaleID):''}</td><td style="white-space:normal;">${who}</td></tr>`;
  }).join('') || `<tr><td colspan="6" style="color:var(--muted);">No stock actions recorded for this period. History loads from the server after a sync.</td></tr>`;
}
