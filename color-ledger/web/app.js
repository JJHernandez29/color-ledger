import { VERSION, units, kinds, uid, money, rounded, number, cost, fresh, resolve, record, validate, dailyReport, syncDue, dayKey, pricingTotals } from './core.js';
import { readState, writeState, writeDraft, writeSync } from './db.js';
import { SYNC_LIMITS, allowance, startAttempt, preparePayload, cooperativeReport, SyncDeferred } from './sync-policy.js';
import {SharedShelf,filteredProducts,fingerprint} from './shelf.js';

const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state, tab, blocked = false, persistFailed = false, pendingWrites = Promise.resolve(), syncing = false, syncText = '', offlineReady = false;
let toastTimer;
let draftTimer, syncTimer, lastActivity = Date.now(), lastPrepared = null;
let historyLimit = 50, historyQuery = '';
let sharedShelf,productQuery='',productCategory='all',productLimit=50,pickerRow=null,pickerQuery='',pickerCategory='all';
function categoryOptions(selected='all') {
  const tags=[...new Set(state.products.map(p=>p.category).filter(Boolean))].sort();
  return '<option value="all">All categories</option>'+kinds.map(k=>`<option value="kind:${k}" ${selected==='kind:'+k?'selected':''}>${k}</option>`).join('')+tags.map(tag=>`<option value="tag:${esc(tag)}" ${selected==='tag:'+tag?'selected':''}>${esc(tag)}</option>`).join('');
}
function openPicker(row=null){
  pickerRow=row;pickerQuery='';pickerCategory='all';
  const dialog=$('#picker-dialog');dialog.innerHTML=`<div class="dialog-head"><h2 id="picker-title">Choose product</h2><button class="icon-btn" data-action="close-picker" aria-label="Close product picker">×</button></div><label for="picker-search">Search products</label><input id="picker-search" type="search" placeholder="Name or category"><label for="picker-category" style="margin-top:12px">Category</label><select id="picker-category">${categoryOptions()}</select><div id="picker-results" class="picker-results"></div><button class="btn secondary full" data-action="picker-new">＋ New product</button>`;
  updatePicker();dialog.showModal();$('#picker-search').focus();
}
function updatePicker(){const found=filteredProducts(state.products,pickerQuery,pickerCategory);$('#picker-results').innerHTML=found.slice(0,50).map(p=>`<button class="picker-item" data-action="choose-product" data-id="${p.id}"><span><strong>${esc(p.name)}</strong><small>${esc(p.category||p.kind)}</small></span><span>${money(p.price)}<small>${p.size} ${units[p.unit].label}</small></span></button>`).join('')||'<p class="empty">No products found.</p>';if(found.length>50)$('#picker-results').insertAdjacentHTML('beforeend','<p class="small">Search or choose a category to narrow the list.</p>');}
function scheduleDraft() { clearTimeout(draftTimer); draftTimer = setTimeout(flushDraft, 300); }
function flushDraft() {
  clearTimeout(draftTimer); draftTimer = null;
  if (blocked) return pendingWrites;
  const draft = structuredClone(state.draft);
  pendingWrites = pendingWrites.then(async () => {
    try { await writeDraft(draft); persistFailed = false; status(); return true; }
    catch { persistFailed = true; status(); toast('Could not save the draft. Export a backup before closing.'); return false; }
  });
  return pendingWrites;
}
function persistSync() {
  const snapshot = structuredClone(state.sync);
  pendingWrites = pendingWrites.then(async () => {
    try { await writeSync(snapshot); return true; }
    catch { toast('Sync paused because its data budget could not be saved.'); return false; }
  });
  return pendingWrites;
}
function toast(message) { $('#toast').textContent = message; $('#toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 4200); }
function failure(error) { toast(error.message || String(error)); }
function persist() {
  clearTimeout(draftTimer); draftTimer = null;
  if (blocked) return Promise.resolve(false);
  const snapshot = structuredClone(state);
  pendingWrites = pendingWrites.then(async () => {
    try { validate(snapshot); await writeState(snapshot); persistFailed = false; status(); return true; }
    catch (error) { persistFailed = true; status(); toast('Could not save on this device. Export a backup before closing.'); return false; }
  });
  return pendingWrites;
}
function status() {
  const el = $('#offline-status');
  el.textContent = persistFailed || blocked ? 'Saving needs attention' : offlineReady ? (navigator.onLine ? '● Offline ready' : '● Working offline') : 'Offline setup pending';
  el.classList.toggle('warn', !offlineReady || persistFailed || blocked);
}
function header(eyebrow, title, subtitle, action = '') {
  return `<div class="page-head"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p class="sub">${subtitle}</p></div>${action}</div>`;
}
function field(label, name, value = '', placeholder = '', extra = '') {
  return `<div class="field"><label for="${name}">${label}</label><input id="${name}" name="${name}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${extra}></div>`;
}
function unitOptions(selected, dimension) {
  return Object.entries(units).filter(([,u]) => !dimension || u.dimension === dimension).map(([key,u]) => `<option value="${key}" ${selected === key ? 'selected' : ''}>${u.label}</option>`).join('');
}
function rowHTML(row, index) {
  const p=state.products.find(p=>p.id===row.product);
  return `<div class="mix-row" data-row="${row.id}"><div class="row-title"><button class="product-picker" data-action="pick-product" data-id="${row.id}" aria-label="Choose product ${index+1}">${p?esc(p.name):'Choose product'} <span>⌄</span></button><button class="icon-btn" data-action="remove-row" data-id="${row.id}" aria-label="Remove product row ${index+1}">×</button></div><div class="row-bottom"><div><label for="amount-${row.id}">Amount used</label><input id="amount-${row.id}" data-row-field="amount" value="${esc(row.amount)}" inputmode="decimal" placeholder="0.00" maxlength="30" autocomplete="off"></div><div><label for="unit-${row.id}">Unit</label><select id="unit-${row.id}" data-row-field="unit">${unitOptions(row.unit,p?units[p.unit].dimension:'weight')}</select></div><div class="row-cost" data-row-cost="${row.id}">—</div></div>${p?`<p class="small">${money(p.price)} / ${p.size} ${units[p.unit].label}${p.category?' · '+esc(p.category):''}</p>`:''}</div>`;
}
function calculator() {
  const d=state.draft;
  return `<div class="page-head simple-head"><h1>Calculator</h1></div><div class="calculator-layout">
    <section class="card"><div class="card-top"><h2>Products used</h2></div>
      <div id="mix-rows">${d.rows.map(rowHTML).join('')||'<div class="empty compact-empty">Add a product to start.</div>'}</div>
      <div class="product-buttons"><button class="btn secondary" data-action="add-row">＋ Add product</button><button class="btn secondary" data-action="create-product-in-mix">＋ New product</button></div>
    </section>
    <section class="card service-card">${field('Service amount ($)','charge',d.charge,'0.00','inputmode="decimal" maxlength="30" data-draft="charge"')}</section>
    <section class="card summary"><div class="product-total-row"><span>Product cost</span><strong id="total">${money(0)}</strong></div><div id="breakdown" hidden></div><div id="charge-summary"></div><p id="mix-message" class="estimate"></p><button class="btn full" data-action="save-record" ${blocked?'disabled':''}>Save report</button></section>
    <details class="card optional-details"><summary>Client &amp; notes <span>Optional</span></summary><div class="optional-body"><div class="fields">${field('Client','client',d.client,'Name','maxlength="150" data-draft="client"')}${field('Service','service',d.service,'e.g. Root touch-up','maxlength="150" data-draft="service"')}</div><label for="notes">Notes</label><textarea id="notes" data-draft="notes" maxlength="5000" placeholder="Formula or reminder">${esc(d.notes)}</textarea></div></details>
    <button class="btn link full" data-action="clear-draft">New calculation</button>
  </div>`;
}
function updateTotals() {
  if (tab !== 'mix') return;
  let total = 0, complete = !!state.draft.rows.length;
  const breakdown = [];
  for (const row of state.draft.rows) {
    const el = document.querySelector(`[data-row-cost="${row.id}"]`), p = state.products.find(p => p.id === row.product);
    try {
      if (!p || !row.amount.trim() || number(row.amount) <= 0) throw new Error();
      const amount = cost(p,row.amount,row.unit); total += amount;
      el.innerHTML = `${money(amount)}`;
      breakdown.push(`<div class="summary-line"><span>${esc(p.name)}</span><strong>${money(amount)}</strong></div>`);
    } catch { complete = false; if (el) el.innerHTML = '—'; }
  }
  $('#total').textContent = money(rounded(total));
  $('#breakdown').innerHTML = breakdown.join('');
  $('#mix-message').textContent = complete ? '' : state.draft.rows.length ? 'Enter the amount used for each product.' : '';
  $('#charge-summary').innerHTML = '';
  if (state.draft.charge.trim()) {
    try {
      const quote=pricingTotals(total,state.draft.charge);
      $('#charge-summary').innerHTML=pricingReport(quote,complete);
    } catch { $('#charge-summary').innerHTML = '<p class="estimate">Enter a valid service price.</p>'; }
  }else $('#charge-summary').innerHTML='<p class="small">Enter your service amount above to see both prices.</p>';
}
function pricingReport(quote,complete=true) {
  if(quote.service===null)return '<p class="small">Enter a service amount to see your prices.</p>';
  return `<div class="price-options"><section class="pricing-option"><h3>Service + products</h3><div class="quote-total" data-quote="separate">${complete?money(quote.separate):'—'}</div><div class="quote-caption">Charge the client</div></section><section class="pricing-option"><h3>Products included</h3><div class="quote-total" data-quote="included">${money(quote.included)}</div><div class="quote-caption">Charge the client</div><div class="remaining-line">After products <strong data-quote="remaining">${complete?money(quote.afterMaterials):'—'}</strong></div></section></div><p class="pricing-footnote">Before other expenses.</p>`;
}
function shelfPanel(){
  const connected=sharedShelf?.connected;
  return `<details class="card shelf-panel"><summary>Sync devices <span class="small">${connected?esc(sharedShelf.message||'Connected'):'Not connected'}</span></summary><div class="optional-body">${connected?`<p class="small">Share this link with your other devices. Anyone with it can edit this shelf.</p><div class="shelf-actions"><button class="btn secondary" data-action="copy-shelf">Copy shared link</button><button class="btn secondary" data-action="shelf-sync">Sync now</button></div><details class="settings-details"><summary>Show link</summary><input readonly aria-label="Shared shelf link" value="${esc(sharedShelf.link)}"></details><button class="btn link" data-action="disconnect-shelf">Disconnect this device</button>`:`<p class="small">Connect devices to share products and prices. Client reports stay on this device.</p><button class="btn full" data-action="create-shelf">Create shared shelf</button><label for="shelf-code" style="margin-top:18px">Have a shared link?</label><input id="shelf-code" placeholder="Paste link or code" autocomplete="off" spellcheck="false"><button class="btn secondary full" style="margin-top:10px" data-action="join-shelf">Connect</button>`}${connected&&sharedShelf.conflicts.length?`<div class="banner"><strong>Review product changes</strong>${sharedShelf.conflicts.map(c=>{const mine=sharedShelf.meta.pending[c.id]?.product;return `<div class="conflict-item"><p>${esc(mine?.name||c.product?.name||'Deleted product')}</p><p class="small">This device: ${mine?esc(mine.name)+' · '+money(mine.price)+' / '+mine.size+' '+units[mine.unit].label+(mine.category?' · '+esc(mine.category):''):'deleted'}<br>Shared: ${c.product?esc(c.product.name)+' · '+money(c.product.price)+' / '+c.product.size+' '+units[c.product.unit].label+(c.product.category?' · '+esc(c.product.category):''):'deleted'}</p><button class="btn secondary" data-action="keep-local" data-id="${c.id}">Use this device</button><button class="btn secondary" data-action="keep-shared" data-id="${c.id}">Use shared</button></div>`;}).join('')}</div>`:''}</div></details>`;
}
function productCards(){
  const found=filteredProducts(state.products,productQuery,productCategory);
  return found.slice(0,productLimit).map(p=>`<article class="card product-card"><div class="card-top"><span class="kind ${p.kind}">${p.kind}</span>${p.category?`<span class="small">${esc(p.category)}</span>`:''}</div><h3>${esc(p.name)}</h3><div class="price">${money(p.price)} <small>/ ${p.size} ${units[p.unit].label}</small></div><div class="actions"><button class="btn secondary" data-action="edit-product" data-id="${p.id}">Edit</button><button class="icon-btn" data-action="delete-product" data-id="${p.id}" aria-label="Delete ${esc(p.name)}">×</button></div></article>`).join('')+(found.length>productLimit?'<button class="btn secondary" data-action="more-products">Show more</button>':'')||'<p class="empty">No products found.</p>';
}
function products() {
  return header('','Products','', '<button class="btn" data-action="new-product">＋ New product</button>')+shelfPanel()+`<div class="product-filters"><div><label for="product-search">Search products</label><input id="product-search" type="search" value="${esc(productQuery)}" placeholder="Name or category"></div><div><label for="product-category">Category</label><select id="product-category">${categoryOptions(productCategory)}</select></div></div><div id="product-list" class="product-list">${productCards()}</div>`;
}
function receipt(r) {
  const quote=pricingTotals(r.total,r.charge);
  return `<article class="record" data-record="${r.id}"><div class="record-head"><div><h3>${esc(r.client || 'Unnamed appointment')}</h3><div class="small">${new Date(r.date).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})} · ${esc(r.service || 'Color service')}</div></div><div class="saved-product-total"><strong>${money(r.total)}</strong><small>products only</small></div></div><details><summary>${r.lines.length} product${r.lines.length === 1 ? '' : 's'} · View report</summary>${r.lines.map(l => `<div class="receipt-line"><div>${esc(l.name)}<small>${l.quantity} ${units[l.unit].label} used · ${money(l.packagePrice)} / ${l.packageSize} ${units[l.packageUnit].label}</small></div><strong>${money(l.cost)}</strong></div>`).join('')}${r.charge !== null ? `<div class="saved-pricing">${r.calculationVersion===2 ? '' : '<p class="small">Pricing comparison using the original saved service amount.</p>'}${pricingReport(quote)}</div>` : '<p class="small">No service amount was saved. This is the product cost only.</p>'}${r.notes ? `<p class="small note">${esc(r.notes)}</p>` : ''}<div class="record-actions"><button class="btn secondary" data-action="reuse-record" data-id="${r.id}">Use formula again</button><button class="btn link" data-action="delete-record" data-id="${r.id}">Delete</button></div></details></article>`;
}
function history() {
  return header('','Saved reports','')+
    `<input class="search" id="history-search" type="search" value="${esc(historyQuery)}" placeholder="Search client or service…" aria-label="Search saved calculations"><section class="card"><div id="record-list">${historyRecords()}</div></section>`;
}
function historyRecords() {
  const matches = [], query = historyQuery.toLowerCase();
  for (const item of state.records) {
    if (!query || (item.client+' '+item.service).toLowerCase().includes(query)) matches.push(item);
    if (matches.length > historyLimit) break;
  }
  const more = matches.length > historyLimit;
  return matches.slice(0,historyLimit).map(receipt).join('') + (more ? '<button class="btn secondary full" data-action="more-history">Show 50 more</button>' : '') ||
    '<div class="empty">'+(query ? 'No matching calculations.' : 'Your first saved calculation will appear here.')+'</div>';
}
function settings() {
  return header('','Settings','')+`<div class="settings-grid">
    <section class="card"><h2>Backup</h2><p class="small">Keep a copy of your products and reports.</p><button class="btn full" data-action="export-backup">Save backup</button><button class="btn secondary full" style="margin-top:10px" data-action="import-backup">Restore backup</button><p class="small">${state.products.length} products · ${state.records.length} reports</p></section>
    <section class="card"><h2>Daily sync</h2><label class="toggle"><span>Send usage summaries</span><input type="checkbox" id="sync-enabled" ${state.sync.enabled?'checked':''} ${blocked?'disabled':''}></label><p class="small" id="sync-status">${esc(syncText||(state.sync.lastSuccess?'Last sent: '+new Date(state.sync.lastSuccess).toLocaleString():'Not sent yet'))}</p><button class="btn secondary" data-action="sync-now">Sync now</button><details class="settings-details"><summary>Privacy &amp; data use</summary><p class="small">Client names and notes stay on this device. Only small usage totals are sent when online and idle, at most once a day automatically. Uploads are limited to 2 KiB, with up to three attempts a day.</p><button class="btn link" data-action="preview-summary">View summary</button><pre id="report-preview">${lastPrepared?esc(JSON.stringify(JSON.parse(lastPrepared.body),null,2)):'No preview yet.'}</pre></details></section>
    <section class="card"><h2>Add to Home Screen</h2><p class="small">In Safari: Share → Add to Home Screen.</p><details class="settings-details"><summary>Offline use</summary><p class="small">Open the app online once and wait for Offline ready. Then it works without a connection. Back up before clearing website data.</p></details></section>
    <section class="card"><h2>About</h2><p class="small">Color Ledger ${VERSION} · Prices in USD</p><details class="settings-details"><summary>Measurements</summary><p class="small">Grams and weighed ounces convert together. mL and US fluid ounces convert together. Weight and volume cannot be mixed.</p></details></section>
  </div>`;
}
function render() {
  if (!state) return;
  tab = ['mix','products','history','settings'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'mix';
  $('#app').innerHTML = (blocked ? '<div class="banner storage-error">Saved data could not be read and has been preserved. Saving is disabled. Use Settings to restore a valid backup. Do not clear website data.</div>' : '')+
    (persistFailed ? '<div class="banner storage-error">Saving failed. Export a backup in Settings before closing this app.</div>' : '')+
    ({ mix:calculator, products, history, settings }[tab])();
  document.querySelectorAll('[data-tab]').forEach(el => { const active = el.dataset.tab === tab; el.classList.toggle('active',active); active ? el.setAttribute('aria-current','page') : el.removeAttribute('aria-current'); });
  updateTotals(); status();
}
function confirmAction(title, message, label, callback, dangerous = false) {
  const dialog = $('#confirm-dialog');
  dialog.innerHTML = `<h2 id="confirm-title">${esc(title)}</h2><p class="small">${esc(message)}</p><div class="dialog-actions"><button class="btn secondary" id="cancel-confirm">Cancel</button><button class="btn ${dangerous ? 'danger' : ''}" id="accept-confirm">${esc(label)}</button></div>`;
  $('#cancel-confirm').onclick = () => dialog.close();
  $('#accept-confirm').onclick = async () => { dialog.close(); try { await callback(); } catch (e) { failure(e); } };
  dialog.showModal();
}
function editProduct(id, {useInMix=false,rowID=null}={}) {
  const p = state.products.find(p => p.id === id), dialog = $('#product-dialog');
  dialog.innerHTML = `<form id="product-form"><div class="dialog-head"><h2 id="product-title">${p ? 'Edit product' : 'New product'}</h2><button type="button" class="icon-btn" id="close-product" aria-label="Close">×</button></div>${field('Product name','p-name',p?.name,'e.g. Joico 6N','required maxlength="150"')}<div class="field"><label for="p-kind">Product type</label><select id="p-kind">${kinds.map(k => `<option value="${k}" ${(p?.kind || kinds[0]) === k ? 'selected' : ''}>${k}</option>`).join('')}</select></div>${field('Category · optional','p-category',p?.category,'e.g. Joico or Permanent','maxlength="60" list="category-suggestions"')}<datalist id="category-suggestions">${[...new Set(state.products.map(x=>x.category).filter(Boolean))].map(c=>`<option value="${esc(c)}">`).join('')}</datalist><div class="fields">${field('Package price ($)','p-price',p?.price,'12.00','required inputmode="decimal" maxlength="30"')}${field('Package size','p-size',p?.size,'2','required inputmode="decimal" maxlength="30"')}</div><div class="field"><label for="p-unit">Package unit</label><select id="p-unit">${unitOptions(p?.unit || 'oz')}</select></div><details class="small"><summary>Which unit?</summary><p>For a scale, use grams or ounces (weight). Fluid ounces and mL measure volume.</p></details>${p ? '<p class="small">Saved reports keep their original prices.</p>' : ''}<div id="product-error" class="error" role="alert"></div><div class="dialog-actions"><button type="button" class="btn secondary" id="cancel-product">Cancel</button><button class="btn" type="submit">${useInMix ? 'Save &amp; use product' : 'Save product'}</button></div></form>`;
  $('#close-product').onclick = $('#cancel-product').onclick = () => dialog.close();
  $('#product-form').onsubmit = async e => {
    e.preventDefault();
    try {
      if (blocked) throw new Error('Restore a valid backup before editing.');
      const name = $('#p-name').value.trim(), price = number($('#p-price').value), size = number($('#p-size').value), unit = $('#p-unit').value;
      if (!name) throw new Error('Enter a product name.');
      if (!size) throw new Error('Package size must be greater than zero.');
      if(useInMix && !rowID && !state.draft.rows.some(r=>!r.product&&!r.amount.trim()) && state.draft.rows.length>=100)throw new Error('Remove a calculation row before adding another product.');
      const beforeProducts=state.products.map(p=>({...p}));
      const category=$('#p-category').value.trim();if(category.length>60)throw new Error('Category must be 60 characters or fewer.');
      const product = { id: p?.id || uid(), name, kind: $('#p-kind').value, price, size, unit,...(category?{category}:{}) };
      if (p) {
        state.products[state.products.findIndex(x => x.id === p.id)] = product; state.metrics.productsEdited++;
        for (const row of state.draft.rows.filter(r => r.product === p.id)) {
          if (units[row.unit].dimension !== units[unit].dimension) { row.unit = unit; row.amount = ''; }
        }
      } else { state.products.push(product); state.metrics.productsAdded++; }
      let addedRow;
      if(useInMix){
        addedRow=state.draft.rows.find(r=>r.id===rowID)||state.draft.rows.find(r=>!r.product&&!r.amount.trim());
        if(!addedRow){addedRow={id:uid(),product:'',amount:'',unit};state.draft.rows.push(addedRow);state.metrics.rowsAdded++;}
        addedRow.product=product.id;addedRow.unit=unit;addedRow.amount='';
      }
      const queued=sharedShelf?.changed(beforeProducts);
      const saved = await persist();await queued; dialog.close(); render();
      if(addedRow)document.querySelector(`#amount-${addedRow.id}`)?.focus();
      toast(saved ? (useInMix?'Product saved to your shelf and added to this calculation.':'Product saved.') : 'Product updated in memory. Export a backup.');
    } catch(e) { $('#product-error').textContent = e.message; }
  };
  dialog.showModal();
}
async function downloadBackup() {
  const blob = new Blob([JSON.stringify(validate(state),null,2)],{type:'application/json'}), url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href=url; a.download=`Color-Ledger-${dayKey()}.json`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url),60000);
  toast('Backup download started. Save it in Files.');
}
async function sync(force = false) {
  if (syncing || blocked || !state?.sync.enabled || (!force && !syncDue(state))) return;
  if (!navigator.onLine) { syncText='Waiting for a connection. Your calculator still works offline.'; updateSyncText(); return; }
  const budget = allowance(state.sync);
  if (!budget.allowed) {
    syncText = budget.exhausted ? 'Daily limit reached. Next automatic attempt is tomorrow.' : 'Waiting before retrying to save data and battery.';
    updateSyncText(); scheduleSync(); return;
  }
  if (!force && !canPrepare()) { scheduleSync(); return; }
  syncing=true; syncText='Preparing a small summary…'; updateSyncText();
  try {
    const report = await cooperativeReport(state, { canRun: () => !document.hidden && navigator.onLine && (force || Date.now()-lastActivity >= SYNC_LIMITS.idleMs) });
    const payload = preparePayload(report); lastPrepared = payload;
    if (!force && state.sync.lastSignature === payload.signature) {
      state.sync.checkedDay = dayKey(); await persistSync();
      syncText = 'No summary changes since the last upload. Nothing sent today.'; return;
    }
    startAttempt(state.sync, payload.bytes);
    if (!await persistSync()) throw new Error('Could not save upload budget.');
    syncText = `Sending ${payload.bytes} bytes…`; updateSyncText();
    const response = await fetch('/api/daily-report',{method:'POST',headers:{'Content-Type':'application/json'},body:payload.body,redirect:'error',priority:'low',signal:AbortSignal.timeout(SYNC_LIMITS.timeoutMs)});
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error();
    const receipt = await response.json();
    if (receipt.ok !== true) throw new Error();
    state.sync.lastSuccess=receipt.receivedAt; state.sync.lastDay=report.day; state.sync.checkedDay=report.day;
    state.sync.lastSignature=payload.signature; await persistSync();
    syncText='Last sent: '+new Date(receipt.receivedAt).toLocaleString()+` · ${payload.bytes} bytes of summary data`;
    if (force) toast('Daily summary sent.');
  } catch (error) {
    if (error instanceof SyncDeferred) { syncText='Paused until the calculator is idle.'; return; }
    syncText='Not sent. Your data is safe here. Retry online; if needed, reopen the site in Safari to sign in.';
    if(force) toast('Could not send. The summary will retry when the app is open and online.');
  } finally { syncing=false; updateSyncText(); scheduleSync(); }
}
function canPrepare() { return !document.hidden && navigator.onLine && Date.now()-lastActivity >= SYNC_LIMITS.idleMs; }
function scheduleSync() {
  clearTimeout(syncTimer); syncTimer = null;
  if (!state || blocked || document.hidden || !navigator.onLine || !state.sync.enabled) return;
  const now = Date.now(), budget = allowance(state.sync);
  let wait;
  if (!syncDue(state) || budget.exhausted) { const midnight = new Date(); midnight.setHours(24,0,5,0); wait=midnight.getTime()-now; }
  else wait=Math.max(SYNC_LIMITS.idleMs-(now-lastActivity), budget.next-now, 1000);
  syncTimer=setTimeout(()=>sync(),wait);
}
function noteActivity() { lastActivity=Date.now(); if (state && !syncing) scheduleSync(); }
document.addEventListener('pointerdown',noteActivity,{passive:true});
document.addEventListener('keydown',noteActivity,{passive:true});
document.addEventListener('input',noteActivity,{passive:true});
function updateSyncText() { if($('#sync-status')) $('#sync-status').textContent=syncText; }
const actions = {
  'add-row': () => {
    if (state.draft.rows.length >= 100) throw new Error('A calculation can contain up to 100 products.');
    openPicker();
  },
  'pick-product': key=>openPicker(key),
  'close-picker': ()=>$('#picker-dialog').close(),
  'picker-new': ()=>{$('#picker-dialog').close();editProduct(undefined,{useInMix:true,rowID:pickerRow});},
  'choose-product': key=>{
    const product=state.products.find(p=>p.id===key);if(!product)return;
    let row=state.draft.rows.find(r=>r.id===pickerRow);
    if(!row){if(state.draft.rows.length>=100)throw new Error('A calculation can contain up to 100 products.');row={id:uid(),product:key,amount:'',unit:product.unit};state.draft.rows.push(row);state.metrics.rowsAdded++;}
    else {if(units[row.unit].dimension!==units[product.unit].dimension){row.amount='';row.unit=product.unit;}row.product=key;}
    $('#picker-dialog').close();persist();render();document.querySelector('#amount-'+row.id)?.focus();
  },
  'remove-row': id => { state.draft.rows=state.draft.rows.filter(r => r.id !== id); state.metrics.rowsRemoved++; persist(); render(); },
  'clear-draft': () => confirmAction('Start a fresh calculation?','This clears the current unsaved calculation. Saved history stays available.','Clear calculation',() => { state.draft=fresh().draft; persist(); render(); }),
  'save-record': async () => {
    const savedRecord=record(state); const previousDraft=structuredClone(state.draft);
    state.records.unshift(savedRecord); state.draft=fresh().draft;
    if(await persist()) { render(); toast('Calculation saved to history.'); }
    else { state.records=state.records.filter(r=>r.id!==savedRecord.id); state.draft=previousDraft; render(); }
  },
  'new-product': () => editProduct(), 'edit-product': editProduct,
  'create-product-in-mix': id => editProduct(undefined,{useInMix:true,rowID:id||null}),
  'delete-product': id => { const p=state.products.find(p=>p.id===id); confirmAction('Delete this product?',`Remove ${p.name}${sharedShelf?.connected?' from the shared shelf on connected devices':' from your shelf'}? Saved reports keep their original details.`,'Delete product',async()=>{const before=state.products.map(p=>({...p}));state.products=state.products.filter(p=>p.id!==id);state.draft.rows=state.draft.rows.filter(r=>r.product!==id);state.metrics.productsDeleted++;const queued=sharedShelf?.changed(before);await persist();await queued;render();},true); },
  'delete-record': id => confirmAction('Delete this calculation?','This removes it from this device. Export a backup first if you want to keep a copy.','Delete',()=>{state.records=state.records.filter(r=>r.id!==id);persist();render();},true),
  'reuse-record': id => {
    const r=state.records.find(r=>r.id===id);
    const rows=r.lines.map(l=>{const p=state.products.find(p=>p.id===l.productID);if(!p || units[p.unit].dimension!==units[l.unit].dimension)throw new Error('A product was deleted or its measurement type changed. Re-create this calculation with products from your shelf.');return {id:uid(),product:p.id,amount:String(l.quantity),unit:l.unit};});
    const use=()=>{state.draft={client:r.client,service:r.service,charge:r.charge === null ? '' : String(r.charge),notes:r.notes,rows};persist();location.hash='mix';render();toast('Formula loaded using current product prices.');};
    if(state.draft.rows.length || state.draft.client || state.draft.notes || state.draft.service || state.draft.charge)confirmAction('Replace the current calculation?','This loads the saved formula with today’s shelf prices.','Use formula',use);else use();
  },
  'export-backup': downloadBackup, 'import-backup': () => $('#import-file').click(),
  'preview-summary': async () => { const payload=preparePayload(await cooperativeReport(state,{canRun:()=>!document.hidden})); lastPrepared=payload; $('#report-preview').textContent=JSON.stringify(JSON.parse(payload.body),null,2); },
  'more-history': () => { historyLimit+=50; $('#record-list').innerHTML=historyRecords(); },
  'more-products': ()=>{productLimit+=50;$('#product-list').innerHTML=productCards();},
  'create-shelf': async()=>{await sharedShelf.create();render();toast('Shared shelf created. Copy its link to connect another device.');},
  'join-shelf': async()=>{await sharedShelf.connect(shelfToken($('#shelf-code').value));render();toast('Shared shelf connected.');},
  'copy-shelf': async()=>{try{await navigator.clipboard.writeText(sharedShelf.link);toast('Shared link copied.');}catch{toast('Open Show link to copy it manually.');}},
  'shelf-sync': ()=>sharedShelf.flush(),
  'disconnect-shelf': ()=>confirmAction('Disconnect this device?','Products stay on this device. Changes will stop syncing.','Disconnect',async()=>{await sharedShelf.disconnect();render();}),
  'keep-local': key=>sharedShelf.resolve(key,true),
  'keep-shared': key=>sharedShelf.resolve(key,false),
  'sync-now': () => { if(!state.sync.enabled)throw new Error('Enable daily summaries first.'); return sync(true); }
};
document.addEventListener('click',e=>{const button=e.target.closest('[data-action]');if(!button)return;if(blocked&&!['export-backup','import-backup'].includes(button.dataset.action))return failure(new Error('Restore a valid backup before making changes.'));Promise.resolve().then(()=>actions[button.dataset.action]?.(button.dataset.id)).catch(failure);});
document.addEventListener('input',e=>{
  if(!state || blocked)return;
  const el=e.target;
  if(el.dataset.draft){state.draft[el.dataset.draft]=el.value;scheduleDraft();updateTotals();}
  if(el.dataset.rowField==='amount'){state.draft.rows.find(r=>r.id===el.closest('[data-row]').dataset.row).amount=el.value;scheduleDraft();updateTotals();}
  if(el.id==='history-search'){historyQuery=el.value;historyLimit=50;$('#record-list').innerHTML=historyRecords();}
  if(el.id==='product-search'){productQuery=el.value;productLimit=50;$('#product-list').innerHTML=productCards();}
  if(el.id==='picker-search'){pickerQuery=el.value;updatePicker();}
});
document.addEventListener('change',e=>{
  if(!state||blocked)return;
  const el=e.target;
  if(el.dataset.rowField && el.dataset.rowField!=='amount'){
    const row=state.draft.rows.find(r=>r.id===el.closest('[data-row]').dataset.row);
    if(el.dataset.rowField==='product'){row.product=el.value;const p=state.products.find(p=>p.id===el.value);if(p && units[p.unit].dimension!==units[row.unit].dimension){row.amount='';}if(p)row.unit=p.unit;}
    else row.unit=el.value;
    persist();render();
  }
  if(el.id==='sync-enabled'){state.sync.enabled=el.checked;persist();render();scheduleSync();}
  if(el.id==='product-category'){productCategory=el.value;productLimit=50;$('#product-list').innerHTML=productCards();}
  if(el.id==='picker-category'){pickerCategory=el.value;updatePicker();}
});
$('#import-file').addEventListener('change',async e=>{
  const file=e.target.files[0];e.target.value='';if(!file)return;
  try {
    if(file.size>50e6)throw new Error('Backup is too large.');
    const restored=validate(JSON.parse(await file.text()));
    if(sharedShelf?.connected)throw new Error('Disconnect the shared shelf before restoring a backup.');
    confirmAction('Restore this backup?',`Replace this device’s ledger with ${restored.products.length} products and ${restored.records.length} calculations? Export your current backup first if you need it.`,'Restore',async()=>{
      // Preserve device identity and sync preference; backups never silently opt a device in.
      restored.installation=state.installation;restored.sync={enabled:state.sync.enabled,lastSuccess:null,lastDay:null};
      await pendingWrites;
      await writeState(restored);state=restored;blocked=false;persistFailed=false;render();toast('Backup restored.');
    });
  }catch(e){failure(e);}
});
window.addEventListener('hashchange',()=>{render();window.scrollTo(0,0);});
window.addEventListener('online',()=>{status();scheduleSync();});window.addEventListener('offline',()=>{status();scheduleSync();});
window.addEventListener('online',()=>sharedShelf?.sync());
document.addEventListener('visibilitychange',()=>{if(!document.hidden)sharedShelf?.sync();else clearTimeout(sharedShelf?.timer);});
document.addEventListener('visibilitychange',()=>{if(document.hidden && draftTimer)flushDraft();status();scheduleSync();});
window.addEventListener('pagehide',()=>{if(draftTimer)flushDraft();clearTimeout(syncTimer);});
async function setupOffline(){
  try{
    if(!('serviceWorker'in navigator))return;
    await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
    const cache=await caches.open('color-ledger-v2');offlineReady=!!(await cache.match('/offline.html'));
    status();if(tab==='settings')render();
    if(navigator.storage?.persist)await navigator.storage.persist();
  }catch{offlineReady=false;status();}
}
try {
  const saved=await readState();state=saved===undefined?fresh():validate(saved);
  if(saved===undefined)await persist();
}catch(e){state=fresh();state.products=[];blocked=true;}
function shelfToken(value){try{const url=new URL(value);return new URLSearchParams(url.hash.slice(1)).get('shelf')||'';}catch{return value.trim();}}
function showShelfInvite(){const token=new URLSearchParams(location.hash.slice(1)).get('shelf');if(!token)return;confirmAction('Connect shared products?','This merges your products with this shared shelf. Anyone with the link can edit its products.','Connect',async()=>{await sharedShelf.connect(token);window.history.replaceState(null,'',location.pathname+location.search+'#products');render();toast('Shared products connected.');});}
render();setupOffline();scheduleSync();
sharedShelf=new SharedShelf({products:()=>state.products,idle:()=>Date.now()-lastActivity>=3000,apply:async(products,remap)=>{
  const before=state.products;if(JSON.stringify(before)===JSON.stringify(products)&&!Object.keys(remap).length)return;
  if(Date.now()-lastActivity<3000){setTimeout(()=>sharedShelf.applyRemote().catch(failure),3500);return false;}
  const ids=new Set(products.map(p=>p.id));let affected=false;
  for(const row of state.draft.rows){if(remap[row.product])row.product=remap[row.product];const old=before.find(p=>p.id===row.product),p=products.find(p=>p.id===row.product);if(old&&p&&fingerprint(old)!==fingerprint(p))affected=true;if(p&&units[row.unit].dimension!==units[p.unit].dimension){row.unit=p.unit;row.amount='';affected=true;}}
  const previousCount=state.draft.rows.length;state.draft.rows=state.draft.rows.filter(r=>!r.product||ids.has(r.product));affected=affected||previousCount!==state.draft.rows.length;
  state.products=products;await persist();if(!document.querySelector('dialog[open]'))render();if(affected)toast('Shared products updated. Check your calculation.');
},notify:()=>{if(tab==='products'&&!document.querySelector('dialog[open]')){const active=document.activeElement;if(active&&['INPUT','TEXTAREA','SELECT'].includes(active.tagName))return;const open=document.querySelector('.shelf-panel')?.hasAttribute('open');render();if(open)document.querySelector('.shelf-panel')?.setAttribute('open','');}}});
sharedShelf.init().then(()=>{showShelfInvite();if(tab==='products')render();if(sharedShelf.connected&&!location.hash.startsWith('#shelf='))sharedShelf.sync();}).catch(()=>toast('Shared shelf storage is unavailable. Your local products are unchanged.'));
