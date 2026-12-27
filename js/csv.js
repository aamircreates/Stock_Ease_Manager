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
        label: 'Archived',
        get: (p) => (p.isArchived ? 'Yes' : 'No'),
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
      {
        label: `Line Value Snapshot (${state.currency})`,
        numeric: true,
        get: (t) => NS.ledger.roundMoney(t.delta * t.unitCost).toFixed(2),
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

  function exportPeriodReportCsv(state, report) {
    const cur = state.currency;
    const columns = [
      { label: 'SKU', get: (r) => r.sku },
      { label: 'Product Name', get: (r) => r.productName },
      { label: 'Current Category', get: (r) => r.categoryName },
      { label: 'Unit', get: (r) => r.unit },
      { label: 'Status', get: (r) => (r.isArchived ? 'Archived' : 'Active') },
      { label: 'Beginning Qty', numeric: true, get: (r) => NS.ledger.formatQty(r.beginningQty) },
      { label: 'Opening Qty', numeric: true, get: (r) => NS.ledger.formatQty(r.openingQty) },
      { label: 'Stock In Qty', numeric: true, get: (r) => NS.ledger.formatQty(r.stockInQty) },
      { label: 'Total In Qty', numeric: true, get: (r) => NS.ledger.formatQty(r.inQty) },
      { label: 'Stock Out Qty', numeric: true, get: (r) => NS.ledger.formatQty(r.outQty) },
      { label: 'Reversal Net Qty', numeric: true, get: (r) => NS.ledger.formatQty(r.reversalNetQty) },
      { label: 'Ending Qty', numeric: true, get: (r) => NS.ledger.formatQty(r.endingQty) },
      { label: `Beginning Snapshot Value (${cur})`, numeric: true, get: (r) => r.beginningSnapshotValue.toFixed(2) },
      { label: `In Snapshot Value (${cur})`, numeric: true, get: (r) => r.inSnapshotValue.toFixed(2) },
      { label: `Out Snapshot Value (${cur})`, numeric: true, get: (r) => r.outSnapshotValue.toFixed(2) },
      { label: `Reversal Net Snapshot Value (${cur})`, numeric: true, get: (r) => r.reversalNetSnapshotValue.toFixed(2) },
      { label: `Ending Snapshot Value (${cur})`, numeric: true, get: (r) => r.endingSnapshotValue.toFixed(2) },
      { label: `Weighted Avg Unit Cost (${cur})`, numeric: true, get: (r) => r.weightedAvgUnitCost.toFixed(2) },
      { label: `Ending Weighted Avg Value (${cur})`, numeric: true, get: (r) => r.endingWeightedAvgValue.toFixed(2) },
      { label: `Current Unit Cost (${cur})`, numeric: true, get: (r) => r.currentUnitCost.toFixed(2) },
      { label: `Ending Current-Cost Value (${cur})`, numeric: true, get: (r) => r.endingCurrentCostValue.toFixed(2) },
      { label: `Variance Snapshot vs Current (${cur})`, numeric: true, get: (r) => r.varianceSnapshotVsCurrent.toFixed(2) },
      { label: `Variance WAC vs Current (${cur})`, numeric: true, get: (r) => r.varianceWacVsCurrent.toFixed(2) },
    ];

    const csv = buildCsv(columns, report.productRows);
    const rangeLabel = `${report.dateFrom || 'start'}_to_${report.dateTo || 'latest'}`;
    NS.storage.downloadTextFile(`stockease-period-report-${rangeLabel}.csv`, csv, 'text/csv;charset=utf-8;');
    return report.productRows.length;
  }

  function exportCategoryReportCsv(state, report) {
    const cur = state.currency;
    const rows = [];
    for (const c of report.categoryRows) {
      if (c.units.length === 0) {
        rows.push({ cat: c, unit: null });
      } else {
        for (const u of c.units) rows.push({ cat: c, unit: u });
      }
    }
    const columns = [
      { label: 'Category ID Snapshot', get: ({ cat }) => cat.categoryId },
      { label: 'Historical Category Name(s)', get: ({ cat }) => cat.snapshotNames.join(' / ') || cat.displayName },
      { label: 'Current Category Name', get: ({ cat }) => cat.currentCategoryName || 'Deleted/Missing' },
      { label: 'Renamed Flag', get: ({ cat }) => (cat.isRenamed ? 'Yes' : 'No') },
      { label: 'Reassigned Products Flag', get: ({ cat }) => (cat.hasReassignedProducts ? 'Yes' : 'No') },
      { label: 'Tx Count In Period', numeric: true, get: ({ cat }) => String(cat.txCountInPeriod) },
      { label: 'Unit', get: ({ unit }) => (unit ? unit.unit : '') },
      { label: 'Beginning Qty (Unit)', numeric: true, get: ({ unit }) => (unit ? NS.ledger.formatQty(unit.beginningQty) : '0.000') },
      { label: 'In Qty (Unit)', numeric: true, get: ({ unit }) => (unit ? NS.ledger.formatQty(unit.inQty) : '0.000') },
      { label: 'Out Qty (Unit)', numeric: true, get: ({ unit }) => (unit ? NS.ledger.formatQty(unit.outQty) : '0.000') },
      { label: 'Reversal Net Qty (Unit)', numeric: true, get: ({ unit }) => (unit ? NS.ledger.formatQty(unit.reversalNetQty) : '0.000') },
      { label: 'Ending Qty (Unit)', numeric: true, get: ({ unit }) => (unit ? NS.ledger.formatQty(unit.endingQty) : '0.000') },
      { label: `Category Beginning Snapshot Value (${cur})`, numeric: true, get: ({ cat }) => cat.beginningSnapshotValue.toFixed(2) },
      { label: `Category In Snapshot Value (${cur})`, numeric: true, get: ({ cat }) => cat.inSnapshotValue.toFixed(2) },
      { label: `Category Out Snapshot Value (${cur})`, numeric: true, get: ({ cat }) => cat.outSnapshotValue.toFixed(2) },
      { label: `Category Reversal Net Snapshot Value (${cur})`, numeric: true, get: ({ cat }) => cat.reversalNetSnapshotValue.toFixed(2) },
      { label: `Category Ending Snapshot Value (${cur})`, numeric: true, get: ({ cat }) => cat.endingSnapshotValue.toFixed(2) },
    ];

    const csv = buildCsv(columns, rows);
    const rangeLabel = `${report.dateFrom || 'start'}_to_${report.dateTo || 'latest'}`;
    NS.storage.downloadTextFile(`stockease-historical-category-report-${rangeLabel}.csv`, csv, 'text/csv;charset=utf-8;');
    return report.categoryRows.length;
  }

  NS.csv = {
    escapeCell,
    buildCsv,
    exportStockSummaryCsv,
    exportLedgerCsv,
    exportPeriodReportCsv,
    exportCategoryReportCsv,
  };
})(window);
