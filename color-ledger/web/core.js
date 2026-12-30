export const VERSION = '1.5.0';
export const units = {
  g: { label: 'g', dimension: 'weight', factor: 1 },
  oz: { label: 'oz (weight)', dimension: 'weight', factor: 28.349523125 },
  ml: { label: 'mL', dimension: 'volume', factor: 1 },
  floz: { label: 'US fl oz', dimension: 'volume', factor: 29.5735295625 }
};
export const kinds = ['Color', 'Developer', 'Bleach', 'Other'];
export const uid = () => crypto.randomUUID();
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export const money = value => dollars.format(value);
export const rounded = value => Math.round((value + Number.EPSILON) * 100) / 100;
export function number(value) {
  const text = String(value).trim().replace(',', '.');
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) throw new Error('Enter a number of zero or greater.');
  const n = Number(text);
  if (!Number.isFinite(n) || n > 1e6) throw new Error('That amount is too large.');
  return n;
}
export function cost(product, quantity, unit) {
  const amount = number(quantity), price = number(product.price), size = number(product.size);
  if (!size) throw new Error('Package size must be greater than zero.');
  if (!units[unit] || !units[product.unit] || units[unit].dimension !== units[product.unit].dimension)
    throw new Error('Weight and volume cannot be mixed. Use weighed oz or grams together; mL or US fl oz together.');
  const result = price * (amount * units[unit].factor / (size * units[product.unit].factor));
  if (!Number.isFinite(result) || result > 1e9) throw new Error('The calculated cost is too large.');
  return result;
}
export function fresh() {
  return { version: 1, installation: uid(), products: [
    { id: uid(), name: 'Joico color', kind: 'Color', price: 12, size: 2, unit: 'oz', example: true },
    { id: uid(), name: '20 vol developer', kind: 'Developer', price: 10, size: 33, unit: 'oz', example: true }
  ], records: [], draft: { client: '', service: '', charge: '', notes: '', rows: [] },
  sync: { enabled: true, lastSuccess: null, lastDay: null },
  metrics: { productsAdded: 0, productsEdited: 0, productsDeleted: 0, rowsAdded: 0, rowsRemoved: 0 } };
}
export function resolve(data) {
  if (!data.draft.rows.length) throw new Error('Add a product to start your calculation.');
  return data.draft.rows.map(row => {
    const product = data.products.find(p => p.id === row.product);
    if (!product) throw new Error('Choose a product for every row.');
    const quantity = number(row.amount);
    if (!quantity) throw new Error('Enter an amount greater than zero in every row.');
    return { productID: product.id, name: product.name, kind: product.kind,
      packagePrice: product.price, packageSize: product.size, packageUnit: product.unit,
      quantity, unit: row.unit, cost: cost(product, quantity, row.unit) };
  });
}
export function pricingTotals(productTotal, serviceAmount) {
  if(typeof productTotal!=='number'||!Number.isFinite(productTotal)||productTotal<0)throw new Error('Invalid product total.');
  const products=rounded(productTotal);
  const provided=serviceAmount!==null&&serviceAmount!==undefined&&String(serviceAmount).trim()!=='';
  const service=provided?rounded(number(serviceAmount)):null;
  // Add integer cents so displayed components always agree with the displayed final price.
  return {products,service,
    separate:service===null?null:(Math.round(products*100)+Math.round(service*100))/100,
    included:service,
    afterMaterials:service===null?null:(Math.round(service*100)-Math.round(products*100))/100};
}
export function record(data, date = new Date()) {
  const lines = resolve(data), charge = data.draft.charge.trim() ? number(data.draft.charge) : null;
  return { id: uid(), date: date.toISOString(), client: data.draft.client.trim(), service: data.draft.service.trim(),
    notes: data.draft.notes.trim(), charge, lines, total: rounded(lines.reduce((s, l) => s + l.cost, 0)), calculationVersion:2 };
}
const textOK = (v, max) => typeof v === 'string' && v.length <= max;
const isID = v => typeof v === 'string' && /^[a-f0-9-]{36}$/i.test(v);
export function validate(data) {
  const bad = () => { throw new Error('This backup is invalid or unsupported. Your existing data has not changed.'); };
  if (!data || data.version !== 1 || !isID(data.installation) || !Array.isArray(data.products) || data.products.length > 10000 ||
      !Array.isArray(data.records) || data.records.length > 50000) bad();
  if (new Set(data.products.map(p => p.id)).size !== data.products.length || new Set(data.records.map(r => r.id)).size !== data.records.length) bad();
  for (const p of data.products) {
    if (!isID(p.id) || !textOK(p.name, 150) || !p.name.trim() || !kinds.includes(p.kind) || !units[p.unit] ||
        typeof p.price !== 'number' || typeof p.size !== 'number' || (p.category!==undefined&&(!textOK(p.category,60)))) bad();
    cost(p, 1, p.unit);
  }
  if (!data.draft || !textOK(data.draft.client, 150) || !textOK(data.draft.service, 150) || !textOK(data.draft.notes, 5000) ||
      !textOK(data.draft.charge, 30) || !Array.isArray(data.draft.rows) || data.draft.rows.length > 100) bad();
  if (new Set(data.draft.rows.map(r => r.id)).size !== data.draft.rows.length) bad();
  for (const row of data.draft.rows) {
    const p = data.products.find(p => p.id === row.product);
    if (!isID(row.id) || !textOK(row.amount, 30) || (row.product && !p) || !units[row.unit] ||
        (p && units[p.unit].dimension !== units[row.unit].dimension)) bad();
  }
  for (const r of data.records) {
    if (!isID(r.id) || !textOK(r.client, 150) || !textOK(r.service, 150) || !textOK(r.notes, 5000) ||
        !Number.isFinite(Date.parse(r.date)) || !Array.isArray(r.lines) || !r.lines.length || r.lines.length > 100 ||
        (r.charge !== null && (typeof r.charge !== 'number' || number(r.charge) < 0))) bad();
    for (const l of r.lines) {
      if (!isID(l.productID) || !textOK(l.name, 150) || !kinds.includes(l.kind) || typeof l.cost !== 'number' ||
          typeof l.packagePrice !== 'number' || typeof l.packageSize !== 'number' || typeof l.quantity !== 'number' || l.quantity <= 0) bad();
      const calculated = cost({ price: l.packagePrice, size: l.packageSize, unit: l.packageUnit }, l.quantity, l.unit);
      if (Math.abs(calculated - l.cost) > 1e-7) bad();
    }
    if (typeof r.total !== 'number' || Math.abs(rounded(r.lines.reduce((s,l) => s + l.cost, 0)) - r.total) > 1e-7) bad();
  }
  if (!data.sync || typeof data.sync.enabled !== 'boolean' ||
      (data.sync.lastSuccess !== null && !Number.isFinite(Date.parse(data.sync.lastSuccess))) ||
      (data.sync.lastDay !== null && !/^\d{4}-\d{2}-\d{2}$/.test(data.sync.lastDay)) || !data.metrics) bad();
  for (const key of ['checkedDay','policyDay'])
    if (data.sync[key] !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(data.sync[key])) bad();
  if (data.sync.attempts !== undefined && (!Number.isInteger(data.sync.attempts) || data.sync.attempts < 0 || data.sync.attempts > 3)) bad();
  for (const key of ['bytesSent','lastBytes','nextAttemptAt'])
    if (data.sync[key] !== undefined && (!Number.isSafeInteger(data.sync[key]) || data.sync[key] < 0)) bad();
  if (data.sync.lastSignature !== undefined && !textOK(data.sync.lastSignature,2048)) bad();
  for (const k of ['productsAdded','productsEdited','productsDeleted','rowsAdded','rowsRemoved'])
    if (!Number.isSafeInteger(data.metrics[k]) || data.metrics[k] < 0) bad();
  return data;
}
export function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
export function dailyReport(data, date = new Date()) {
  const cutoff = date.getTime() - 30 * 86400000;
  const records = data.records.filter(r => Date.parse(r.date) >= cutoff && Date.parse(r.date) <= date.getTime());
  const usage = kinds.map(kind => {
    const lines = records.flatMap(r => r.lines).filter(l => l.kind === kind);
    return { kind, lines: lines.length, cost: rounded(lines.reduce((s,l) => s+l.cost,0)),
      grams: +lines.filter(l => units[l.unit].dimension === 'weight').reduce((s,l) => s+l.quantity*units[l.unit].factor,0).toFixed(4),
      milliliters: +lines.filter(l => units[l.unit].dimension === 'volume').reduce((s,l) => s+l.quantity*units[l.unit].factor,0).toFixed(4) };
  });
  // Strict allowlist: never include names, notes, client IDs, exact record times, or formulas.
  return { version: 1, appVersion: VERSION, installation: data.installation, day: dayKey(date),
    periodDays: 30, calculations: records.length, materialCost: rounded(records.reduce((s,r) => s+r.total,0)),
    productCount: data.products.length, usage, interactions: { ...data.metrics } };
}
export function syncDue(data, date = new Date()) { return data.sync.enabled && data.sync.lastDay !== dayKey(date) && data.sync.checkedDay !== dayKey(date); }
