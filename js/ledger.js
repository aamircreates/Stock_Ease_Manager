/**
 * StockEase Manager — Ledger Engine
 * Source-of-truth balance calculation using integer milliunits (×1000),
 * strict 3-decimal validation, deterministic chronological guard,
 * derived reversal status, immutable REVERSAL builder, and KPI derivation.
 */
(function (root) {
  'use strict';

  const NS = (root.StockEase = root.StockEase || {});

  const QTY_SCALE = 1000;
  const MONEY_SCALE = 100;
  const STRICT_QTY_RE = /^\d+(\.\d{1,3})?$/;
  const STRICT_MONEY_RE = /^\d+(\.\d{1,2})?$/;

  /**
   * Strict positive quantity parser (max 3 decimal places, rejects >3dp per TC-13).
   */
  function parsePositiveQty(rawInput) {
    const str = String(rawInput ?? '').trim();
    if (!str) {
      return { ok: false, error: 'Quantity is required.' };
    }
    if (str.startsWith('-')) {
      return { ok: false, error: 'Quantity must be a positive number.' };
    }
    if (!STRICT_QTY_RE.test(str)) {
      if (/^\d+\.\d{4,}$/.test(str)) {
        return {
          ok: false,
          error: 'Maximum 3 decimal places allowed (e.g., 12.345). Please adjust the quantity.',
        };
      }
      return {
        ok: false,
        error: 'Enter a valid positive number with up to 3 decimal places.',
      };
    }

    const milli = toMilli(str);
    if (!Number.isSafeInteger(milli) || milli <= 0) {
      return { ok: false, error: 'Quantity must be greater than 0.' };
    }

    return { ok: true, value: milli / QTY_SCALE, milli };
  }

  /**
   * Strict non-negative quantity parser (for Opening Stock or Reorder Level).
   */
  function parseNonNegativeQty(rawInput, fieldLabel) {
    const label = fieldLabel || 'Quantity';
    const str = String(rawInput ?? '').trim();
    if (str === '') {
      return { ok: true, value: 0, milli: 0 };
    }
    if (str.startsWith('-')) {
      return { ok: false, error: `${label} cannot be negative.` };
    }
    if (!STRICT_QTY_RE.test(str)) {
      if (/^\d+\.\d{4,}$/.test(str)) {
        return {
          ok: false,
          error: `${label} supports up to 3 decimal places (e.g., 10.500).`,
        };
      }
      return {
        ok: false,
        error: `Enter a valid ${label.toLowerCase()} with up to 3 decimal places.`,
      };
    }
    const milli = toMilli(str);
    if (!Number.isSafeInteger(milli) || milli < 0) {
      return { ok: false, error: `${label} is invalid.` };
    }
    return { ok: true, value: milli / QTY_SCALE, milli };
  }

  /**
   * Strict unit cost parser (non-negative, up to 2 decimal places).
   */
  function parseUnitCost(rawInput) {
    const str = String(rawInput ?? '').trim();
    if (!str) {
      return { ok: false, error: 'Unit cost is required.' };
    }
    if (str.startsWith('-')) {
      return { ok: false, error: 'Unit cost cannot be negative.' };
    }
    if (!STRICT_MONEY_RE.test(str)) {
      return { ok: false, error: 'Enter a valid unit cost (up to 2 decimal places).' };
    }
    const cents = Math.round(Number(str) * MONEY_SCALE);
    if (!Number.isSafeInteger(cents) || cents < 0) {
      return { ok: false, error: 'Unit cost is invalid.' };
    }
    return { ok: true, value: cents / MONEY_SCALE, cents };
  }

  /**
   * Converts numeric/string value to exact integer milliunits without float drift.
   */
  function toMilli(val) {
    if (typeof val === 'string') {
      const s = val.trim();
      const neg = s.startsWith('-');
      const abs = neg ? s.slice(1) : s;
      const [intPart = '0', decPart = ''] = abs.split('.');
      const padded = (decPart + '000').slice(0, 3);
      const result = Number(intPart) * QTY_SCALE + Number(padded);
      return neg ? -result : result;
    }
    return Math.round(Number(val) * QTY_SCALE);
  }

  function fromMilli(milli) {
    return milli / QTY_SCALE;
  }

  function roundMoney(num) {
    return Math.round((Number(num) + Number.EPSILON) * MONEY_SCALE) / MONEY_SCALE;
  }

  function formatQty(val) {
    const milli = typeof val === 'number' ? toMilli(val) : toMilli(String(val || 0));
    return (milli / QTY_SCALE).toFixed(3);
  }

  function formatSignedQty(val) {
    const milli = toMilli(val);
    const prefix = milli > 0 ? '+' : '';
    return `${prefix}${(milli / QTY_SCALE).toFixed(3)}`;
  }

  /**
   * Deterministic chronological order for running-balance verification.
   * Same-day tie-breaker: inflows before outflows (OPENING_STOCK -> STOCK_IN -> REVERSAL(+) -> STOCK_OUT -> REVERSAL(-)), then seq ASC.
   */
  function getFlowPriority(tx) {
    if (tx.type === 'OPENING_STOCK') return 0;
    if (tx.type === 'STOCK_IN') return 1;
    if (tx.type === 'REVERSAL') return tx.delta > 0 ? 2 : 4;
    if (tx.type === 'STOCK_OUT') return 3;
    return 5;
  }

  function compareChronological(a, b) {
    if (a.date !== b.date) {
      return a.date < b.date ? -1 : 1;
    }
    const pa = getFlowPriority(a);
    const pb = getFlowPriority(b);
    if (pa !== pb) return pa - pb;
    return (a.seq || 0) - (b.seq || 0);
  }

  function compareNewestFirst(a, b) {
    if (a.date !== b.date) {
      return a.date > b.date ? -1 : 1;
    }
    return (b.seq || 0) - (a.seq || 0);
  }

  /**
   * Derives reversal linkage map without mutating original transactions (TC-06, TC-07).
   */
  function buildReversalMap(transactions) {
    const map = new Map(); // originalTransactionId -> reversalTx
    for (const tx of transactions) {
      if (tx.type === 'REVERSAL' && tx.originalTransactionId) {
        map.set(tx.originalTransactionId, tx);
      }
    }
    return map;
  }

  /**
   * Chronological Stock Guard for a single product (TC-03, TC-04, TC-08).
   * Returns { ok, finalBalanceMilli, timeline, error, failingDate, deficitMilli }.
   */
  function evaluateProductTimeline(productId, transactions, candidateTx) {
    const list = [];
    for (const tx of transactions) {
      if (tx.productId === productId) list.push(tx);
    }
    if (candidateTx && candidateTx.productId === productId) {
      list.push(candidateTx);
    }

    list.sort(compareChronological);

    let balanceMilli = 0;
    const timeline = [];

    for (const tx of list) {
      const deltaMilli = toMilli(tx.delta);
      balanceMilli += deltaMilli;
      timeline.push({
        txId: tx.id,
        date: tx.date,
        deltaMilli,
        runningBalanceMilli: balanceMilli,
        runningBalance: fromMilli(balanceMilli),
      });

      if (balanceMilli < 0) {
        const deficit = fromMilli(Math.abs(balanceMilli)).toFixed(3);
        const isBackdatedEffect = candidateTx && tx.id !== candidateTx.id && tx.date > candidateTx.date;
        const msg = isBackdatedEffect
          ? `Rejected: Running balance would drop to ${fromMilli(balanceMilli).toFixed(3)} on ${tx.date} (short by ${deficit}).`
          : `Rejected: Insufficient stock on ${tx.date}. Running balance would drop to ${fromMilli(balanceMilli).toFixed(3)} (short by ${deficit}).`;
        return {
          ok: false,
          finalBalanceMilli: balanceMilli,
          timeline,
          failingDate: tx.date,
          deficitMilli: Math.abs(balanceMilli),
          error: msg,
        };
      }
    }

    return {
      ok: true,
      finalBalanceMilli: balanceMilli,
      finalBalance: fromMilli(balanceMilli),
      timeline,
    };
  }

  /**
   * Verifies every product's ledger remains >= 0 chronologically.
   */
  function verifyAllProductBalances(transactions, products) {
    const ids = new Set();
    for (const p of products || []) ids.add(p.id);
    for (const tx of transactions || []) ids.add(tx.productId);

    for (const productId of ids) {
      const res = evaluateProductTimeline(productId, transactions, null);
      if (!res.ok) {
        const p = (products || []).find((x) => x.id === productId);
        const label = p ? `${p.name} (${p.sku})` : productId;
        return {
          ok: false,
          productId,
          error: `Ledger integrity error for ${label}: ${res.error}`,
        };
      }
    }
    return { ok: true };
  }

  /**
   * Builds a new immutable ledger transaction with full historical snapshots.
   */
  function buildTransaction({ type, date, product, category, quantity, unitCost, seq, referenceNo, notes }) {
    const signedDelta = type === 'STOCK_OUT' ? -Math.abs(quantity) : Math.abs(quantity);
    return {
      id: NS.storage.generateId('tx'),
      seq,
      type,
      date,
      createdAt: new Date().toISOString(),
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      categoryId: category ? category.id : product.categoryId,
      categoryName: category ? category.name : 'Uncategorized',
      unit: product.unit,
      unitCost: roundMoney(unitCost),
      quantity: fromMilli(toMilli(Math.abs(quantity))),
      delta: fromMilli(toMilli(signedDelta)),
      originalTransactionId: null,
      referenceNo: (referenceNo || '').trim(),
      notes: (notes || '').trim(),
      reason: '',
    };
  }

  /**
   * Validates and builds a linked REVERSAL entry on the original entry's date (TC-06, TC-07, TC-08).
   */
  function createReversal(state, originalTransactionId, reasonInput) {
    const reason = String(reasonInput ?? '').trim();
    if (!reason) {
      return { ok: false, error: 'A cancellation reason is required to reverse a transaction.' };
    }

    const original = state.transactions.find((t) => t.id === originalTransactionId);
    if (!original) {
      return { ok: false, error: 'Transaction not found.' };
    }

    if (original.type === 'REVERSAL') {
      return { ok: false, error: 'A REVERSAL entry cannot be reversed.' };
    }

    const reversalMap = buildReversalMap(state.transactions);
    if (reversalMap.has(original.id)) {
      return { ok: false, error: 'This transaction has already been reversed.' };
    }

    const reversalTx = {
      id: NS.storage.generateId('tx'),
      seq: state.nextSeq,
      type: 'REVERSAL',
      date: original.date, // Per approved spec (TC-06)
      createdAt: new Date().toISOString(),
      productId: original.productId,
      productName: original.productName,
      sku: original.sku,
      categoryId: original.categoryId,
      categoryName: original.categoryName,
      unit: original.unit,
      unitCost: original.unitCost,
      quantity: original.quantity,
      delta: fromMilli(-toMilli(original.delta)),
      originalTransactionId: original.id,
      referenceNo: original.referenceNo || '',
      notes: `Reversal (${original.id}): ${reason}`,
      reason,
    };

    const guard = evaluateProductTimeline(original.productId, state.transactions, reversalTx);
    if (!guard.ok) {
      return {
        ok: false,
        error: `Cannot reverse this ${original.type} entry. ${guard.error}`,
      };
    }

    return { ok: true, transaction: reversalTx };
  }

  /**
   * Derives live stock balances, KPIs, category totals (grouped by current product category),
   * low-stock items, and monthly movement summaries directly from the ledger (TC-05).
   */
  function computeMetrics(state) {
    const balanceMilliByProduct = new Map();
    const txCountByProduct = new Map();
    const lastMovementByProduct = new Map();

    const nowDate = NS.storage.getLocalDateString();
    const currentMonthPrefix = nowDate.slice(0, 7); // YYYY-MM

    let monthInMilli = 0;
    let monthOutMilli = 0;
    let monthTxCount = 0;

    for (const tx of state.transactions) {
      const dm = toMilli(tx.delta);
      balanceMilliByProduct.set(tx.productId, (balanceMilliByProduct.get(tx.productId) || 0) + dm);
      txCountByProduct.set(tx.productId, (txCountByProduct.get(tx.productId) || 0) + 1);

      const prevDate = lastMovementByProduct.get(tx.productId);
      if (!prevDate || tx.date > prevDate) {
        lastMovementByProduct.set(tx.productId, tx.date);
      }

      if (tx.date && tx.date.startsWith(currentMonthPrefix)) {
        monthTxCount += 1;
        if (dm > 0) monthInMilli += dm;
        else monthOutMilli += Math.abs(dm);
      }
    }

    const categoryMap = new Map();
    for (const cat of state.categories) {
      categoryMap.set(cat.id, {
        id: cat.id,
        name: cat.name,
        activeProducts: 0,
        archivedProducts: 0,
        totalProducts: 0,
        stockMilli: 0,
        inventoryValue: 0,
      });
    }

    let activeProductsCount = 0;
    let archivedProductsCount = 0;
    let inStockCount = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let totalStockMilli = 0;
    let totalInventoryValue = 0;
    const lowStockItems = [];

    for (const p of state.products) {
      const balMilli = balanceMilliByProduct.get(p.id) || 0;
      const bal = fromMilli(balMilli);
      const val = roundMoney(bal * p.unitCost);
      const reorderMilli = toMilli(p.reorderLevel || 0);

      const catEntry = categoryMap.get(p.categoryId);
      if (catEntry) {
        catEntry.totalProducts += 1;
        if (p.isArchived) {
          catEntry.archivedProducts += 1;
        } else {
          catEntry.activeProducts += 1;
          catEntry.stockMilli += balMilli;
          catEntry.inventoryValue = roundMoney(catEntry.inventoryValue + val);
        }
      }

      if (p.isArchived) {
        archivedProductsCount += 1;
        continue;
      }

      activeProductsCount += 1;
      totalStockMilli += balMilli;
      totalInventoryValue = roundMoney(totalInventoryValue + val);

      if (balMilli <= 0) {
        outOfStockCount += 1;
        lowStockItems.push({ product: p, stock: bal, stockMilli: balMilli, status: 'OUT' });
      } else if (reorderMilli > 0 && balMilli <= reorderMilli) {
        lowStockCount += 1;
        lowStockItems.push({ product: p, stock: bal, stockMilli: balMilli, status: 'LOW' });
      } else {
        inStockCount += 1;
      }
    }

    lowStockItems.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'OUT' ? -1 : 1;
      return a.stockMilli - b.stockMilli;
    });

    const categoryTotals = Array.from(categoryMap.values())
      .map((c) => ({
        ...c,
        stock: fromMilli(c.stockMilli),
      }))
      .sort((a, b) => b.inventoryValue - a.inventoryValue);

    return {
      balanceMilliByProduct,
      txCountByProduct,
      lastMovementByProduct,
      reversalMap: buildReversalMap(state.transactions),
      activeProductsCount,
      archivedProductsCount,
      inStockCount,
      lowStockCount,
      outOfStockCount,
      attentionCount: lowStockCount + outOfStockCount,
      totalStock: fromMilli(totalStockMilli),
      totalStockMilli,
      totalInventoryValue,
      currentMonth: currentMonthPrefix,
      monthIn: fromMilli(monthInMilli),
      monthOut: fromMilli(monthOutMilli),
      monthTxCount,
      categoryTotals,
      lowStockItems,
    };
  }

  /**
   * Computes running balance map for a single product's timeline.
   */
  function getRunningBalanceMapForProduct(productId, transactions) {
    const evalRes = evaluateProductTimeline(productId, transactions, null);
    const map = new Map();
    for (const item of evalRes.timeline) {
      map.set(item.txId, item.runningBalance);
    }
    return map;
  }

  /**
   * Builds Stock Status classification for a product.
   */
  function getProductStatus(product, stockMilli) {
    if (product.isArchived) {
      return { key: 'archived', label: 'Archived' };
    }
    if (stockMilli <= 0) {
      return { key: 'out', label: 'Out of Stock' };
    }
    const reorderMilli = toMilli(product.reorderLevel || 0);
    if (reorderMilli > 0 && stockMilli <= reorderMilli) {
      return { key: 'low', label: 'Low Stock' };
    }
    return { key: 'in', label: 'In Stock' };
  }

  NS.ledger = {
    QTY_SCALE,
    MONEY_SCALE,
    parsePositiveQty,
    parseNonNegativeQty,
    parseUnitCost,
    toMilli,
    fromMilli,
    roundMoney,
    formatQty,
    formatSignedQty,
    compareChronological,
    compareNewestFirst,
    buildReversalMap,
    evaluateProductTimeline,
    verifyAllProductBalances,
    buildTransaction,
    createReversal,
    computeMetrics,
    getRunningBalanceMapForProduct,
    getProductStatus,
  };
})(window);
