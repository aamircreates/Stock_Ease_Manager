/**
 * StockEase Manager — Storage, Validation, Backup & Recovery
 * Handles localStorage persistence, schema validation, non-destructive
 * corruption quarantine, JSON backup/restore, and local date helpers.
 */
(function (root) {
  'use strict';

  const NS = (root.StockEase = root.StockEase || {});

  const STORAGE_KEY = 'stockease_state_v1';
  const QUARANTINE_KEY = 'stockease_corrupt_backup_v1';
  const THEME_KEY = 'stockease_theme_v1';
  const SCHEMA_VERSION = 1;

  const ALLOWED_CURRENCIES = ['PKR', 'USD', 'EUR', 'GBP', 'AED', 'SAR'];
  const ALLOWED_BACKUP_APPS = ['StockEase Manager', 'Stock Ease Manager'];
  const ALLOWED_TX_TYPES = ['OPENING_STOCK', 'STOCK_IN', 'STOCK_OUT', 'REVERSAL'];
  const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const QTY_SCALE = 1000;
  const MONEY_SCALE = 100;

  /**
   * Checks whether a finite number has at most maxDecimals fractional digits.
   */
  function hasMaxDecimals(num, maxDecimals) {
    if (typeof num !== 'number' || !Number.isFinite(num)) return false;
    const str = String(num);
    if (/[eE]/.test(str)) {
      const [coeff, expStr] = str.split(/[eE]/);
      const exp = Number(expStr);
      const decPart = coeff.split('.')[1] || '';
      return decPart.length - exp <= maxDecimals;
    }
    const dot = str.indexOf('.');
    if (dot === -1) return true;
    return str.length - dot - 1 <= maxDecimals;
  }

  function toMilliSafe(num) {
    if (NS.ledger && typeof NS.ledger.toMilli === 'function') {
      return NS.ledger.toMilli(num);
    }
    return Math.round(num * QTY_SCALE);
  }

  function toCentsSafe(num) {
    return Math.round(num * MONEY_SCALE);
  }

  function isValidIsoTimestamp(value) {
    return typeof value === 'string' && value.trim().length > 0 && !Number.isNaN(Date.parse(value));
  }

  /**
   * Returns local YYYY-MM-DD without UTC timezone shift (TC-14).
   */
  function getLocalDateString(dateInput) {
    const d = dateInput instanceof Date ? dateInput : new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function isValidLocalDate(value) {
    if (typeof value !== 'string' || !LOCAL_DATE_RE.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function generateId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now().toString(36)}_${rand}`;
  }

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function createEmptyState(currency) {
    const now = new Date().toISOString();
    return {
      schemaVersion: SCHEMA_VERSION,
      currency: ALLOWED_CURRENCIES.includes(currency) ? currency : 'PKR',
      seedInitialized: true,
      lastBackupAt: null,
      updatedAt: now,
      nextSeq: 1,
      categories: [],
      products: [],
      transactions: [],
    };
  }

  /**
   * Deeply validates state structure, types, uniqueness, foreign keys,
   * and chronological ledger integrity before loading or restoring.
   */
  function validateState(candidate) {
    const errors = [];
    if (!isPlainObject(candidate)) {
      return { ok: false, errors: ['State root must be a JSON object.'] };
    }

    if (typeof candidate.schemaVersion !== 'number' || candidate.schemaVersion !== SCHEMA_VERSION) {
      errors.push(`Unsupported or missing schemaVersion (expected ${SCHEMA_VERSION}).`);
    }

    if (typeof candidate.currency !== 'string' || !ALLOWED_CURRENCIES.includes(candidate.currency)) {
      errors.push(`Invalid currency "${String(candidate.currency)}".`);
    }

    if (!Array.isArray(candidate.categories)) {
      errors.push('Missing or invalid categories array.');
    }
    if (!Array.isArray(candidate.products)) {
      errors.push('Missing or invalid products array.');
    }
    if (!Array.isArray(candidate.transactions)) {
      errors.push('Missing or invalid transactions array.');
    }
    if (
      candidate.nextSeq !== undefined &&
      (typeof candidate.nextSeq !== 'number' || !Number.isSafeInteger(candidate.nextSeq) || candidate.nextSeq < 1)
    ) {
      errors.push(`Invalid nextSeq "${String(candidate.nextSeq)}" (expected a positive integer).`);
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    // Categories
    const categoryIds = new Set();
    const categoryNames = new Set();
    for (let i = 0; i < candidate.categories.length; i++) {
      const cat = candidate.categories[i];
      if (!isPlainObject(cat)) {
        errors.push(`Category #${i + 1} is not an object.`);
        continue;
      }
      if (!cat.id || typeof cat.id !== 'string') {
        errors.push(`Category #${i + 1} is missing a valid id.`);
      } else if (categoryIds.has(cat.id)) {
        errors.push(`Duplicate category id "${cat.id}".`);
      } else {
        categoryIds.add(cat.id);
      }

      if (!cat.name || typeof cat.name !== 'string' || !cat.name.trim()) {
        errors.push(`Category #${i + 1} is missing a valid name.`);
      } else {
        const key = cat.name.trim().toLowerCase();
        if (categoryNames.has(key)) {
          errors.push(`Duplicate category name "${cat.name}".`);
        }
        categoryNames.add(key);
      }
    }

    // Products
    const productIds = new Set();
    const productById = new Map();
    const skus = new Set();
    for (let i = 0; i < candidate.products.length; i++) {
      const p = candidate.products[i];
      if (!isPlainObject(p)) {
        errors.push(`Product #${i + 1} is not an object.`);
        continue;
      }
      if (!p.id || typeof p.id !== 'string') {
        errors.push(`Product #${i + 1} is missing a valid id.`);
      } else if (productIds.has(p.id)) {
        errors.push(`Duplicate product id "${p.id}".`);
      } else {
        productIds.add(p.id);
        productById.set(p.id, p);
      }

      if (!p.sku || typeof p.sku !== 'string' || !p.sku.trim()) {
        errors.push(`Product #${i + 1} is missing a valid SKU.`);
      } else {
        const normSku = p.sku.trim().toLowerCase();
        if (skus.has(normSku)) {
          errors.push(`Duplicate SKU "${p.sku}".`);
        }
        skus.add(normSku);
      }

      if (!p.name || typeof p.name !== 'string' || !p.name.trim()) {
        errors.push(`Product #${i + 1} is missing a valid name.`);
      }
      if (!p.categoryId || typeof p.categoryId !== 'string' || !categoryIds.has(p.categoryId)) {
        errors.push(`Product "${p.sku || i + 1}" references missing categoryId "${p.categoryId}".`);
      }
      if (typeof p.unit !== 'string' || !p.unit.trim()) {
        errors.push(`Product "${p.sku || i + 1}" is missing a valid unit.`);
      }
      if (typeof p.unitCost !== 'number' || !Number.isFinite(p.unitCost) || p.unitCost < 0) {
        errors.push(`Product "${p.sku || i + 1}" has invalid unitCost.`);
      } else if (!hasMaxDecimals(p.unitCost, 2) || !Number.isSafeInteger(toCentsSafe(p.unitCost))) {
        errors.push(`Product "${p.sku || i + 1}" unitCost must have at most 2 decimal places.`);
      }
      if (typeof p.isArchived !== 'boolean') {
        errors.push(`Product "${p.sku || i + 1}" has invalid isArchived flag.`);
      }
      if (p.reorderLevel !== undefined) {
        if (typeof p.reorderLevel !== 'number' || !Number.isFinite(p.reorderLevel) || p.reorderLevel < 0) {
          errors.push(`Product "${p.sku || i + 1}" has invalid reorderLevel.`);
        } else if (!hasMaxDecimals(p.reorderLevel, 3) || !Number.isSafeInteger(toMilliSafe(p.reorderLevel))) {
          errors.push(`Product "${p.sku || i + 1}" reorderLevel must have at most 3 decimal places.`);
        }
      }
    }

    // Transactions
    const txById = new Map();
    const seenSeqs = new Set();
    const reversedOriginals = new Set();
    for (let i = 0; i < candidate.transactions.length; i++) {
      const tx = candidate.transactions[i];
      if (!isPlainObject(tx)) {
        errors.push(`Transaction #${i + 1} is not an object.`);
        continue;
      }
      const txLabel = tx.id || `#${i + 1}`;
      if (!tx.id || typeof tx.id !== 'string') {
        errors.push(`Transaction #${i + 1} is missing a valid id.`);
      } else if (txById.has(tx.id)) {
        errors.push(`Duplicate transaction id "${tx.id}".`);
      } else {
        txById.set(tx.id, tx);
      }
      if (!ALLOWED_TX_TYPES.includes(tx.type)) {
        errors.push(`Transaction "${txLabel}" has invalid type "${tx.type}".`);
      }
      if (!isValidLocalDate(tx.date)) {
        errors.push(`Transaction "${txLabel}" has invalid local date "${tx.date}".`);
      }
      if (!tx.productId || typeof tx.productId !== 'string' || !productIds.has(tx.productId)) {
        errors.push(`Transaction "${txLabel}" references unknown productId "${tx.productId}".`);
      }

      // Required historical snapshot fields (PRD Section 1)
      if (typeof tx.productName !== 'string' || !tx.productName.trim()) {
        errors.push(`Transaction "${txLabel}" is missing required snapshot field productName.`);
      }
      if (typeof tx.sku !== 'string' || !tx.sku.trim()) {
        errors.push(`Transaction "${txLabel}" is missing required snapshot field sku.`);
      }
      if (typeof tx.categoryId !== 'string' || !tx.categoryId.trim()) {
        errors.push(`Transaction "${txLabel}" is missing required snapshot field categoryId.`);
      }
      if (typeof tx.categoryName !== 'string' || !tx.categoryName.trim()) {
        errors.push(`Transaction "${txLabel}" is missing required snapshot field categoryName.`);
      }
      if (typeof tx.unit !== 'string' || !tx.unit.trim()) {
        errors.push(`Transaction "${txLabel}" is missing required snapshot field unit.`);
      } else if (productById.has(tx.productId)) {
        const prod = productById.get(tx.productId);
        if (typeof prod.unit === 'string' && prod.unit.trim() && tx.unit.trim() !== prod.unit.trim()) {
          errors.push(`Transaction "${txLabel}" unit "${tx.unit}" does not match product unit "${prod.unit}".`);
        }
      }

      // Quantity precision and positivity
      let qtyMilli = null;
      if (typeof tx.quantity !== 'number' || !Number.isFinite(tx.quantity) || tx.quantity <= 0) {
        errors.push(`Transaction "${txLabel}" has invalid positive quantity.`);
      } else if (!hasMaxDecimals(tx.quantity, 3) || !Number.isSafeInteger(toMilliSafe(tx.quantity))) {
        errors.push(`Transaction "${txLabel}" quantity must have at most 3 decimal places.`);
      } else {
        qtyMilli = toMilliSafe(tx.quantity);
      }

      // Signed delta precision, magnitude, and sign vs type
      let deltaMilli = null;
      if (typeof tx.delta !== 'number' || !Number.isFinite(tx.delta) || tx.delta === 0) {
        errors.push(`Transaction "${txLabel}" has invalid signed delta.`);
      } else if (!hasMaxDecimals(tx.delta, 3) || !Number.isSafeInteger(toMilliSafe(tx.delta))) {
        errors.push(`Transaction "${txLabel}" delta must have at most 3 decimal places.`);
      } else {
        deltaMilli = toMilliSafe(tx.delta);
        if ((tx.type === 'OPENING_STOCK' || tx.type === 'STOCK_IN') && deltaMilli <= 0) {
          errors.push(`Transaction "${txLabel}" (${tx.type}) must have a positive delta.`);
        } else if (tx.type === 'STOCK_OUT' && deltaMilli >= 0) {
          errors.push(`Transaction "${txLabel}" (STOCK_OUT) must have a negative delta.`);
        }
      }

      if (qtyMilli !== null && deltaMilli !== null && Math.abs(deltaMilli) !== qtyMilli) {
        errors.push(`Transaction "${txLabel}" |delta| (${tx.delta}) does not match quantity (${tx.quantity}).`);
      }

      // Unit cost precision
      if (typeof tx.unitCost !== 'number' || !Number.isFinite(tx.unitCost) || tx.unitCost < 0) {
        errors.push(`Transaction "${txLabel}" has invalid unitCost.`);
      } else if (!hasMaxDecimals(tx.unitCost, 2) || !Number.isSafeInteger(toCentsSafe(tx.unitCost))) {
        errors.push(`Transaction "${txLabel}" unitCost must have at most 2 decimal places.`);
      }

      // Unique positive integer sequence number
      if (typeof tx.seq !== 'number' || !Number.isSafeInteger(tx.seq) || tx.seq < 1) {
        errors.push(`Transaction "${txLabel}" has invalid seq.`);
      } else if (seenSeqs.has(tx.seq)) {
        errors.push(`Duplicate transaction seq ${tx.seq} on "${txLabel}".`);
      } else {
        seenSeqs.add(tx.seq);
      }

      // Optional text fields must be strings when present
      for (const field of ['referenceNo', 'notes', 'reason']) {
        if (tx[field] !== undefined && tx[field] !== null && typeof tx[field] !== 'string') {
          errors.push(`Transaction "${txLabel}" field "${field}" must be a string.`);
        }
      }

      // Non-reversal entries must not carry an originalTransactionId
      if (tx.type !== 'REVERSAL' && tx.originalTransactionId !== undefined && tx.originalTransactionId !== null && tx.originalTransactionId !== '') {
        errors.push(`Non-reversal transaction "${txLabel}" (${tx.type}) cannot reference originalTransactionId "${tx.originalTransactionId}".`);
      }
    }

    // Reversal linkage, date, delta, productId & snapshot integrity checks
    for (const tx of candidate.transactions) {
      if (!isPlainObject(tx) || tx.type !== 'REVERSAL') continue;
      if (!tx.originalTransactionId || typeof tx.originalTransactionId !== 'string' || !txById.has(tx.originalTransactionId)) {
        errors.push(`Reversal "${tx.id}" references missing originalTransactionId "${tx.originalTransactionId}".`);
        continue;
      }
      const orig = txById.get(tx.originalTransactionId);
      if (orig.type === 'REVERSAL') {
        errors.push(`Reversal "${tx.id}" cannot reverse another REVERSAL ("${orig.id}").`);
        continue;
      }
      if (reversedOriginals.has(orig.id)) {
        errors.push(`Transaction "${orig.id}" has duplicate reversals.`);
      }
      reversedOriginals.add(orig.id);

      if (typeof tx.reason !== 'string' || !tx.reason.trim()) {
        errors.push(`Reversal "${tx.id}" is missing a required cancellation reason.`);
      }
      if (tx.productId !== orig.productId) {
        errors.push(`Reversal "${tx.id}" productId "${tx.productId}" does not match original "${orig.id}" productId "${orig.productId}".`);
      }
      if (isValidLocalDate(tx.date) && isValidLocalDate(orig.date) && tx.date !== orig.date) {
        errors.push(`Reversal "${tx.id}" date "${tx.date}" must match original "${orig.id}" date "${orig.date}".`);
      }
      if (
        typeof tx.delta === 'number' && Number.isFinite(tx.delta) && hasMaxDecimals(tx.delta, 3) &&
        typeof orig.delta === 'number' && Number.isFinite(orig.delta) && hasMaxDecimals(orig.delta, 3) &&
        toMilliSafe(tx.delta) !== -toMilliSafe(orig.delta)
      ) {
        errors.push(`Reversal "${tx.id}" delta (${tx.delta}) must be the exact opposite of original "${orig.id}" delta (${orig.delta}).`);
      }
      if (
        typeof tx.quantity === 'number' && Number.isFinite(tx.quantity) && hasMaxDecimals(tx.quantity, 3) &&
        typeof orig.quantity === 'number' && Number.isFinite(orig.quantity) && hasMaxDecimals(orig.quantity, 3) &&
        toMilliSafe(tx.quantity) !== toMilliSafe(orig.quantity)
      ) {
        errors.push(`Reversal "${tx.id}" quantity (${tx.quantity}) must match original "${orig.id}" quantity (${orig.quantity}).`);
      }
      for (const snapField of ['productName', 'sku', 'categoryId', 'categoryName', 'unit']) {
        if (typeof tx[snapField] === 'string' && typeof orig[snapField] === 'string' && tx[snapField] !== orig[snapField]) {
          errors.push(`Reversal "${tx.id}" snapshot "${snapField}" ("${tx[snapField]}") does not match original "${orig.id}" ("${orig[snapField]}").`);
        }
      }
      if (
        typeof tx.unitCost === 'number' && Number.isFinite(tx.unitCost) && hasMaxDecimals(tx.unitCost, 2) &&
        typeof orig.unitCost === 'number' && Number.isFinite(orig.unitCost) && hasMaxDecimals(orig.unitCost, 2) &&
        toCentsSafe(tx.unitCost) !== toCentsSafe(orig.unitCost)
      ) {
        errors.push(`Reversal "${tx.id}" unitCost (${tx.unitCost}) does not match original "${orig.id}" (${orig.unitCost}).`);
      }
      if (
        typeof tx.seq === 'number' && Number.isSafeInteger(tx.seq) &&
        typeof orig.seq === 'number' && Number.isSafeInteger(orig.seq) &&
        tx.seq <= orig.seq
      ) {
        errors.push(`Reversal "${tx.id}" seq (${tx.seq}) must be greater than original "${orig.id}" seq (${orig.seq}).`);
      }
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    // Chronological balance check across all products
    if (NS.ledger && typeof NS.ledger.verifyAllProductBalances === 'function') {
      const balanceCheck = NS.ledger.verifyAllProductBalances(candidate.transactions, candidate.products);
      if (!balanceCheck.ok) {
        return { ok: false, errors: [balanceCheck.error] };
      }
    }

    return { ok: true, errors: [] };
  }

  /**
   * Computes nextSeq safely from transactions array.
   */
  function normalizeState(state) {
    const maxSeq = state.transactions.reduce((acc, t) => Math.max(acc, Number.isSafeInteger(t.seq) ? t.seq : 0), 0);
    const candidateSeq =
      typeof state.nextSeq === 'number' && Number.isSafeInteger(state.nextSeq) && state.nextSeq >= 1
        ? state.nextSeq
        : 1;
    return {
      ...state,
      schemaVersion: SCHEMA_VERSION,
      seedInitialized: Boolean(state.seedInitialized !== false),
      lastBackupAt: isValidIsoTimestamp(state.lastBackupAt) ? state.lastBackupAt : null,
      updatedAt: isValidIsoTimestamp(state.updatedAt) ? state.updatedAt : new Date().toISOString(),
      nextSeq: Math.max(candidateSeq, maxSeq + 1),
      categories: state.categories.map((c) => ({ ...c })),
      products: state.products.map((p) => ({
        ...p,
        reorderLevel: typeof p.reorderLevel === 'number' ? p.reorderLevel : 0,
        notes: p.notes || '',
      })),
      transactions: state.transactions.map((t) => ({
        ...t,
        referenceNo: t.referenceNo || '',
        notes: t.notes || '',
        reason: t.reason || '',
        originalTransactionId: t.originalTransactionId || null,
      })),
    };
  }

  /**
   * Quarantine raw corrupted string non-destructively (does not clobber
   * an already-stored backup unless it is empty).
   * Returns { stored, preservedOlder }.
   */
  function quarantineRawPayload(raw, reason) {
    try {
      const existing = root.localStorage.getItem(QUARANTINE_KEY);
      if (!existing) {
        const envelope = JSON.stringify({
          quarantinedAt: new Date().toISOString(),
          reason: reason || 'Corrupt or invalid state payload',
          raw,
        });
        root.localStorage.setItem(QUARANTINE_KEY, envelope);
        return { stored: true, preservedOlder: false };
      }
      // Check if the existing quarantined envelope already contains this exact raw payload.
      let sameRaw = false;
      try {
        const parsed = JSON.parse(existing);
        sameRaw = isPlainObject(parsed) && parsed.raw === raw;
      } catch (_parseErr) {
        sameRaw = existing === raw;
      }
      return { stored: sameRaw, preservedOlder: !sameRaw };
    } catch (_err) {
      // Ignore quota errors during quarantine; raw stays in memory for download.
      return { stored: false, preservedOlder: false };
    }
  }

  function getQuarantineRaw() {
    try {
      return root.localStorage.getItem(QUARANTINE_KEY);
    } catch (_err) {
      return null;
    }
  }

  function clearQuarantine() {
    try {
      root.localStorage.removeItem(QUARANTINE_KEY);
    } catch (_err) {
      // noop
    }
  }

  /**
   * Loads app state from localStorage.
   * Returns:
   *  - { status: 'empty' }
   *  - { status: 'ok', state }
   *  - { status: 'corrupt', raw, errors, quarantined }
   */
  function loadState() {
    let raw = null;
    try {
      raw = root.localStorage.getItem(STORAGE_KEY);
    } catch (err) {
      return {
        status: 'corrupt',
        raw: '',
        errors: [`Unable to access browser localStorage: ${err.message}`],
        quarantined: false,
      };
    }

    if (raw === null) {
      return { status: 'empty' };
    }

    if (raw.trim() === '') {
      const q = quarantineRawPayload(raw, 'Storage key existed with empty content.');
      return {
        status: 'corrupt',
        raw,
        errors: ['Stored data at stockease_state_v1 is empty.'],
        quarantined: q.stored,
        quarantinePreservedOlder: q.preservedOlder,
      };
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const q = quarantineRawPayload(raw, `JSON parse error: ${err.message}`);
      return {
        status: 'corrupt',
        raw,
        errors: [`Invalid JSON in stockease_state_v1: ${err.message}`],
        quarantined: q.stored,
        quarantinePreservedOlder: q.preservedOlder,
      };
    }

    const validation = validateState(parsed);
    if (!validation.ok) {
      const q = quarantineRawPayload(raw, validation.errors.join(' | '));
      return {
        status: 'corrupt',
        raw,
        errors: validation.errors,
        quarantined: q.stored,
        quarantinePreservedOlder: q.preservedOlder,
      };
    }

    return {
      status: 'ok',
      state: normalizeState(parsed),
    };
  }

  /**
   * Saves validated state into localStorage with QuotaExceededError handling.
   */
  function saveState(state) {
    try {
      const toPersist = {
        ...state,
        schemaVersion: SCHEMA_VERSION,
        updatedAt: new Date().toISOString(),
      };
      const serialized = JSON.stringify(toPersist);
      root.localStorage.setItem(STORAGE_KEY, serialized);
      return { ok: true, bytes: serialized.length, state: toPersist };
    } catch (err) {
      const isQuota =
        err &&
        (err.name === 'QuotaExceededError' ||
          err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
          err.code === 22 ||
          err.code === 1014);
      return {
        ok: false,
        error: isQuota
          ? 'Browser storage quota exceeded. Export a JSON backup and archive or reduce data.'
          : `Failed to save data: ${err.message}`,
      };
    }
  }

  /**
   * Estimates localStorage usage for StockEase.
   */
  function getStorageStats() {
    try {
      const raw = root.localStorage.getItem(STORAGE_KEY) || '';
      const bytes = new Blob([raw]).size;
      const quotaEstimate = 5 * 1024 * 1024; // ~5 MB typical browser limit
      const pct = Math.min(100, (bytes / quotaEstimate) * 100);
      return {
        bytes,
        kb: (bytes / 1024).toFixed(1),
        quotaMb: '5.0',
        percent: Number(pct.toFixed(1)),
        hasQuarantine: Boolean(getQuarantineRaw()),
      };
    } catch (_err) {
      return { bytes: 0, kb: '0.0', quotaMb: '5.0', percent: 0, hasQuarantine: false };
    }
  }

  /**
   * Triggers a file download in the browser.
   */
  function downloadTextFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * Exports a full versioned JSON snapshot.
   */
  function buildBackupPayload(state) {
    const exportedAt = new Date().toISOString();
    return {
      app: 'StockEase Manager',
      backupVersion: SCHEMA_VERSION,
      exportedAt,
      storageKey: STORAGE_KEY,
      state: {
        ...state,
        lastBackupAt: exportedAt,
      },
    };
  }

  /**
   * Parses and validates an uploaded JSON backup file.
   * Accepts either wrapped backup envelope ({ app, backupVersion, state })
   * or direct state object ({ schemaVersion, categories, products, transactions }).
   */
  function parseAndValidateBackup(jsonText) {
    if (typeof jsonText !== 'string' || !jsonText.trim()) {
      return { ok: false, errors: ['Selected file is empty.'] };
    }
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch (err) {
      return { ok: false, errors: [`Invalid JSON file: ${err.message}`] };
    }

    const isEnvelope = isPlainObject(parsed) && isPlainObject(parsed.state);
    if (isEnvelope) {
      const envErrors = [];
      if (parsed.app !== undefined && !ALLOWED_BACKUP_APPS.includes(parsed.app)) {
        envErrors.push(`Unsupported backup app identifier "${String(parsed.app)}".`);
      }
      if (parsed.backupVersion !== undefined && parsed.backupVersion !== SCHEMA_VERSION) {
        envErrors.push(`Unsupported backupVersion "${String(parsed.backupVersion)}" (expected ${SCHEMA_VERSION}).`);
      }
      if (parsed.storageKey !== undefined && parsed.storageKey !== STORAGE_KEY) {
        envErrors.push(`Unexpected backup storageKey "${String(parsed.storageKey)}" (expected "${STORAGE_KEY}").`);
      }
      if (parsed.exportedAt !== undefined && parsed.exportedAt !== null && !isValidIsoTimestamp(parsed.exportedAt)) {
        envErrors.push(`Invalid backup exportedAt timestamp "${String(parsed.exportedAt)}".`);
      }
      if (envErrors.length > 0) {
        return { ok: false, errors: envErrors };
      }
    }

    const candidate = isEnvelope ? parsed.state : parsed;
    const validation = validateState(candidate);
    if (!validation.ok) {
      return { ok: false, errors: validation.errors };
    }

    return {
      ok: true,
      state: normalizeState(candidate),
      exportedAt: isEnvelope && isValidIsoTimestamp(parsed.exportedAt) ? parsed.exportedAt : null,
    };
  }

  function loadTheme() {
    try {
      const saved = root.localStorage.getItem(THEME_KEY);
      return saved === 'dark' ? 'dark' : 'light';
    } catch (_err) {
      return 'light';
    }
  }

  function saveTheme(theme) {
    try {
      root.localStorage.setItem(THEME_KEY, theme === 'dark' ? 'dark' : 'light');
    } catch (_err) {
      // noop
    }
  }

  NS.storage = {
    STORAGE_KEY,
    QUARANTINE_KEY,
    SCHEMA_VERSION,
    ALLOWED_CURRENCIES,
    ALLOWED_TX_TYPES,
    hasMaxDecimals,
    isValidIsoTimestamp,
    getLocalDateString,
    isValidLocalDate,
    generateId,
    createEmptyState,
    validateState,
    normalizeState,
    loadState,
    saveState,
    getQuarantineRaw,
    clearQuarantine,
    getStorageStats,
    downloadTextFile,
    buildBackupPayload,
    parseAndValidateBackup,
    loadTheme,
    saveTheme,
  };
})(window);
