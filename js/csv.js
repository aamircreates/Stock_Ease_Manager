/**
 * StockEase Manager — Formula-Injection-Safe CSV Exporter
 * Implements RFC 4180 quoting, UTF-8 BOM for Excel, and Excel formula
 * injection escaping (=, +, -, @, tab, CR) on text fields (TC-18).
 */
(function (root) {
  'use strict';

  const NS = (root.StockEase = root.StockEase || {});

  const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r]/;
  const NEEDS_QUOTE_RE = /[",\r\n]/;

  /**
   * Escapes a CSV cell safely.
   * Text cells starting with =, +, -, @, tab, or CR (even after leading spaces)
   * are prefixed with a single quote (') so spreadsheets won't evaluate formulas.
   * Numeric columns keep raw numeric strings so Excel can sum/sort them cleanly.
   */
  function escapeCell(value, isNumericColumn) {
    if (value === null || value === undefined) return '';
    let str = String(value);

    if (isNumericColumn) {
      // Strictly ensure value looks numeric; otherwise fall back to safe text escaping.
      if (/^-?\d+(\.\d+)?$/.test(str.trim())) {
        return str.trim();
      }
    }

    if (FORMULA_TRIGGER_RE.test(str)) {
      str = `'${str}`;
    }

    if (NEEDS_QUOTE_RE.test(str)) {
      str = `"${str.replace(/"/g, '""')}"`;
    }

    return str;
  }

  /**
   * Builds RFC 4180 CSV content with UTF-8 BOM.
   * columns: Array<{ label: string, numeric?: boolean, get: (row) => any }>
   */
  function buildCsv(columns, rows) {
    const headerLine = columns.map((c) => escapeCell(c.label, false)).join(',');
    const dataLines = rows.map((row) =>
      columns.map((c) => escapeCell(c.get(row), Boolean(c.numeric))).join(',')
    );
    return '\uFEFF' + [headerLine, ...dataLines].join('\r\n');
  }

  function exportStockSummaryCsv(state, metrics) {
    const catMap = new Map(state.categories.map((c) => [c.id, c.name]));
    const columns = [
      { label: 'SKU', get: (p) => p.sku },
      { label: 'Product Name', get: (p) => p.name },
      { label: 'Category', get: (p) => catMap.get(p.categoryId) || 'Uncategorized' },
      { label: 'Unit', get: (p) => p.unit },
      {
        label: 'Current Stock',
        numeric: true,
        get: (p) => NS.ledger.formatQty(NS.ledger.fromMilli(metrics.balanceMilliByProduct.get(p.id) || 0)),
      },
      {
        label: 'Reorder Level',
        numeric: true,
        get: (p) => NS.ledger.formatQty(p.reorderLevel || 0),
      },
      {
        label: `Unit Cost (${state.currency})`,
        numeric: true,
        get: (p) => p.unitCost.toFixed(2),
      },
      {
        label: `Stock Value (${state.currency})`,
        numeric: true,
        get: (p) => {
          const qty = NS.ledger.fromMilli(metrics.balanceMilliByProduct.get(p.id) || 0);
          return NS.ledger.roundMoney(qty * p.unitCost).toFixed(2);
        },
      },
      {
        label: 'Status',
        get: (p) => NS.ledger.getProductStatus(p, metrics.balanceMilliByProduct.get(p.id) || 0).label,
      },
      {
        label: 'Notes',
        get: (p) => p.notes || '',
      },
    ];

    const sorted = [...state.products].sort((a, b) => a.name.localeCompare(b.name));
    const csv = buildCsv(columns, sorted);
    const stamp = NS.storage.getLocalDateString();
    NS.storage.downloadTextFile(`stockease-stock-summary-${stamp}.csv`, csv, 'text/csv;charset=utf-8;');
    return sorted.length;
  }

  function exportLedgerCsv(state, metrics, filteredTransactions) {
    const txs = filteredTransactions || [...state.transactions].sort(NS.ledger.compareNewestFirst);
    const columns = [
      { label: 'Transaction ID', get: (t) => t.id },
      { label: 'Date', get: (t) => t.date },
      { label: 'Type', get: (t) => t.type },
      {
        label: 'Status',
        get: (t) => {
          if (t.type === 'REVERSAL') return 'REVERSAL';
          return metrics.reversalMap.has(t.id) ? 'REVERSED' : 'ACTIVE';
        },
      },
      { label: 'SKU', get: (t) => t.sku },
      { label: 'Product Name', get: (t) => t.productName },
      { label: 'Category Snapshot', get: (t) => t.categoryName },
      { label: 'Unit', get: (t) => t.unit },
      {
        label: 'Quantity',
        numeric: true,
        get: (t) => NS.ledger.formatQty(t.quantity),
      },
      {
        label: 'Signed Delta',
        numeric: true,
        get: (t) => NS.ledger.formatQty(t.delta),
      },
      {
        label: `Unit Cost Snapshot (${state.currency})`,
        numeric: true,
        get: (t) => t.unitCost.toFixed(2),
      },
      { label: 'Reference No', get: (t) => t.referenceNo || '' },
      { label: 'Original Transaction ID', get: (t) => t.originalTransactionId || '' },
      { label: 'Reason', get: (t) => t.reason || '' },
      { label: 'Notes', get: (t) => t.notes || '' },
      { label: 'Created At', get: (t) => t.createdAt || '' },
    ];

    const csv = buildCsv(columns, txs);
    const stamp = NS.storage.getLocalDateString();
    NS.storage.downloadTextFile(`stockease-ledger-${stamp}.csv`, csv, 'text/csv;charset=utf-8;');
    return txs.length;
  }

  NS.csv = {
    escapeCell,
    buildCsv,
    exportStockSummaryCsv,
    exportLedgerCsv,
  };
})(window);
