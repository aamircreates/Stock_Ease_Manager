/**
 * StockEase Manager — UI Rendering, Currency Formatting, Modals & Toasts
 * Uses strict HTML escaping for all user-supplied text to prevent XSS.
 */
(function (root) {
  'use strict';

  const NS = (root.StockEase = root.StockEase || {});

  const CURRENCY_META = {
    PKR: { symbol: 'PKR ', name: 'Pakistani Rupee' },
    USD: { symbol: '$', name: 'US Dollar' },
    EUR: { symbol: '€', name: 'Euro' },
    GBP: { symbol: '£', name: 'British Pound' },
    AED: { symbol: 'AED ', name: 'UAE Dirham' },
    SAR: { symbol: 'SAR ', name: 'Saudi Riyal' },
  };

  const CATEGORY_COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#f97316', '#64748b'];

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Display-only currency formatter (TC-15: symbol updates, zero FX conversion).
   */
  function formatCurrency(amount, currencyCode) {
    const code = CURRENCY_META[currencyCode] ? currencyCode : 'PKR';
    const meta = CURRENCY_META[code];
    const num = Number(amount || 0);
    const formatted = Math.abs(num).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return num < 0 ? `-${meta.symbol}${formatted}` : `${meta.symbol}${formatted}`;
  }

  function formatRelativeDate(iso) {
    if (!iso) return 'Never';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'Unknown';
    return d.toLocaleString();
  }

  const VIEW_HEADERS = {
    dashboard: {
      title: 'Dashboard',
      subtitle: 'Live stock balances and totals derived strictly from immutable ledger entries.',
    },
    products: {
      title: 'Products',
      subtitle: 'Manage SKUs, units, reorder thresholds, unit costs, and archive status.',
    },
    categories: {
      title: 'Categories',
      subtitle: 'Organize products with delete protection while active or archived items remain assigned.',
    },
    ledger: {
      title: 'Stock Ledger',
      subtitle: 'Immutable audit trail supporting backdated checks and linked reversals.',
    },
    reports: {
      title: 'Reports & Valuation',
      subtitle: 'Period movement (Beginning / IN / OUT / Reversals / Ending), snapshot vs WAC vs current cost, and historical category totals.',
    },
    settings: {
      title: 'Backup & Settings',
      subtitle: 'Display currency, safe JSON backup/restore, CSV exports, and localStorage health.',
    },
  };

  function setPageHeader(view) {
    const meta = VIEW_HEADERS[view] || VIEW_HEADERS.dashboard;
    const titleEl = document.getElementById('page-title');
    const subEl = document.getElementById('page-subtitle');
    if (titleEl) titleEl.textContent = meta.title;
    if (subEl) subEl.textContent = meta.subtitle;
  }

  function updateSidebarStats(state, metrics) {
    const prodCount = document.getElementById('nav-count-products');
    const catCount = document.getElementById('nav-count-categories');
    const ledCount = document.getElementById('nav-count-ledger');
    if (prodCount) prodCount.textContent = String(metrics.activeProductsCount);
    if (catCount) catCount.textContent = String(state.categories.length);
    if (ledCount) ledCount.textContent = String(state.transactions.length);

    const stats = NS.storage.getStorageStats();
    const pctEl = document.getElementById('sidebar-storage-pct');
    const barEl = document.getElementById('sidebar-storage-bar');
    const kbEl = document.getElementById('sidebar-storage-kb');
    if (pctEl) pctEl.textContent = `${stats.percent.toFixed(1)}%`;
    if (barEl) {
      barEl.style.width = `${Math.max(stats.bytes > 0 ? 2 : 0, stats.percent)}%`;
      barEl.className = `progress-fill ${
        stats.percent > 80 ? 'progress-red' : stats.percent > 50 ? 'progress-amber' : 'progress-emerald'
      }`;
    }
    if (kbEl) kbEl.textContent = `${stats.kb} KB / ${stats.quotaMb} MB`;
  }

  function renderDonutSvg(inStock, lowStock, outOfStock) {
    const total = inStock + lowStock + outOfStock;
    const r = 46;
    const circ = 2 * Math.PI * r;

    if (total === 0) {
      return `
        <svg class="donut-svg" viewBox="0 0 120 120" aria-label="No active products">
          <circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--border-color)" stroke-width="14"/>
          <text x="60" y="64" text-anchor="middle" fill="var(--text-muted)" font-size="14" font-weight="700">0</text>
        </svg>`;
    }

    const segments = [
      { value: inStock, color: '#10b981' },
      { value: lowStock, color: '#f59e0b' },
      { value: outOfStock, color: '#ef4444' },
    ];

    let offset = 0;
    const arcs = segments
      .filter((s) => s.value > 0)
      .map((s) => {
        const len = (s.value / total) * circ;
        const arc = `<circle cx="60" cy="60" r="${r}" fill="none" stroke="${s.color}" stroke-width="14"
          stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}"
          stroke-dashoffset="${(-offset).toFixed(2)}"
          transform="rotate(-90 60 60)"/>`;
        offset += len;
        return arc;
      })
      .join('');

    return `
      <svg class="donut-svg" viewBox="0 0 120 120" aria-label="Stock status breakdown">
        <circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--bg-hover)" stroke-width="14"/>
        ${arcs}
        <text x="60" y="57" text-anchor="middle" fill="var(--text-primary)" font-size="20" font-weight="800">${total}</text>
        <text x="60" y="72" text-anchor="middle" fill="var(--text-muted)" font-size="10" font-weight="600">ACTIVE</text>
      </svg>`;
  }

  function renderTxIcon(tx) {
    if (tx.type === 'OPENING_STOCK') return '<span class="move-circle move-opening" title="Opening Stock">★</span>';
    if (tx.type === 'STOCK_IN') return '<span class="move-circle move-in" title="Stock In">↑</span>';
    if (tx.type === 'STOCK_OUT') return '<span class="move-circle move-out" title="Stock Out">↓</span>';
    return '<span class="move-circle move-reversal" title="Reversal">↺</span>';
  }

  function renderTxTypeBadge(tx) {
    if (tx.type === 'OPENING_STOCK') return '<span class="badge badge-opening">OPENING</span>';
    if (tx.type === 'STOCK_IN') return '<span class="badge badge-in">STOCK IN</span>';
    if (tx.type === 'STOCK_OUT') return '<span class="badge badge-out">STOCK OUT</span>';
    return '<span class="badge badge-reversal">REVERSAL</span>';
  }

  function renderDashboard(container, state, metrics) {
    const cur = state.currency;
    const recentTxs = [...state.transactions].sort(NS.ledger.compareNewestFirst).slice(0, 7);
    const maxCatVal = Math.max(1, ...metrics.categoryTotals.map((c) => c.inventoryValue));

    const categoryRowsHtml =
      metrics.categoryTotals.length === 0
        ? `<p class="text-muted">No categories yet. Add one to organize products.</p>`
        : metrics.categoryTotals
            .map((c, idx) => {
              const color = CATEGORY_COLORS[idx % CATEGORY_COLORS.length];
              const pct = Math.max(c.inventoryValue > 0 ? 4 : 0, (c.inventoryValue / maxCatVal) * 100);
              return `
                <div class="cat-dist-row">
                  <div class="cat-dist-meta">
                    <span class="cat-dist-name">
                      <span class="dot" style="background:${color}"></span>
                      ${escapeHtml(c.name)}
                      <span class="text-muted" style="font-weight:500;font-size:11.5px;">(${c.activeProducts} active)</span>
                    </span>
                    <span class="mono" style="font-weight:700;">${escapeHtml(formatCurrency(c.inventoryValue, cur))}</span>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill" style="width:${pct.toFixed(1)}%;background:${color};"></div>
                  </div>
                  <div class="text-muted" style="font-size:11.5px;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <span>Qty sum: <strong class="mono">${NS.ledger.formatQty(c.stock)}</strong></span>
                    <span>${
                      c.archivedProducts > 0
                        ? `${c.archivedProducts} archived${c.archivedStockMilli !== 0 ? ` (${escapeHtml(formatCurrency(c.archivedInventoryValue, cur))})` : ''}`
                        : ''
                    }</span>
                  </div>
                </div>`;
            })
            .join('');

    const lowStockHtml =
      metrics.lowStockItems.length === 0
        ? `<div class="empty-state" style="padding:20px 10px;">
            <p style="margin:0;">All active products are healthy and above reorder thresholds.</p>
          </div>`
        : `<div class="alert-list">
            ${metrics.lowStockItems
              .slice(0, 6)
              .map(
                (item) => `
                  <div class="alert-item">
                    <div>
                      <div class="alert-item-name">${escapeHtml(item.product.name)}</div>
                      <div class="alert-item-sku">${escapeHtml(item.product.sku)} · Reorder at ${NS.ledger.formatQty(item.product.reorderLevel || 0)} ${escapeHtml(item.product.unit)}</div>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;">
                      <span class="badge ${item.status === 'OUT' ? 'badge-out' : 'badge-low'} mono">
                        ${item.status === 'OUT' ? 'Out of Stock' : `${NS.ledger.formatQty(item.stock)} left`}
                      </span>
                      <button type="button" class="btn btn-sm btn-secondary" data-action="quick-stock-in" data-id="${escapeHtml(item.product.id)}">Restock</button>
                    </div>
                  </div>`
              )
              .join('')}
          </div>`;

    const recentRowsHtml =
      recentTxs.length === 0
        ? `<tr><td colspan="6" class="text-center text-muted" style="padding:26px;">No ledger entries recorded yet.</td></tr>`
        : recentTxs
            .map((tx) => {
              const isReversed = tx.type !== 'REVERSAL' && metrics.reversalMap.has(tx.id);
              const deltaPositive = tx.delta > 0;
              return `
                <tr class="${isReversed ? 'row-reversed' : ''}">
                  <td style="width:42px;">${renderTxIcon(tx)}</td>
                  <td>
                    <div class="product-cell-name">${escapeHtml(tx.productName)}</div>
                    <div class="product-cell-sub"><span class="mono">${escapeHtml(tx.sku)}</span> · ${escapeHtml(tx.categoryName)}</div>
                  </td>
                  <td>
                    ${renderTxTypeBadge(tx)}
                    ${isReversed ? '<span class="badge badge-reversed" style="margin-left:4px;">REVERSED</span>' : ''}
                  </td>
                  <td class="num mono ${deltaPositive ? 'text-success' : 'text-danger'}" style="font-weight:700;">
                    ${NS.ledger.formatSignedQty(tx.delta)} <span class="stock-unit">${escapeHtml(tx.unit)}</span>
                  </td>
                  <td class="num mono">${escapeHtml(formatCurrency(tx.unitCost, cur))}</td>
                  <td class="mono text-muted">${escapeHtml(tx.date)}</td>
                </tr>`;
            })
            .join('');

    container.innerHTML = `
      <!-- KPI Row -->
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Active Products</span>
            <div class="kpi-icon kpi-icon-blue">
              <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2"><path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>
            </div>
          </div>
          <div class="kpi-value">${metrics.activeProductsCount}</div>
          <div class="kpi-meta">${metrics.inStockCount} healthy · ${metrics.archivedProductsCount} archived</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Total Stock Value</span>
            <div class="kpi-icon kpi-icon-emerald">
              <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v20"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
            </div>
          </div>
          <div class="kpi-value">${escapeHtml(formatCurrency(metrics.totalInventoryValue, cur))}</div>
          <div class="kpi-meta">${
            metrics.archivedWithStockCount > 0
              ? `Active only · +${escapeHtml(formatCurrency(metrics.archivedInventoryValue, cur))} archived (${escapeHtml(formatCurrency(metrics.allProductsInventoryValue, cur))} all)`
              : `Qty × current saved unit cost (${escapeHtml(cur)})`
          }</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Low / Out Alerts</span>
            <div class="kpi-icon ${metrics.attentionCount > 0 ? 'kpi-icon-amber' : 'kpi-icon-emerald'}">
              <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>
            </div>
          </div>
          <div class="kpi-value ${metrics.attentionCount > 0 ? 'text-amber' : ''}">${metrics.attentionCount}</div>
          <div class="kpi-meta">${metrics.outOfStockCount} out of stock · ${metrics.lowStockCount} low stock</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Units On Hand (Multi-Unit)</span>
            <div class="kpi-icon kpi-icon-purple">
              <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/></svg>
            </div>
          </div>
          <div class="kpi-value">${NS.ledger.formatQty(metrics.totalStock)}</div>
          <div class="kpi-meta">${
            metrics.unitTotalsActive.length > 1
              ? `${metrics.unitTotalsActive.length} units · see Reports for per-unit totals`
              : `${escapeHtml(metrics.currentMonth)}: +${NS.ledger.formatQty(metrics.monthIn)} / -${NS.ledger.formatQty(metrics.monthOut)}`
          }</div>
        </div>
      </div>

      <!-- Quick Actions Strip -->
      <div class="quick-actions-grid">
        <button type="button" class="quick-action-tile" data-action="open-new-product">
          <span class="qa-icon kpi-icon-blue">+</span>
          <span>New Product</span>
        </button>
        <button type="button" class="quick-action-tile" data-action="open-stock-in">
          <span class="qa-icon kpi-icon-emerald">↑</span>
          <span>Record Stock In</span>
        </button>
        <button type="button" class="quick-action-tile" data-action="open-stock-out">
          <span class="qa-icon kpi-icon-red">↓</span>
          <span>Record Stock Out</span>
        </button>
        <button type="button" class="quick-action-tile" data-action="open-new-category">
          <span class="qa-icon kpi-icon-purple">#</span>
          <span>Add Category</span>
        </button>
        <button type="button" class="quick-action-tile" data-action="export-backup-json">
          <span class="qa-icon kpi-icon-amber">⇩</span>
          <span>Backup JSON</span>
        </button>
      </div>

      <!-- Main Two-Column Grid -->
      <div class="dashboard-grid">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Recent Ledger Activity</h2>
              <p class="card-subtitle">Immutable history with snapshot cost &amp; category preservation</p>
            </div>
            <button type="button" class="btn btn-sm btn-secondary" data-view-jump="ledger">View All</button>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th></th>
                  <th>Product Snapshot</th>
                  <th>Type</th>
                  <th class="num">Delta</th>
                  <th class="num">Cost Snapshot</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>${recentRowsHtml}</tbody>
            </table>
          </div>
        </div>

        <div class="dashboard-stack">
          <div class="card">
            <div class="card-header">
              <div>
                <h2 class="card-title">Stock Health</h2>
                <p class="card-subtitle">Active catalog status distribution</p>
              </div>
            </div>
            <div class="card-body">
              <div class="donut-wrap">
                ${renderDonutSvg(metrics.inStockCount, metrics.lowStockCount, metrics.outOfStockCount)}
                <div class="donut-legend">
                  <div class="legend-row">
                    <span class="legend-left"><span class="dot" style="background:#10b981"></span>In Stock</span>
                    <span class="legend-val">${metrics.inStockCount}</span>
                  </div>
                  <div class="legend-row">
                    <span class="legend-left"><span class="dot" style="background:#f59e0b"></span>Low Stock</span>
                    <span class="legend-val">${metrics.lowStockCount}</span>
                  </div>
                  <div class="legend-row">
                    <span class="legend-left"><span class="dot" style="background:#ef4444"></span>Out of Stock</span>
                    <span class="legend-val">${metrics.outOfStockCount}</span>
                  </div>
                  <div class="legend-row" style="border-top:1px solid var(--border-color);padding-top:7px;">
                    <span class="legend-left"><span class="dot" style="background:#64748b"></span>Archived</span>
                    <span class="legend-val text-muted">${metrics.archivedProductsCount}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <div>
                <h2 class="card-title">Category Totals</h2>
                <p class="card-subtitle">Derived stock grouped by current product category</p>
              </div>
            </div>
            <div class="card-body">
              <div class="cat-dist-list">${categoryRowsHtml}</div>
            </div>
          </div>
        </div>
      </div>

      <!-- Low Stock Alerts Panel -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Low &amp; Out-of-Stock Alerts</h2>
            <p class="card-subtitle">Active items at or below reorder threshold</p>
          </div>
          <button type="button" class="btn btn-sm btn-secondary" data-view-jump="products">Manage Products</button>
        </div>
        <div class="card-body">${lowStockHtml}</div>
      </div>
    `;
  }

  function renderProducts(container, state, metrics, filters) {
    const cur = state.currency;
    const catMap = new Map(state.categories.map((c) => [c.id, c.name]));

    const query = (filters.search || '').trim().toLowerCase();
    const filtered = state.products
      .filter((p) => {
        if (filters.status === 'active' && p.isArchived) return false;
        if (filters.status === 'archived' && !p.isArchived) return false;
        if (filters.categoryId && p.categoryId !== filters.categoryId) return false;

        const balMilli = metrics.balanceMilliByProduct.get(p.id) || 0;
        const st = NS.ledger.getProductStatus(p, balMilli);
        if (filters.status === 'low' && st.key !== 'low') return false;
        if (filters.status === 'out' && st.key !== 'out') return false;

        if (query) {
          const catName = (catMap.get(p.categoryId) || '').toLowerCase();
          return (
            p.name.toLowerCase().includes(query) ||
            p.sku.toLowerCase().includes(query) ||
            catName.includes(query)
          );
        }
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    const categoryOptions = state.categories
      .map(
        (c) =>
          `<option value="${escapeHtml(c.id)}" ${filters.categoryId === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
      )
      .join('');

    const rowsHtml =
      filtered.length === 0
        ? `<tr><td colspan="8">
            <div class="empty-state">
              <h3>No products match your filter</h3>
              <p>Try clearing search/filters or add a new product to start tracking stock.</p>
              <button type="button" class="btn btn-primary btn-sm" data-action="open-new-product">+ Add Product</button>
            </div>
          </td></tr>`
        : filtered
            .map((p) => {
              const balMilli = metrics.balanceMilliByProduct.get(p.id) || 0;
              const bal = NS.ledger.fromMilli(balMilli);
              const val = NS.ledger.roundMoney(bal * p.unitCost);
              const txCount = metrics.txCountByProduct.get(p.id) || 0;
              const st = NS.ledger.getProductStatus(p, balMilli);
              const reorderMilli = NS.ledger.toMilli(p.reorderLevel || 0);
              const barPct =
                balMilli <= 0
                  ? 0
                  : reorderMilli > 0
                  ? Math.min(100, (balMilli / (reorderMilli * 3)) * 100)
                  : 100;
              const barClass =
                st.key === 'out' ? 'progress-red' : st.key === 'low' ? 'progress-amber' : 'progress-emerald';
              const badgeClass =
                st.key === 'out'
                  ? 'badge-out'
                  : st.key === 'low'
                  ? 'badge-low'
                  : st.key === 'archived'
                  ? 'badge-archived'
                  : 'badge-in';

              return `
                <tr class="${p.isArchived ? 'row-archived' : ''}">
                  <td>
                    <div class="product-cell-name">${escapeHtml(p.name)}</div>
                    <div class="product-cell-sub">${txCount} ledger ${txCount === 1 ? 'entry' : 'entries'}${p.notes ? ` · ${escapeHtml(p.notes.slice(0, 40))}` : ''}</div>
                  </td>
                  <td><span class="sku-pill">${escapeHtml(p.sku)}</span></td>
                  <td>${escapeHtml(catMap.get(p.categoryId) || 'Uncategorized')}</td>
                  <td class="stock-bar-cell">
                    <div class="stock-bar-top">
                      <span class="${st.key === 'out' ? 'text-danger' : st.key === 'low' ? 'text-amber' : ''}">${NS.ledger.formatQty(bal)}</span>
                      <span class="stock-unit">${escapeHtml(p.unit)}</span>
                    </div>
                    <div class="progress-track">
                      <div class="progress-fill ${barClass}" style="width:${barPct.toFixed(0)}%;"></div>
                    </div>
                  </td>
                  <td class="num mono">${escapeHtml(formatCurrency(p.unitCost, cur))}</td>
                  <td class="num mono">${escapeHtml(formatCurrency(val, cur))}</td>
                  <td><span class="badge ${badgeClass}">${escapeHtml(st.label)}</span></td>
                  <td class="text-right">
                    <div class="table-actions">
                      ${
                        !p.isArchived
                          ? `<button type="button" class="btn btn-sm btn-secondary" title="Quick Stock Move" data-action="quick-stock-in" data-id="${escapeHtml(p.id)}">± Stock</button>`
                          : ''
                      }
                      <button type="button" class="icon-btn icon-btn-sm" title="View Product Ledger" data-action="filter-ledger-product" data-id="${escapeHtml(p.id)}">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/></svg>
                      </button>
                      <button type="button" class="icon-btn icon-btn-sm" title="Edit Product" data-action="edit-product" data-id="${escapeHtml(p.id)}">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
                      </button>
                      ${
                        p.isArchived
                          ? `<button type="button" class="btn btn-sm btn-blue-soft" data-action="toggle-archive-product" data-id="${escapeHtml(p.id)}">Restore</button>`
                          : txCount > 0
                          ? `<button type="button" class="btn btn-sm btn-amber-soft" title="Products with history are archived to preserve ledger" data-action="toggle-archive-product" data-id="${escapeHtml(p.id)}">Archive</button>`
                          : `<button type="button" class="icon-btn icon-btn-sm icon-btn-danger" title="Delete unused product" data-action="delete-product" data-id="${escapeHtml(p.id)}">
                              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
                            </button>`
                      }
                    </div>
                  </td>
                </tr>`;
            })
            .join('');

    container.innerHTML = `
      <div class="card">
        <div class="toolbar">
          <div class="toolbar-group">
            <div class="search-input-wrap">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
              <input type="search" id="products-search" class="input" placeholder="Search name, SKU, category…" value="${escapeHtml(filters.search || '')}" />
            </div>
            <select id="products-category-filter" class="select">
              <option value="">All Categories</option>
              ${categoryOptions}
            </select>
            <select id="products-status-filter" class="select">
              <option value="active" ${filters.status === 'active' ? 'selected' : ''}>Active Only</option>
              <option value="all" ${filters.status === 'all' ? 'selected' : ''}>All (incl. Archived)</option>
              <option value="low" ${filters.status === 'low' ? 'selected' : ''}>Low Stock</option>
              <option value="out" ${filters.status === 'out' ? 'selected' : ''}>Out of Stock</option>
              <option value="archived" ${filters.status === 'archived' ? 'selected' : ''}>Archived Only</option>
            </select>
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-summary-csv">Export CSV</button>
            <button type="button" class="btn btn-primary btn-sm" data-action="open-new-product">+ Add Product</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Product</th>
                <th>SKU</th>
                <th>Category</th>
                <th>Stock Balance</th>
                <th class="num">Unit Cost</th>
                <th class="num">Value</th>
                <th>Status</th>
                <th class="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderCategories(container, state, metrics) {
    const cur = state.currency;
    const rowsHtml =
      state.categories.length === 0
        ? `<tr><td colspan="6">
            <div class="empty-state">
              <h3>No categories yet</h3>
              <p>Create your first category before adding products.</p>
              <button type="button" class="btn btn-primary btn-sm" data-action="open-new-category">+ Add Category</button>
            </div>
          </td></tr>`
        : metrics.categoryTotals
            .map((cat) => {
              const rawCat = state.categories.find((c) => c.id === cat.id);
              const blocked = cat.totalProducts > 0;
              return `
                <tr>
                  <td>
                    <div class="product-cell-name">${escapeHtml(cat.name)}</div>
                    ${rawCat && rawCat.description ? `<div class="product-cell-sub">${escapeHtml(rawCat.description)}</div>` : ''}
                  </td>
                  <td class="num mono">${cat.activeProducts}</td>
                  <td class="num mono text-muted">${cat.archivedProducts}</td>
                  <td class="num mono">${NS.ledger.formatQty(cat.stock)}${cat.archivedStockMilli !== 0 ? `<div class="product-cell-sub">+${NS.ledger.formatQty(cat.archivedStock)} arch.</div>` : ''}</td>
                  <td class="num mono">${escapeHtml(formatCurrency(cat.inventoryValue, cur))}${cat.archivedInventoryValue !== 0 ? `<div class="product-cell-sub">All: ${escapeHtml(formatCurrency(cat.totalInventoryValue, cur))}</div>` : ''}</td>
                  <td class="text-right">
                    <div class="table-actions">
                      <button type="button" class="icon-btn icon-btn-sm" title="Edit Category" data-action="edit-category" data-id="${escapeHtml(cat.id)}">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
                      </button>
                      <button type="button" class="btn btn-sm ${blocked ? 'btn-secondary' : 'btn-danger-soft'}" data-action="delete-category" data-id="${escapeHtml(cat.id)}" title="${blocked ? 'Reassign active and archived products before deleting' : 'Delete category'}">
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>`;
            })
            .join('');

    container.innerHTML = `
      <div class="card">
        <div class="toolbar">
          <div class="toolbar-group">
            <span class="text-muted" style="font-size:12.5px;">
              Guard active: categories holding <strong>any active or archived</strong> product cannot be deleted.
            </span>
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-primary btn-sm" data-action="open-new-category">+ Add Category</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Category</th>
                <th class="num">Active</th>
                <th class="num">Archived</th>
                <th class="num">Stock Units</th>
                <th class="num">Active Value</th>
                <th class="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderLedger(container, state, metrics, filters, getFilteredTransactions) {
    const cur = state.currency;
    const filtered = getFilteredTransactions();
    const singleProductMode = Boolean(filters.productId);
    const runningMap = singleProductMode
      ? NS.ledger.getRunningBalanceMapForProduct(filters.productId, state.transactions)
      : null;

    const ordered = singleProductMode
      ? [...filtered].sort(NS.ledger.compareChronological)
      : filtered;

    const productOptions = [...state.products]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}" ${filters.productId === p.id ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.sku)})${p.isArchived ? ' [Archived]' : ''}</option>`
      )
      .join('');

    // Build historical snapshot category options for ledger filter
    const ledgerCatMap = new Map(state.categories.map((c) => [c.id, c.name]));
    for (const tx of state.transactions) {
      if (tx.categoryId && !ledgerCatMap.has(tx.categoryId)) {
        ledgerCatMap.set(tx.categoryId, `${tx.categoryName || tx.categoryId} (Historical)`);
      }
    }
    const ledgerCategoryOptions = Array.from(ledgerCatMap.entries())
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(
        ([id, name]) =>
          `<option value="${escapeHtml(id)}" ${filters.categoryId === id ? 'selected' : ''}>${escapeHtml(name)}</option>`
      )
      .join('');

    const rowsHtml =
      ordered.length === 0
        ? `<tr><td colspan="${singleProductMode ? 9 : 8}">
            <div class="empty-state">
              <h3>No transactions found</h3>
              <p>Try adjusting filters or record a Stock In / Stock Out entry.</p>
            </div>
          </td></tr>`
        : ordered
            .map((tx) => {
              const isReversal = tx.type === 'REVERSAL';
              const isReversed = !isReversal && metrics.reversalMap.has(tx.id);
              const reversalEntry = isReversed ? metrics.reversalMap.get(tx.id) : null;
              const deltaPositive = tx.delta > 0;
              const runBal = runningMap ? runningMap.get(tx.id) : null;

              const noteText = tx.reason
                ? `Reason: ${tx.reason}`
                : tx.notes || (tx.referenceNo ? `Ref: ${tx.referenceNo}` : '—');

              return `
                <tr class="${isReversed ? 'row-reversed' : ''}">
                  <td style="width:40px;">${renderTxIcon(tx)}</td>
                  <td class="mono" style="white-space:nowrap;">${escapeHtml(tx.date)}</td>
                  <td>
                    <div class="product-cell-name">${escapeHtml(tx.productName)}</div>
                    <div class="product-cell-sub"><span class="mono">${escapeHtml(tx.sku)}</span> · ${escapeHtml(tx.categoryName)}</div>
                  </td>
                  <td>
                    ${renderTxTypeBadge(tx)}
                    ${isReversed ? `<div style="margin-top:4px;"><span class="badge badge-reversed">REVERSED</span></div>` : ''}
                  </td>
                  <td class="num mono ${deltaPositive ? 'text-success' : 'text-danger'}" style="font-weight:700;white-space:nowrap;">
                    ${NS.ledger.formatSignedQty(tx.delta)} <span class="stock-unit">${escapeHtml(tx.unit)}</span>
                  </td>
                  ${
                    singleProductMode
                      ? `<td class="num mono" style="font-weight:700;">${runBal !== undefined && runBal !== null ? NS.ledger.formatQty(runBal) : '—'}</td>`
                      : ''
                  }
                  <td class="num mono">${escapeHtml(formatCurrency(tx.unitCost, cur))}</td>
                  <td style="max-width:220px;">
                    <div style="font-size:12.5px;word-break:break-word;">${escapeHtml(noteText)}</div>
                    ${tx.referenceNo && !tx.reason && tx.notes ? `<div class="product-cell-sub">Ref: ${escapeHtml(tx.referenceNo)}</div>` : ''}
                    ${reversalEntry ? `<div class="product-cell-sub">By ${escapeHtml(reversalEntry.id.slice(-8))}</div>` : ''}
                    ${tx.originalTransactionId ? `<div class="product-cell-sub">Orig: ${escapeHtml(tx.originalTransactionId.slice(-8))}</div>` : ''}
                  </td>
                  <td class="text-right">
                    ${
                      isReversal
                        ? '<span class="text-muted" style="font-size:11.5px;">Linked entry</span>'
                        : isReversed
                        ? '<span class="text-muted" style="font-size:11.5px;">Reversed</span>'
                        : `<button type="button" class="btn btn-sm btn-danger-soft" data-action="reverse-tx" data-id="${escapeHtml(tx.id)}">Reverse</button>`
                    }
                  </td>
                </tr>`;
            })
            .join('');

    container.innerHTML = `
      <div class="card">
        <div class="toolbar">
          <div class="toolbar-group">
            <div class="search-input-wrap">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
              <input type="search" id="ledger-search" class="input" placeholder="Search SKU, notes, reason…" value="${escapeHtml(filters.search || '')}" />
            </div>
            <select id="ledger-product-filter" class="select" style="max-width:220px;">
              <option value="">All Products</option>
              ${productOptions}
            </select>
            <select id="ledger-category-filter" class="select" style="max-width:200px;" title="Filter by historical snapshot category">
              <option value="">All Categories (Snapshot)</option>
              ${ledgerCategoryOptions}
            </select>
            <select id="ledger-type-filter" class="select">
              <option value="">All Types</option>
              <option value="OPENING_STOCK" ${filters.type === 'OPENING_STOCK' ? 'selected' : ''}>OPENING_STOCK</option>
              <option value="STOCK_IN" ${filters.type === 'STOCK_IN' ? 'selected' : ''}>STOCK_IN</option>
              <option value="STOCK_OUT" ${filters.type === 'STOCK_OUT' ? 'selected' : ''}>STOCK_OUT</option>
              <option value="REVERSAL" ${filters.type === 'REVERSAL' ? 'selected' : ''}>REVERSAL</option>
            </select>
            <input type="date" id="ledger-date-from" class="input" title="From Date" value="${escapeHtml(filters.dateFrom || '')}" />
            <input type="date" id="ledger-date-to" class="input" title="To Date" value="${escapeHtml(filters.dateTo || '')}" />
            ${
              filters.productId || filters.categoryId || filters.type || filters.dateFrom || filters.dateTo || filters.search
                ? `<button type="button" class="btn btn-sm btn-ghost" data-action="clear-ledger-filters">Clear</button>`
                : ''
            }
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-ledger-csv">Export CSV (${ordered.length})</button>
            <button type="button" class="btn btn-primary btn-sm" data-action="open-stock-in">+ Stock Move</button>
          </div>
        </div>
        ${
          singleProductMode
            ? `<div style="padding:8px 20px;background:var(--blue-soft);color:var(--blue-text);font-size:12px;font-weight:500;">
                Showing chronological order with live <strong>Running Balance</strong> for the selected product.
              </div>`
            : ''
        }
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th></th>
                <th>Date</th>
                <th>Product Snapshot</th>
                <th>Type</th>
                <th class="num">Delta</th>
                ${singleProductMode ? '<th class="num">Running Bal</th>' : ''}
                <th class="num">Cost Snapshot</th>
                <th>Notes / Reason</th>
                <th class="text-right">Action</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderReports(container, state, metrics, reportFilters, report) {
    const cur = state.currency;
    const t = report.totals;
    const activeTab = reportFilters.tab === 'categories' ? 'categories' : 'products';

    // Build category filter options (union of current categories + any historical snapshot IDs)
    const catOptMap = new Map(state.categories.map((c) => [c.id, c.name]));
    for (const tx of state.transactions) {
      if (tx.categoryId && !catOptMap.has(tx.categoryId)) {
        catOptMap.set(tx.categoryId, `${tx.categoryName || tx.categoryId} (Historical)`);
      }
    }
    const catOptions = Array.from(catOptMap.entries())
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(
        ([id, name]) =>
          `<option value="${escapeHtml(id)}" ${reportFilters.categoryId === id ? 'selected' : ''}>${escapeHtml(name)}</option>`
      )
      .join('');

    const rangeDesc =
      report.dateFrom && report.dateTo
        ? `${report.dateFrom} → ${report.dateTo}`
        : report.dateFrom
        ? `From ${report.dateFrom} → Latest`
        : report.dateTo
        ? `Start → ${report.dateTo}`
        : 'All Time (Full Ledger History)';

    const unitChipsHtml =
      report.unitTotals.length === 0
        ? `<span class="text-muted" style="font-size:12.5px;">No products match the current filter.</span>`
        : report.unitTotals
            .map(
              (u) => `
                <div class="unit-chip">
                  <div class="unit-chip-head">
                    <span>${escapeHtml(u.unit)}</span>
                    <span class="mono">${NS.ledger.formatQty(u.endingQty)}</span>
                  </div>
                  <div class="unit-chip-sub">Beg ${NS.ledger.formatQty(u.beginningQty)} · +${NS.ledger.formatQty(u.inQty)} · -${NS.ledger.formatQty(u.outQty)} · Rev ${NS.ledger.formatSignedQty(u.reversalNetQty)}</div>
                </div>`
            )
            .join('');

    const productRowsHtml =
      report.productRows.length === 0
        ? `<tr><td colspan="12" class="text-center text-muted" style="padding:28px;">No products match your report filters.</td></tr>`
        : report.productRows
            .map((r) => {
              const varSnapCls =
                r.varianceSnapshotVsCurrent < 0
                  ? 'text-danger'
                  : r.varianceSnapshotVsCurrent > 0
                  ? 'text-success'
                  : 'text-muted';
              return `
                <tr class="${r.isArchived ? 'row-archived' : ''}">
                  <td>
                    <div class="product-cell-name">${escapeHtml(r.productName)} ${r.isArchived ? '<span class="badge badge-archived" style="margin-left:4px;">Archived</span>' : ''}</div>
                    <div class="product-cell-sub"><span class="mono">${escapeHtml(r.sku)}</span> · ${escapeHtml(r.categoryName)}</div>
                  </td>
                  <td class="mono">${escapeHtml(r.unit)}</td>
                  <td class="num mono">${NS.ledger.formatQty(r.beginningQty)}</td>
                  <td class="num mono text-success">${NS.ledger.formatQty(r.inQty)}${r.openingQty > 0 && r.stockInQty > 0 ? `<div class="product-cell-sub">Open ${NS.ledger.formatQty(r.openingQty)}</div>` : ''}</td>
                  <td class="num mono text-danger">${NS.ledger.formatQty(r.outQty)}</td>
                  <td class="num mono ${r.reversalNetQty !== 0 ? 'text-amber' : 'text-muted'}">${NS.ledger.formatSignedQty(r.reversalNetQty)}</td>
                  <td class="num mono" style="font-weight:700;">${NS.ledger.formatQty(r.endingQty)}</td>
                  <td class="num mono" style="font-weight:700;">${escapeHtml(formatCurrency(r.endingSnapshotValue, cur))}</td>
                  <td class="num mono">${escapeHtml(formatCurrency(r.endingWeightedAvgValue, cur))}<div class="product-cell-sub">Avg ${escapeHtml(formatCurrency(r.weightedAvgUnitCost, cur))}</div></td>
                  <td class="num mono">${escapeHtml(formatCurrency(r.endingCurrentCostValue, cur))}<div class="product-cell-sub">@ ${escapeHtml(formatCurrency(r.currentUnitCost, cur))}</div></td>
                  <td class="num mono ${varSnapCls}">${r.varianceSnapshotVsCurrent > 0 ? '+' : ''}${escapeHtml(formatCurrency(r.varianceSnapshotVsCurrent, cur))}</td>
                  <td class="num mono text-muted">${r.periodTxCount}</td>
                </tr>`;
            })
            .join('');

    const categoryRowsHtml =
      report.categoryRows.length === 0
        ? `<tr><td colspan="8" class="text-center text-muted" style="padding:28px;">No historical category transactions match your filters.</td></tr>`
        : report.categoryRows
            .map((c) => {
              const unitSummary = c.units
                .map(
                  (u) =>
                    `<div class="mono" style="font-size:11.5px;white-space:nowrap;"><strong>${escapeHtml(u.unit)}:</strong> Beg ${NS.ledger.formatQty(u.beginningQty)} / +${NS.ledger.formatQty(u.inQty)} / -${NS.ledger.formatQty(u.outQty)} / Rev ${NS.ledger.formatSignedQty(u.reversalNetQty)} / End <strong>${NS.ledger.formatQty(u.endingQty)}</strong></div>`
                )
                .join('');
              return `
                <tr>
                  <td>
                    <div class="product-cell-name">${escapeHtml(c.displayName)}</div>
                    <div class="product-cell-sub">
                      <span class="mono">${escapeHtml(c.categoryId)}</span>
                      ${c.currentCategoryName && c.isRenamed ? ` · Current: ${escapeHtml(c.currentCategoryName)}` : ''}
                      ${!c.currentCategoryName ? ' · Missing/deleted category' : ''}
                    </div>
                    <div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap;">
                      ${c.isRenamed ? '<span class="badge badge-warn">Renamed</span>' : ''}
                      ${c.hasReassignedProducts ? '<span class="badge badge-opening">Has Reassigned Items</span>' : ''}
                    </div>
                  </td>
                  <td class="num mono">${c.txCountInPeriod}</td>
                  <td>${unitSummary || '—'}</td>
                  <td class="num mono">${escapeHtml(formatCurrency(c.beginningSnapshotValue, cur))}</td>
                  <td class="num mono text-success">${escapeHtml(formatCurrency(c.inSnapshotValue, cur))}</td>
                  <td class="num mono text-danger">${escapeHtml(formatCurrency(c.outSnapshotValue, cur))}</td>
                  <td class="num mono ${c.reversalNetSnapshotValue !== 0 ? 'text-amber' : 'text-muted'}">${escapeHtml(formatCurrency(c.reversalNetSnapshotValue, cur))}</td>
                  <td class="num mono" style="font-weight:700;">${escapeHtml(formatCurrency(c.endingSnapshotValue, cur))}</td>
                </tr>`;
            })
            .join('');

    const catEndingTotal = NS.ledger.roundMoney(
      report.categoryRows.reduce((acc, c) => acc + c.endingSnapshotValue, 0)
    );

    container.innerHTML = `
      <div class="card" style="margin-bottom:18px;">
        <div class="toolbar">
          <div class="toolbar-group">
            <input type="date" id="report-date-from" class="input" title="Period Start Date" value="${escapeHtml(reportFilters.dateFrom || '')}" />
            <span class="text-muted" style="font-size:12px;">to</span>
            <input type="date" id="report-date-to" class="input" title="Period End Date" value="${escapeHtml(reportFilters.dateTo || '')}" />
            <button type="button" class="btn btn-sm btn-secondary" data-action="report-preset-all">All Time</button>
            <button type="button" class="btn btn-sm btn-secondary" data-action="report-preset-month">This Month</button>
            <button type="button" class="btn btn-sm btn-secondary" data-action="report-preset-30d">Last 30d</button>
            <select id="report-category-filter" class="select" style="max-width:200px;">
              <option value="">All Categories</option>
              ${catOptions}
            </select>
            <label class="checkbox-inline">
              <input type="checkbox" id="report-include-archived" ${reportFilters.includeArchived ? 'checked' : ''} />
              Include Archived
            </label>
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-report-products-csv">Export Products CSV</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-report-categories-csv">Export Categories CSV</button>
          </div>
        </div>
        <div class="card-body" style="padding:12px 20px;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;align-items:center;font-size:12.5px;">
            <span><strong>Period:</strong> <span class="mono">${escapeHtml(rangeDesc)}</span> · ${t.txCountInPeriod} transactions in period</span>
            <span class="text-muted">Active: <strong class="mono">${escapeHtml(formatCurrency(t.activeEndingSnapshotValue, cur))}</strong> · Archived: <strong class="mono">${escapeHtml(formatCurrency(t.archivedEndingSnapshotValue, cur))}</strong> · Reconciled Ledger Total: <strong class="mono">${escapeHtml(formatCurrency(t.endingSnapshotValue, cur))}</strong></span>
          </div>
        </div>
      </div>

      <!-- Valuation Comparison KPIs -->
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Historical Snapshot Value</span>
            <div class="kpi-icon kpi-icon-emerald">Σ</div>
          </div>
          <div class="kpi-value">${escapeHtml(formatCurrency(t.endingSnapshotValue, cur))}</div>
          <div class="kpi-meta">Exact ledger sum: Σ (delta × tx.unitCost)</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Moving Weighted-Avg Value</span>
            <div class="kpi-icon kpi-icon-blue">≈</div>
          </div>
          <div class="kpi-value">${escapeHtml(formatCurrency(t.endingWeightedAvgValue, cur))}</div>
          <div class="kpi-meta">Chronological moving average through end date</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Current Saved Cost Value</span>
            <div class="kpi-icon kpi-icon-purple">×</div>
          </div>
          <div class="kpi-value">${escapeHtml(formatCurrency(t.endingCurrentCostValue, cur))}</div>
          <div class="kpi-meta">Ending qty × live product.unitCost (${escapeHtml(cur)})</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Variance (Snapshot − Current)</span>
            <div class="kpi-icon ${t.varianceSnapshotVsCurrent !== 0 ? 'kpi-icon-amber' : 'kpi-icon-emerald'}">Δ</div>
          </div>
          <div class="kpi-value ${t.varianceSnapshotVsCurrent < 0 ? 'text-danger' : t.varianceSnapshotVsCurrent > 0 ? 'text-success' : ''}">${t.varianceSnapshotVsCurrent > 0 ? '+' : ''}${escapeHtml(formatCurrency(t.varianceSnapshotVsCurrent, cur))}</div>
          <div class="kpi-meta">WAC vs Current: ${t.varianceWacVsCurrent > 0 ? '+' : ''}${escapeHtml(formatCurrency(t.varianceWacVsCurrent, cur))}</div>
        </div>
      </div>

      <!-- Per-Unit Reconciliation Strip -->
      <div class="card" style="margin-bottom:18px;">
        <div class="card-header">
          <div>
            <h2 class="card-title">Per-Unit Movement Reconciliation</h2>
            <p class="card-subtitle">Grouped separately by unit so incompatible units (PCS, KG, MTR, etc.) are never mixed</p>
          </div>
        </div>
        <div class="card-body">
          <div class="unit-chips-row">${unitChipsHtml}</div>
        </div>
      </div>

      <!-- Report View Tabs -->
      <div class="report-tabs" role="tablist">
        <button type="button" class="report-tab ${activeTab === 'products' ? 'active' : ''}" data-action="report-tab-products" role="tab" aria-selected="${activeTab === 'products'}">Product Movement &amp; Valuation (${report.productRows.length})</button>
        <button type="button" class="report-tab ${activeTab === 'categories' ? 'active' : ''}" data-action="report-tab-categories" role="tab" aria-selected="${activeTab === 'categories'}">Historical Snapshot Categories (${report.categoryRows.length})</button>
      </div>

      ${
        activeTab === 'products'
          ? `<div class="card">
              <div class="card-header">
                <div>
                  <h2 class="card-title">Product Movement &amp; Cost Valuation Comparison</h2>
                  <p class="card-subtitle">Ending Qty = Beginning + IN − OUT + Reversal Net · Filtered by current product category when category filter is set</p>
                </div>
              </div>
              <div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Unit</th>
                      <th class="num">Beginning</th>
                      <th class="num">IN</th>
                      <th class="num">OUT</th>
                      <th class="num">Rev Net</th>
                      <th class="num">Ending</th>
                      <th class="num">Snapshot Val</th>
                      <th class="num">Weighted Avg</th>
                      <th class="num">Current Cost Val</th>
                      <th class="num">Var (Snap−Cur)</th>
                      <th class="num">Tx</th>
                    </tr>
                  </thead>
                  <tbody>${productRowsHtml}</tbody>
                </table>
              </div>
            </div>`
          : `<div class="card">
              <div class="card-header">
                <div>
                  <h2 class="card-title">Historical Snapshot Category Report</h2>
                  <p class="card-subtitle">Grouped strictly by immutable transaction <code>categoryId</code> snapshot — immune to later product recategorization · Total Ending Snapshot Value: <strong class="mono">${escapeHtml(formatCurrency(catEndingTotal, cur))}</strong></p>
                </div>
              </div>
              <div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Historical Category Snapshot</th>
                      <th class="num">Tx</th>
                      <th>Qty Movement (By Unit)</th>
                      <th class="num">Beg Value</th>
                      <th class="num">IN Value</th>
                      <th class="num">OUT Value</th>
                      <th class="num">Rev Net Val</th>
                      <th class="num">Ending Val</th>
                    </tr>
                  </thead>
                  <tbody>${categoryRowsHtml}</tbody>
                </table>
              </div>
            </div>`
      }

      <div class="info-callout callout-info" style="margin-top:16px;">
        <strong>Valuation note:</strong> <em>Historical Snapshot Value</em> sums <code>delta × tx.unitCost</code> directly from immutable ledger entries. <em>Moving Weighted-Average</em> tracks average batch cost chronologically (reversals of inflows remove the reversed batch's snapshot cost). <em>Current Saved Cost</em> multiplies Ending Qty by today's saved <code>product.unitCost</code>.
      </div>
    `;
  }

  function renderSettings(container, state, metrics) {
    const stats = NS.storage.getStorageStats();
    const curOptions = NS.storage.ALLOWED_CURRENCIES.map(
      (c) => `<option value="${c}" ${state.currency === c ? 'selected' : ''}>${c} — ${escapeHtml(CURRENCY_META[c].name)}</option>`
    ).join('');

    container.innerHTML = `
      <div class="settings-grid">
        <!-- Backup & Restore -->
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">JSON Backup &amp; Restore</h2>
              <p class="card-subtitle">Recommended before clearing browser data or restoring snapshots</p>
            </div>
          </div>
          <div class="card-body">
            <div class="info-callout callout-info">
              All data is stored offline in your browser (<code>${NS.storage.STORAGE_KEY}</code>). Always download a JSON backup before restoring or clearing site data.
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
              <button type="button" class="btn btn-primary" data-action="export-backup-json">Download JSON Backup</button>
              <button type="button" class="btn btn-secondary" data-action="trigger-restore-json">Restore from JSON…</button>
            </div>
            <div class="info-kv">
              <span class="text-muted">Last Backup Export</span>
              <span class="mono" style="font-weight:600;">${escapeHtml(formatRelativeDate(state.lastBackupAt))}</span>
            </div>
            <div class="info-kv">
              <span class="text-muted">Last Saved</span>
              <span class="mono">${escapeHtml(formatRelativeDate(state.updatedAt))}</span>
            </div>
          </div>
        </div>

        <!-- CSV Exports -->
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">CSV Reports (Excel-Safe)</h2>
              <p class="card-subtitle">Formula-injection protection enabled (=, +, -, @, tab, CR)</p>
            </div>
          </div>
          <div class="card-body">
            <div class="info-callout callout-amber">
              Text cells starting with <code>=</code>, <code>+</code>, <code>-</code>, <code>@</code>, tab, or CR are prefixed with <code>'</code> and RFC-4180 quoted. Numeric columns remain sum-friendly.
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:10px;">
              <button type="button" class="btn btn-primary" data-view-jump="reports">Open Reports View</button>
              <button type="button" class="btn btn-secondary" data-action="export-summary-csv">Export Stock Summary CSV</button>
              <button type="button" class="btn btn-secondary" data-action="export-ledger-csv-all">Export Full Ledger CSV</button>
            </div>
          </div>
        </div>

        <!-- Display Preferences -->
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Display Currency</h2>
              <p class="card-subtitle">Symbol-only switcher (stored amounts never change)</p>
            </div>
          </div>
          <div class="card-body">
            <div class="form-group">
              <label for="settings-currency-select" class="form-label">Active Display Currency</label>
              <select id="settings-currency-select" class="select">${curOptions}</select>
              <p class="form-hint">Switching PKR → USD updates the displayed symbol only; no exchange rate conversion is applied.</p>
            </div>
          </div>
        </div>

        <!-- Storage Diagnostics & Safe Data Reset -->
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Storage Health &amp; Reset</h2>
              <p class="card-subtitle">Schema V${state.schemaVersion} · Single-user offline mode</p>
            </div>
          </div>
          <div class="card-body">
            <div class="info-kv"><span class="text-muted">Categories</span><span class="mono">${state.categories.length}</span></div>
            <div class="info-kv"><span class="text-muted">Products (Active / Archived)</span><span class="mono">${metrics.activeProductsCount} / ${metrics.archivedProductsCount}</span></div>
            <div class="info-kv"><span class="text-muted">Ledger Transactions</span><span class="mono">${state.transactions.length}</span></div>
            <div class="info-kv"><span class="text-muted">Storage Usage</span><span class="mono">${stats.kb} KB / ${stats.quotaMb} MB (${stats.percent}%)</span></div>
            <div class="info-kv">
              <span class="text-muted">Quarantined Corrupt Backup</span>
              <span>${stats.hasQuarantine ? '<button type="button" class="btn btn-sm btn-secondary" data-action="download-quarantine">Download</button> <button type="button" class="btn btn-sm btn-ghost" data-action="clear-quarantine">Clear</button>' : '<span class="text-muted">None</span>'}</span>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:16px;padding-top:14px;border-top:1px solid var(--border-color);">
              <button type="button" class="btn btn-secondary btn-sm" data-action="recompute-verify">Verify Ledger Integrity</button>
              <button type="button" class="btn btn-amber-soft btn-sm" data-action="reset-demo-data">Reset to Demo Data</button>
              <button type="button" class="btn btn-danger-soft btn-sm" data-action="clear-all-data">Clear All Data</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /* ======================================================================
     Modal & Toast Helpers
     ====================================================================== */
  let activeModalCloseCb = null;

  function openModal({ title, subtitle, bodyHtml, footerHtml, size, onClose }) {
    const overlay = document.getElementById('modal-overlay');
    const dialog = document.getElementById('modal-dialog');
    const titleEl = document.getElementById('modal-title');
    const subEl = document.getElementById('modal-subtitle');
    const bodyEl = document.getElementById('modal-body');
    const footerEl = document.getElementById('modal-footer');

    titleEl.textContent = title || '';
    if (subtitle) {
      subEl.textContent = subtitle;
      subEl.classList.remove('hidden');
    } else {
      subEl.textContent = '';
      subEl.classList.add('hidden');
    }
    bodyEl.innerHTML = bodyHtml || '';
    footerEl.innerHTML = footerHtml || '';
    dialog.className = `modal-dialog ${size === 'sm' ? 'modal-sm' : ''}`;
    overlay.classList.remove('hidden');
    activeModalCloseCb = typeof onClose === 'function' ? onClose : null;

    // Focus first interactive field inside modal body
    setTimeout(() => {
      const firstInput = bodyEl.querySelector('input, select, textarea');
      if (firstInput) firstInput.focus();
    }, 30);
  }

  function closeModal() {
    const overlay = document.getElementById('modal-overlay');
    overlay.classList.add('hidden');
    if (activeModalCloseCb) {
      const cb = activeModalCloseCb;
      activeModalCloseCb = null;
      cb();
    }
  }

  function setModalError(message) {
    const errEl = document.getElementById('modal-form-error');
    if (!errEl) return;
    if (message) {
      errEl.textContent = message;
      errEl.classList.remove('hidden');
    } else {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
  }

  function showToast(message, type) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type === 'error' ? 'toast-error' : type === 'warning' ? 'toast-warning' : ''}`;
    const span = document.createElement('span');
    span.textContent = message;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-ghost';
    btn.style.cssText = 'border:none;color:#cbd5e1;cursor:pointer;padding:0 2px;font-size:16px;';
    btn.textContent = '×';
    btn.onclick = () => toast.remove();
    toast.append(span, btn);
    container.appendChild(toast);
    setTimeout(() => toast.remove(), type === 'error' ? 6000 : 3800);
  }

  function renderCorruptionBanner(errors, options) {
    const banner = document.getElementById('corruption-banner');
    const details = document.getElementById('corruption-banner-details');
    if (!banner || !details) return;
    const opts = options || {};
    const list = Array.isArray(errors) && errors.length > 0 ? errors : ['Unknown error.'];
    const shown = list.slice(0, 3);
    const extra = list.length - shown.length;
    const summary = shown.join(' ') + (extra > 0 ? ` (+${extra} more issue${extra === 1 ? '' : 's'}).` : '');
    const quarantineMsg = opts.quarantinePreservedOlder
      ? `<strong>Older backup preserved:</strong> <code>${NS.storage.QUARANTINE_KEY}</code> already held an earlier payload, so it was not overwritten. Use <strong>Download Corrupt Data</strong> to save the current payload.`
      : `Raw payload is quarantined under <code>${NS.storage.QUARANTINE_KEY}</code>.`;
    details.innerHTML = `Your saved data could not be loaded safely (${escapeHtml(summary)}). <strong>No data was overwritten.</strong> ${quarantineMsg}`;
    banner.classList.remove('hidden');
  }

  function hideCorruptionBanner() {
    const banner = document.getElementById('corruption-banner');
    if (banner) banner.classList.add('hidden');
  }

  NS.ui = {
    CURRENCY_META,
    escapeHtml,
    formatCurrency,
    setPageHeader,
    updateSidebarStats,
    renderDashboard,
    renderProducts,
    renderCategories,
    renderLedger,
    renderReports,
    renderSettings,
    openModal,
    closeModal,
    setModalError,
    showToast,
    renderCorruptionBanner,
    hideCorruptionBanner,
  };
})(window);
