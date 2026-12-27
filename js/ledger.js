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
        const isLaterDateEffect = candidateTx && tx.id !== candidateTx.id && tx.date > candidateTx.date;
        const isSameDayReversalConflict =
          candidateTx &&
          tx.date === candidateTx.date &&
          ((tx.id !== candidateTx.id) ||
            (candidateTx.type === 'REVERSAL' &&
              list.some((other) => other.id !== candidateTx.id && other.id !== candidateTx.originalTransactionId && other.date === tx.date && toMilli(other.delta) < 0)));
        const msg = isLaterDateEffect
          ? `Rejected: Running balance would drop to ${fromMilli(balanceMilli).toFixed(3)} on ${tx.date} (short by ${deficit}).`
          : isSameDayReversalConflict
          ? `Rejected: A same-day dependent entry on ${tx.date} would drop running balance to ${fromMilli(balanceMilli).toFixed(3)} (short by ${deficit}).`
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
        archivedStockMilli: 0,
        archivedInventoryValue: 0,
        totalStockMilli: 0,
        totalInventoryValue: 0,
      });
    }

    const ensureCategoryEntry = (catId) => {
      if (categoryMap.has(catId)) return categoryMap.get(catId);
      const fallback = {
        id: catId || 'uncategorized',
        name: 'Uncategorized',
        activeProducts: 0,
        archivedProducts: 0,
        totalProducts: 0,
        stockMilli: 0,
        inventoryValue: 0,
        archivedStockMilli: 0,
        archivedInventoryValue: 0,
        totalStockMilli: 0,
        totalInventoryValue: 0,
      };
      categoryMap.set(fallback.id, fallback);
      return fallback;
    };

    // Historical ledger snapshot total across all transactions (Σ delta × tx.unitCost)
    let ledgerSnapshotValueAll = 0;
    const txSnapshotValByProduct = new Map();
    for (const tx of state.transactions) {
      const dm = toMilli(tx.delta);
      const lineVal = roundMoney(fromMilli(dm) * tx.unitCost);
      ledgerSnapshotValueAll = roundMoney(ledgerSnapshotValueAll + lineVal);
      txSnapshotValByProduct.set(
        tx.productId,
        roundMoney((txSnapshotValByProduct.get(tx.productId) || 0) + lineVal)
      );
    }

    let activeProductsCount = 0;
    let archivedProductsCount = 0;
    let archivedWithStockCount = 0;
    let inStockCount = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let totalStockMilli = 0;
    let totalInventoryValue = 0;
    let archivedStockMilli = 0;
    let archivedInventoryValue = 0;
    const unitTotalsActiveMilli = new Map();
    const unitTotalsAllMilli = new Map();
    const lowStockItems = [];

    for (const p of state.products) {
      const balMilli = balanceMilliByProduct.get(p.id) || 0;
      const bal = fromMilli(balMilli);
      const val = roundMoney(bal * p.unitCost);
      const reorderMilli = toMilli(p.reorderLevel || 0);
      const unitKey = p.unit || 'UNIT';

      unitTotalsAllMilli.set(unitKey, (unitTotalsAllMilli.get(unitKey) || 0) + balMilli);

      const catEntry = ensureCategoryEntry(p.categoryId);
      catEntry.totalProducts += 1;
      catEntry.totalStockMilli += balMilli;
      catEntry.totalInventoryValue = roundMoney(catEntry.totalInventoryValue + val);

      if (p.isArchived) {
        archivedProductsCount += 1;
        catEntry.archivedProducts += 1;
        catEntry.archivedStockMilli += balMilli;
        catEntry.archivedInventoryValue = roundMoney(catEntry.archivedInventoryValue + val);
        archivedStockMilli += balMilli;
        archivedInventoryValue = roundMoney(archivedInventoryValue + val);
        if (balMilli > 0) archivedWithStockCount += 1;
        continue;
      }

      catEntry.activeProducts += 1;
      catEntry.stockMilli += balMilli;
      catEntry.inventoryValue = roundMoney(catEntry.inventoryValue + val);

      unitTotalsActiveMilli.set(unitKey, (unitTotalsActiveMilli.get(unitKey) || 0) + balMilli);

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
        archivedStock: fromMilli(c.archivedStockMilli),
        totalStock: fromMilli(c.totalStockMilli),
      }))
      .sort((a, b) => b.inventoryValue - a.inventoryValue);

    const allProductsStockMilli = totalStockMilli + archivedStockMilli;
    const allProductsInventoryValue = roundMoney(totalInventoryValue + archivedInventoryValue);

    const mapToUnitList = (m) =>
      Array.from(m.entries())
        .map(([unit, milli]) => ({ unit, qtyMilli: milli, qty: fromMilli(milli) }))
        .sort((a, b) => a.unit.localeCompare(b.unit));

    return {
      balanceMilliByProduct,
      txCountByProduct,
      lastMovementByProduct,
      txSnapshotValByProduct,
      reversalMap: buildReversalMap(state.transactions),
      activeProductsCount,
      archivedProductsCount,
      archivedWithStockCount,
      inStockCount,
      lowStockCount,
      outOfStockCount,
      attentionCount: lowStockCount + outOfStockCount,
      totalStock: fromMilli(totalStockMilli),
      totalStockMilli,
      totalInventoryValue,
      archivedStock: fromMilli(archivedStockMilli),
      archivedStockMilli,
      archivedInventoryValue,
      allProductsStock: fromMilli(allProductsStockMilli),
      allProductsStockMilli,
      allProductsInventoryValue,
      ledgerSnapshotValueAll,
      unitTotalsActive: mapToUnitList(unitTotalsActiveMilli),
      unitTotalsAll: mapToUnitList(unitTotalsAllMilli),
      currentMonth: currentMonthPrefix,
      monthIn: fromMilli(monthInMilli),
      monthOut: fromMilli(monthOutMilli),
      monthTxCount,
      categoryTotals,
      lowStockItems,
    };
  }

  /**
   * Computes a comprehensive period movement & valuation report across all products
   * and historical snapshot categories (P1-1, P1-2, P1-3).
   * Valuation models included per product:
   *  1) Historical ledger snapshot sum: Σ (delta × tx.unitCost)
   *  2) Moving weighted-average cost (walked chronologically through dateTo)
   *  3) Current saved product unitCost valuation
   */
  function computePeriodReport(state, options) {
    const opts = options || {};
    const dateFrom = typeof opts.dateFrom === 'string' && opts.dateFrom.trim() ? opts.dateFrom.trim() : '';
    const dateTo = typeof opts.dateTo === 'string' && opts.dateTo.trim() ? opts.dateTo.trim() : '';
    const categoryId = typeof opts.categoryId === 'string' && opts.categoryId.trim() ? opts.categoryId.trim() : '';
    const includeArchived = opts.includeArchived !== false;

    const currentCatById = new Map(state.categories.map((c) => [c.id, c]));
    const productById = new Map(state.products.map((p) => [p.id, p]));

    // Group transactions by productId for chronological moving-average calculation
    const txByProduct = new Map();
    for (const tx of state.transactions) {
      if (!txByProduct.has(tx.productId)) txByProduct.set(tx.productId, []);
      txByProduct.get(tx.productId).push(tx);
    }

    const productRows = [];

    for (const p of state.products) {
      if (!includeArchived && p.isArchived) continue;
      if (categoryId && p.categoryId !== categoryId) continue;

      const list = (txByProduct.get(p.id) || []).slice().sort(compareChronological);

      let beginQtyMilli = 0;
      let openingQtyMilli = 0;
      let stockInQtyMilli = 0;
      let stockOutQtyMilli = 0;
      let revInQtyMilli = 0;
      let revOutQtyMilli = 0;

      let beginSnapVal = 0;
      let openingSnapVal = 0;
      let stockInSnapVal = 0;
      let stockOutSnapVal = 0;
      let revNetSnapVal = 0;

      // Moving weighted-average pool walked chronologically through dateTo
      let avgPoolQtyMilli = 0;
      let avgPoolVal = 0;
      let beginWacVal = 0;
      let endWacVal = 0;
      let periodTxCount = 0;

      for (const tx of list) {
        if (dateTo && tx.date > dateTo) break;

        const dm = toMilli(tx.delta);
        const qtyMilli = toMilli(tx.quantity);
        const qty = fromMilli(qtyMilli);
        const absSnapVal = qty * tx.unitCost;
        const signedSnapVal = fromMilli(dm) * tx.unitCost;

        const isBefore = Boolean(dateFrom && tx.date < dateFrom);

        // Update moving weighted-average cost pool
        if (tx.type === 'OPENING_STOCK' || tx.type === 'STOCK_IN') {
          avgPoolQtyMilli += dm;
          avgPoolVal += absSnapVal;
        } else if (tx.type === 'STOCK_OUT') {
          const avgCost = avgPoolQtyMilli > 0 ? avgPoolVal / fromMilli(avgPoolQtyMilli) : tx.unitCost;
          avgPoolQtyMilli += dm; // dm < 0
          avgPoolVal -= qty * avgCost;
        } else if (tx.type === 'REVERSAL') {
          avgPoolQtyMilli += dm;
          if (dm < 0) {
            // Reversal of inflow: remove its exact snapshot cost from pool
            avgPoolVal -= absSnapVal;
          } else {
            // Reversal of outflow: add back using snapshot cost
            avgPoolVal += absSnapVal;
          }
        }
        if (avgPoolQtyMilli <= 0) {
          avgPoolVal = 0;
        } else if (avgPoolVal < 0) {
          avgPoolVal = 0;
        }

        if (isBefore) {
          beginQtyMilli += dm;
          beginSnapVal += signedSnapVal;
          beginWacVal = avgPoolQtyMilli > 0 ? avgPoolVal : 0;
        } else {
          periodTxCount += 1;
          if (tx.type === 'OPENING_STOCK') {
            openingQtyMilli += qtyMilli;
            openingSnapVal += absSnapVal;
          } else if (tx.type === 'STOCK_IN') {
            stockInQtyMilli += qtyMilli;
            stockInSnapVal += absSnapVal;
          } else if (tx.type === 'STOCK_OUT') {
            stockOutQtyMilli += qtyMilli;
            stockOutSnapVal += absSnapVal;
          } else if (tx.type === 'REVERSAL') {
            if (dm > 0) revInQtyMilli += qtyMilli;
            else revOutQtyMilli += qtyMilli;
            revNetSnapVal += signedSnapVal;
          }
        }
        endWacVal = avgPoolQtyMilli > 0 ? avgPoolVal : 0;
      }

      // If no transactions fell in the period, endWacVal already equals beginWacVal
      const revNetQtyMilli = revInQtyMilli - revOutQtyMilli;
      const inQtyMilli = openingQtyMilli + stockInQtyMilli;
      const endQtyMilli = beginQtyMilli + inQtyMilli - stockOutQtyMilli + revNetQtyMilli;

      const inSnapVal = openingSnapVal + stockInSnapVal;
      const endSnapVal = beginSnapVal + inSnapVal - stockOutSnapVal + revNetSnapVal;
      const endQty = fromMilli(endQtyMilli);
      const endWacRounded = roundMoney(endWacVal);
      const endWacUnitCost = endQtyMilli > 0 ? roundMoney(endWacVal / endQty) : 0;
      const endCurrentVal = roundMoney(endQty * p.unitCost);

      const catObj = currentCatById.get(p.categoryId);

      productRows.push({
        productId: p.id,
        sku: p.sku,
        productName: p.name,
        categoryId: p.categoryId,
        categoryName: catObj ? catObj.name : 'Uncategorized',
        unit: p.unit,
        isArchived: p.isArchived,
        periodTxCount,
        beginningQtyMilli: beginQtyMilli,
        beginningQty: fromMilli(beginQtyMilli),
        openingQtyMilli,
        openingQty: fromMilli(openingQtyMilli),
        stockInQtyMilli,
        stockInQty: fromMilli(stockInQtyMilli),
        inQtyMilli,
        inQty: fromMilli(inQtyMilli),
        outQtyMilli: stockOutQtyMilli,
        outQty: fromMilli(stockOutQtyMilli),
        reversalInQtyMilli: revInQtyMilli,
        reversalInQty: fromMilli(revInQtyMilli),
        reversalOutQtyMilli: revOutQtyMilli,
        reversalOutQty: fromMilli(revOutQtyMilli),
        reversalNetQtyMilli: revNetQtyMilli,
        reversalNetQty: fromMilli(revNetQtyMilli),
        endingQtyMilli: endQtyMilli,
        endingQty: endQty,
        beginningSnapshotValue: roundMoney(beginSnapVal),
        inSnapshotValue: roundMoney(inSnapVal),
        outSnapshotValue: roundMoney(stockOutSnapVal),
        reversalNetSnapshotValue: roundMoney(revNetSnapVal),
        endingSnapshotValue: roundMoney(endSnapVal),
        beginningWeightedAvgValue: roundMoney(beginWacVal),
        weightedAvgUnitCost: endWacUnitCost,
        endingWeightedAvgValue: endWacRounded,
        currentUnitCost: p.unitCost,
        endingCurrentCostValue: endCurrentVal,
        varianceSnapshotVsCurrent: roundMoney(roundMoney(endSnapVal) - endCurrentVal),
        varianceWacVsCurrent: roundMoney(endWacRounded - endCurrentVal),
      });
    }

    productRows.sort((a, b) => a.productName.localeCompare(b.productName));

    // Historical Snapshot Category Reporting (grouped strictly by tx.categoryId snapshot!)
    const histCatMap = new Map();
    const ensureHistCat = (tx) => {
      const key = tx.categoryId || 'uncategorized';
      if (!histCatMap.has(key)) {
        const curCat = currentCatById.get(key);
        histCatMap.set(key, {
          categoryId: key,
          currentCategoryName: curCat ? curCat.name : null,
          snapshotNamesSet: new Set(),
          hasReassignedProducts: false,
          productIdsSet: new Set(),
          txCountInPeriod: 0,
          beginningSnapshotValue: 0,
          inSnapshotValue: 0,
          outSnapshotValue: 0,
          reversalNetSnapshotValue: 0,
          endingSnapshotValue: 0,
          unitMap: new Map(), // unit -> { beginMilli, inMilli, outMilli, revNetMilli, endMilli }
        });
      }
      return histCatMap.get(key);
    };

    const ensureUnitBucket = (catBucket, unit) => {
      const u = unit || 'UNIT';
      if (!catBucket.unitMap.has(u)) {
        catBucket.unitMap.set(u, { unit: u, beginMilli: 0, inMilli: 0, outMilli: 0, revNetMilli: 0, endMilli: 0 });
      }
      return catBucket.unitMap.get(u);
    };

    const allTxsChron = [...state.transactions].sort(compareChronological);
    for (const tx of allTxsChron) {
      if (dateTo && tx.date > dateTo) break;
      const prod = productById.get(tx.productId);
      if (!includeArchived && prod && prod.isArchived) continue;
      if (categoryId && tx.categoryId !== categoryId) continue;

      const catBucket = ensureHistCat(tx);
      if (tx.categoryName) catBucket.snapshotNamesSet.add(tx.categoryName);
      catBucket.productIdsSet.add(tx.productId);
      if (prod && prod.categoryId !== tx.categoryId) {
        catBucket.hasReassignedProducts = true;
      }

      const dm = toMilli(tx.delta);
      const qtyMilli = toMilli(tx.quantity);
      const absSnapVal = fromMilli(qtyMilli) * tx.unitCost;
      const signedSnapVal = fromMilli(dm) * tx.unitCost;
      const ub = ensureUnitBucket(catBucket, tx.unit);

      const isBefore = Boolean(dateFrom && tx.date < dateFrom);
      if (isBefore) {
        catBucket.beginningSnapshotValue += signedSnapVal;
        ub.beginMilli += dm;
      } else {
        catBucket.txCountInPeriod += 1;
        if (tx.type === 'OPENING_STOCK' || tx.type === 'STOCK_IN') {
          catBucket.inSnapshotValue += absSnapVal;
          ub.inMilli += qtyMilli;
        } else if (tx.type === 'STOCK_OUT') {
          catBucket.outSnapshotValue += absSnapVal;
          ub.outMilli += qtyMilli;
        } else if (tx.type === 'REVERSAL') {
          catBucket.reversalNetSnapshotValue += signedSnapVal;
          ub.revNetMilli += dm;
        }
      }
      catBucket.endingSnapshotValue += signedSnapVal;
      ub.endMilli += dm;
    }

    const categoryRows = Array.from(histCatMap.values())
      .map((cb) => {
        const snapshotNames = Array.from(cb.snapshotNamesSet);
        const isRenamed =
          cb.currentCategoryName !== null &&
          snapshotNames.some((n) => n !== cb.currentCategoryName);
        const units = Array.from(cb.unitMap.values())
          .map((u) => ({
            unit: u.unit,
            beginningQty: fromMilli(u.beginMilli),
            inQty: fromMilli(u.inMilli),
            outQty: fromMilli(u.outMilli),
            reversalNetQty: fromMilli(u.revNetMilli),
            endingQty: fromMilli(u.endMilli),
          }))
          .sort((a, b) => a.unit.localeCompare(b.unit));

        return {
          categoryId: cb.categoryId,
          displayName: snapshotNames.length > 0 ? snapshotNames[snapshotNames.length - 1] : cb.currentCategoryName || 'Uncategorized',
          snapshotNames,
          currentCategoryName: cb.currentCategoryName,
          isRenamed,
          hasReassignedProducts: cb.hasReassignedProducts,
          productCount: cb.productIdsSet.size,
          txCountInPeriod: cb.txCountInPeriod,
          beginningSnapshotValue: roundMoney(cb.beginningSnapshotValue),
          inSnapshotValue: roundMoney(cb.inSnapshotValue),
          outSnapshotValue: roundMoney(cb.outSnapshotValue),
          reversalNetSnapshotValue: roundMoney(cb.reversalNetSnapshotValue),
          endingSnapshotValue: roundMoney(cb.endingSnapshotValue),
          units,
        };
      })
      .sort((a, b) => b.endingSnapshotValue - a.endingSnapshotValue);

    // Aggregate Grand Totals & Per-Unit Totals from productRows
    const totals = {
      productCount: productRows.length,
      activeProductCount: 0,
      archivedProductCount: 0,
      txCountInPeriod: 0,
      beginningSnapshotValue: 0,
      inSnapshotValue: 0,
      outSnapshotValue: 0,
      reversalNetSnapshotValue: 0,
      endingSnapshotValue: 0,
      activeEndingSnapshotValue: 0,
      archivedEndingSnapshotValue: 0,
      beginningWeightedAvgValue: 0,
      endingWeightedAvgValue: 0,
      activeEndingWeightedAvgValue: 0,
      archivedEndingWeightedAvgValue: 0,
      endingCurrentCostValue: 0,
      activeEndingCurrentCostValue: 0,
      archivedEndingCurrentCostValue: 0,
      varianceSnapshotVsCurrent: 0,
      varianceWacVsCurrent: 0,
    };

    const unitAgg = new Map();
    for (const r of productRows) {
      totals.txCountInPeriod += r.periodTxCount;
      totals.beginningSnapshotValue = roundMoney(totals.beginningSnapshotValue + r.beginningSnapshotValue);
      totals.inSnapshotValue = roundMoney(totals.inSnapshotValue + r.inSnapshotValue);
      totals.outSnapshotValue = roundMoney(totals.outSnapshotValue + r.outSnapshotValue);
      totals.reversalNetSnapshotValue = roundMoney(totals.reversalNetSnapshotValue + r.reversalNetSnapshotValue);
      totals.endingSnapshotValue = roundMoney(totals.endingSnapshotValue + r.endingSnapshotValue);
      totals.beginningWeightedAvgValue = roundMoney(totals.beginningWeightedAvgValue + r.beginningWeightedAvgValue);
      totals.endingWeightedAvgValue = roundMoney(totals.endingWeightedAvgValue + r.endingWeightedAvgValue);
      totals.endingCurrentCostValue = roundMoney(totals.endingCurrentCostValue + r.endingCurrentCostValue);

      if (r.isArchived) {
        totals.archivedProductCount += 1;
        totals.archivedEndingSnapshotValue = roundMoney(totals.archivedEndingSnapshotValue + r.endingSnapshotValue);
        totals.archivedEndingWeightedAvgValue = roundMoney(totals.archivedEndingWeightedAvgValue + r.endingWeightedAvgValue);
        totals.archivedEndingCurrentCostValue = roundMoney(totals.archivedEndingCurrentCostValue + r.endingCurrentCostValue);
      } else {
        totals.activeProductCount += 1;
        totals.activeEndingSnapshotValue = roundMoney(totals.activeEndingSnapshotValue + r.endingSnapshotValue);
        totals.activeEndingWeightedAvgValue = roundMoney(totals.activeEndingWeightedAvgValue + r.endingWeightedAvgValue);
        totals.activeEndingCurrentCostValue = roundMoney(totals.activeEndingCurrentCostValue + r.endingCurrentCostValue);
      }

      if (!unitAgg.has(r.unit)) {
        unitAgg.set(r.unit, { unit: r.unit, beginMilli: 0, inMilli: 0, outMilli: 0, revNetMilli: 0, endMilli: 0 });
      }
      const ua = unitAgg.get(r.unit);
      ua.beginMilli += r.beginningQtyMilli;
      ua.inMilli += r.inQtyMilli;
      ua.outMilli += r.outQtyMilli;
      ua.revNetMilli += r.reversalNetQtyMilli;
      ua.endMilli += r.endingQtyMilli;
    }

    totals.varianceSnapshotVsCurrent = roundMoney(totals.endingSnapshotValue - totals.endingCurrentCostValue);
    totals.varianceWacVsCurrent = roundMoney(totals.endingWeightedAvgValue - totals.endingCurrentCostValue);

    const unitTotals = Array.from(unitAgg.values())
      .map((u) => ({
        unit: u.unit,
        beginningQty: fromMilli(u.beginMilli),
        inQty: fromMilli(u.inMilli),
        outQty: fromMilli(u.outMilli),
        reversalNetQty: fromMilli(u.revNetMilli),
        endingQty: fromMilli(u.endMilli),
      }))
      .sort((a, b) => a.unit.localeCompare(b.unit));

    return {
      dateFrom,
      dateTo,
      categoryId,
      includeArchived,
      productRows,
      categoryRows,
      totals,
      unitTotals,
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
    computePeriodReport,
    getRunningBalanceMapForProduct,
    getProductStatus,
  };
})(window);
