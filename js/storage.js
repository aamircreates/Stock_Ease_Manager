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
  const ALLOWED_TX_TYPES = ['OPENING_STOCK', 'STOCK_IN', 'STOCK_OUT', 'REVERSAL'];
  const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
      if (!p.categoryId || !categoryIds.has(p.categoryId)) {
        errors.push(`Product "${p.sku || i + 1}" references missing categoryId "${p.categoryId}".`);
      }
      if (typeof p.unitCost !== 'number' || !Number.isFinite(p.unitCost) || p.unitCost < 0) {
        errors.push(`Product "${p.sku || i + 1}" has invalid unitCost.`);
      }
      if (typeof p.isArchived !== 'boolean') {
        errors.push(`Product "${p.sku || i + 1}" has invalid isArchived flag.`);
      }
      if (p.reorderLevel !== undefined && (typeof p.reorderLevel !== 'number' || !Number.isFinite(p.reorderLevel) || p.reorderLevel < 0)) {
        errors.push(`Product "${p.sku || i + 1}" has invalid reorderLevel.`);
      }
    }

    // Transactions
    const txById = new Map();
    const reversedOriginals = new Set();
    for (let i = 0; i < candidate.transactions.length; i++) {
      const tx = candidate.transactions[i];
      if (!isPlainObject(tx)) {
        errors.push(`Transaction #${i + 1} is not an object.`);
        continue;
      }
      if (!tx.id || typeof tx.id !== 'string') {
        errors.push(`Transaction #${i + 1} is missing a valid id.`);
      } else if (txById.has(tx.id)) {
        errors.push(`Duplicate transaction id "${tx.id}".`);
      } else {
        txById.set(tx.id, tx);
      }
      if (!ALLOWED_TX_TYPES.includes(tx.type)) {
        errors.push(`Transaction "${tx.id || i + 1}" has invalid type "${tx.type}".`);
      }
      if (!isValidLocalDate(tx.date)) {
        errors.push(`Transaction "${tx.id || i + 1}" has invalid local date "${tx.date}".`);
      }
      if (!tx.productId || !productIds.has(tx.productId)) {
        errors.push(`Transaction "${tx.id || i + 1}" references unknown productId "${tx.productId}".`);
      }
      if (typeof tx.quantity !== 'number' || !Number.isFinite(tx.quantity) || tx.quantity <= 0) {
        errors.push(`Transaction "${tx.id || i + 1}" has invalid positive quantity.`);
      }
      if (typeof tx.delta !== 'number' || !Number.isFinite(tx.delta) || tx.delta === 0) {
        errors.push(`Transaction "${tx.id || i + 1}" has invalid signed delta.`);
      }
      if (typeof tx.unitCost !== 'number' || !Number.isFinite(tx.unitCost) || tx.unitCost < 0) {
        errors.push(`Transaction "${tx.id || i + 1}" has invalid unitCost.`);
      }
      if (typeof tx.seq !== 'number' || !Number.isInteger(tx.seq) || tx.seq < 1) {
        errors.push(`Transaction "${tx.id || i + 1}" has invalid seq.`);
      }
    }

    // Reversal linkage checks
    for (const tx of candidate.transactions) {
      if (!isPlainObject(tx) || tx.type !== 'REVERSAL') continue;
      if (!tx.originalTransactionId || !txById.has(tx.originalTransactionId)) {
        errors.push(`Reversal "${tx.id}" references missing originalTransactionId "${tx.originalTransactionId}".`);
        continue;
      }
      const orig = txById.get(tx.originalTransactionId);
      if (orig.type === 'REVERSAL') {
        errors.push(`Reversal "${tx.id}" cannot reverse another REVERSAL ("${orig.id}").`);
      }
      if (reversedOriginals.has(orig.id)) {
        errors.push(`Transaction "${orig.id}" has duplicate reversals.`);
      }
      reversedOriginals.add(orig.id);
      if (typeof tx.reason !== 'string' || !tx.reason.trim()) {
        errors.push(`Reversal "${tx.id}" is missing a required cancellation reason.`);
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
    const maxSeq = state.transactions.reduce((acc, t) => Math.max(acc, t.seq || 0), 0);
    return {
      ...state,
      schemaVersion: SCHEMA_VERSION,
      seedInitialized: Boolean(state.seedInitialized !== false),
      lastBackupAt: state.lastBackupAt || null,
      updatedAt: state.updatedAt || new Date().toISOString(),
      nextSeq: Math.max(state.nextSeq || 1, maxSeq + 1),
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
      }
    } catch (_err) {
      // Ignore quota errors during quarantine; raw stays in memory for download.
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
      quarantineRawPayload(raw, 'Storage key existed with empty content.');
      return {
        status: 'corrupt',
        raw,
        errors: ['Stored data at stockease_state_v1 is empty.'],
        quarantined: Boolean(getQuarantineRaw()),
      };
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      quarantineRawPayload(raw, `JSON parse error: ${err.message}`);
      return {
        status: 'corrupt',
        raw,
        errors: [`Invalid JSON in stockease_state_v1: ${err.message}`],
        quarantined: Boolean(getQuarantineRaw()),
      };
    }

    const validation = validateState(parsed);
    if (!validation.ok) {
      quarantineRawPayload(raw, validation.errors.join(' | '));
      return {
        status: 'corrupt',
        raw,
        errors: validation.errors,
        quarantined: Boolean(getQuarantineRaw()),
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

    const candidate = isPlainObject(parsed) && isPlainObject(parsed.state) ? parsed.state : parsed;
    const validation = validateState(candidate);
    if (!validation.ok) {
      return { ok: false, errors: validation.errors };
    }

    return {
      ok: true,
      state: normalizeState(candidate),
      exportedAt: parsed.exportedAt || null,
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
