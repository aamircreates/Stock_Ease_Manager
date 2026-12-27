/**
 * StockEase Manager — State Orchestration, Seed Data & Event Bindings
 * Coordinates storage, ledger engine, CSV exports, UI rendering, and all CRUD flows.
 */
(function (root) {
  'use strict';

  const NS = (root.StockEase = root.StockEase || {});

  const PRESET_UNITS = ['PCS', 'KG', 'MTR', 'LTR', 'BOX', 'SET', 'ROLL', 'PACK'];

  let state = null;
  let currentView = 'dashboard';
  let isCorruptMode = false;
  let corruptRawPayload = '';
  let corruptErrors = [];
  let corruptQuarantineHasOlder = false;

  const productFilters = {
    search: '',
    categoryId: '',
    status: 'active',
  };

  const ledgerFilters = {
    search: '',
    productId: '',
    categoryId: '',
    type: '',
    dateFrom: '',
    dateTo: '',
  };

  const reportFilters = {
    dateFrom: '',
    dateTo: '',
    categoryId: '',
    includeArchived: true,
    tab: 'products',
  };

  /**
   * Builds a general-purpose fictional demo dataset using local dates (TC-14).
   */
  function offsetLocalDate(daysOffset) {
    const d = new Date();
    d.setDate(d.getDate() + daysOffset);
    return NS.storage.getLocalDateString(d);
  }

  function createSeedState() {
    const now = new Date().toISOString();
    const categories = [
      { id: 'cat_elec', name: 'Electronics & Peripherals', description: 'Cables, accessories, and office tech', createdAt: now, updatedAt: now },
      { id: 'cat_office', name: 'Office Supplies', description: 'Paper, stationery, and desk consumables', createdAt: now, updatedAt: now },
      { id: 'cat_pack', name: 'Packaging Materials', description: 'Cartons, tape, and shipping supplies', createdAt: now, updatedAt: now },
      { id: 'cat_mat', name: 'Raw Materials', description: 'General-purpose rolls and bulk stock (adaptable to fabric)', createdAt: now, updatedAt: now },
    ];
    const catById = new Map(categories.map((c) => [c.id, c]));

    const products = [
      { id: 'prd_01', sku: 'GEN-001', name: 'USB-C Hub 7-in-1', categoryId: 'cat_elec', unit: 'PCS', unitCost: 3500, reorderLevel: 10, notes: 'Aluminum adapter', isArchived: false, createdAt: now, updatedAt: now },
      { id: 'prd_02', sku: 'GEN-002', name: 'Wireless Optical Mouse', categoryId: 'cat_elec', unit: 'PCS', unitCost: 1200, reorderLevel: 15, notes: '2.4GHz silent click', isArchived: false, createdAt: now, updatedAt: now },
      { id: 'prd_03', sku: 'OFF-101', name: 'A4 Copier Paper (80 GSM)', categoryId: 'cat_office', unit: 'BOX', unitCost: 4800, reorderLevel: 8, notes: '5 reams per box', isArchived: false, createdAt: now, updatedAt: now },
      { id: 'prd_04', sku: 'OFF-102', name: 'Permanent Marker Pack', categoryId: 'cat_office', unit: 'PACK', unitCost: 650, reorderLevel: 12, notes: 'Assorted 12-pack', isArchived: false, createdAt: now, updatedAt: now },
      { id: 'prd_05', sku: 'PKG-201', name: 'Corrugated Shipping Box (M)', categoryId: 'cat_pack', unit: 'PCS', unitCost: 180, reorderLevel: 50, notes: 'Medium 5-ply carton', isArchived: false, createdAt: now, updatedAt: now },
      { id: 'prd_06', sku: 'PKG-202', name: 'Industrial Stretch Film', categoryId: 'cat_pack', unit: 'KG', unitCost: 850, reorderLevel: 10, notes: 'Clear pallet wrap', isArchived: false, createdAt: now, updatedAt: now },
      { id: 'prd_07', sku: 'RAW-301', name: 'Canvas Utility Roll (60")', categoryId: 'cat_mat', unit: 'MTR', unitCost: 420, reorderLevel: 25, notes: 'General heavy-duty roll', isArchived: false, createdAt: now, updatedAt: now },
      { id: 'prd_08', sku: 'RAW-302', name: 'Acrylic Coating Liquid', categoryId: 'cat_mat', unit: 'LTR', unitCost: 950, reorderLevel: 5, notes: 'Demo out-of-stock item', isArchived: false, createdAt: now, updatedAt: now },
    ];
    const prodById = new Map(products.map((p) => [p.id, p]));

    let seq = 1;
    const txs = [];
    const pushTx = (type, daysOffset, productId, quantity, unitCost, referenceNo, notes) => {
      const p = prodById.get(productId);
      const c = catById.get(p.categoryId);
      txs.push(
        NS.ledger.buildTransaction({
          type,
          date: offsetLocalDate(daysOffset),
          product: p,
          category: c,
          quantity,
          unitCost: unitCost !== undefined ? unitCost : p.unitCost,
          seq: seq++,
          referenceNo,
          notes,
        })
      );
    };

    pushTx('OPENING_STOCK', -14, 'prd_01', 25, 3200, 'INIT-01', 'Initial opening inventory');
    pushTx('STOCK_IN', -6, 'prd_01', 10, 3500, 'PO-1042', 'Restock shipment');
    pushTx('STOCK_OUT', -2, 'prd_01', 8, 3500, 'SO-2011', 'Client dispatch');

    pushTx('OPENING_STOCK', -14, 'prd_02', 40, 1200, 'INIT-02', 'Opening balance');
    pushTx('STOCK_OUT', -5, 'prd_02', 28, 1200, 'SO-2004', 'Retail order batch'); // leaves 12 (low stock!)

    pushTx('OPENING_STOCK', -12, 'prd_03', 18, 4800, 'INIT-03', 'Opening stock');
    pushTx('STOCK_OUT', -3, 'prd_03', 4, 4800, 'SO-2009', 'Internal office draw');

    pushTx('OPENING_STOCK', -12, 'prd_04', 20, 650, 'INIT-04', 'Opening stock');
    pushTx('STOCK_IN', -4, 'prd_04', 15, 650, 'PO-1048', 'Stationery replenishment');

    pushTx('OPENING_STOCK', -10, 'prd_05', 180, 180, 'INIT-05', 'Warehouse cartons');
    pushTx('STOCK_OUT', -1, 'prd_05', 35, 180, 'SO-2015', 'Fulfillment batch');

    pushTx('OPENING_STOCK', -10, 'prd_06', 35.5, 850, 'INIT-06', 'Weighed film stock');
    pushTx('STOCK_OUT', -2, 'prd_06', 12.25, 850, 'SO-2012', 'Packing line usage'); // leaves 23.250 KG

    pushTx('OPENING_STOCK', -9, 'prd_07', 65.75, 400, 'INIT-07', 'Roll stock count');
    pushTx('STOCK_IN', -3, 'prd_07', 18.5, 420, 'PO-1051', 'New batch received');
    pushTx('STOCK_OUT', -1, 'prd_07', 62.25, 420, 'SO-2018', 'Sample yardage cut'); // leaves 22.000 MTR (low stock!)

    // Demo reversed entry example (shows immutable audit trail cleanly)
    pushTx('OPENING_STOCK', -8, 'prd_08', 6, 950, 'INIT-08', 'Initial drum');
    pushTx('STOCK_OUT', -4, 'prd_08', 6, 950, 'SO-2006', 'Issued in full'); // leaves 0.000 (out of stock!)

    const seedState = {
      schemaVersion: NS.storage.SCHEMA_VERSION,
      currency: 'PKR',
      seedInitialized: true,
      lastBackupAt: null,
      updatedAt: now,
      nextSeq: seq,
      categories,
      products,
      transactions: txs,
    };

    // Add 1 sample duplicate entry + its linked reversal for clear audit trail demo
    const dupEntry = NS.ledger.buildTransaction({
      type: 'STOCK_IN',
      date: offsetLocalDate(-5),
      product: prodById.get('prd_02'),
      category: catById.get('cat_elec'),
      quantity: 5,
      unitCost: 1200,
      seq: seedState.nextSeq++,
      referenceNo: 'PO-1044-DUP',
      notes: 'Entered twice by mistake',
    });
    seedState.transactions.push(dupEntry);
    const revResult = NS.ledger.createReversal(seedState, dupEntry.id, 'Duplicate PO entry');
    if (revResult.ok) {
      seedState.transactions.push(revResult.transaction);
      seedState.nextSeq += 1;
    }

    return seedState;
  }

  /* ======================================================================
     Persistence & Rendering Helpers
     ====================================================================== */
  function persistOrToast(nextState) {
    if (isCorruptMode) {
      NS.ui.showToast('Writes are locked while LocalStorage is in corrupt recovery mode. Restore a backup or reset first.', 'warning');
      return false;
    }
    const res = NS.storage.saveState(nextState);
    if (!res.ok) {
      NS.ui.showToast(res.error, 'error');
      return false;
    }
    state = res.state;
    return true;
  }

  function getFilteredLedgerTransactions() {
    const q = (ledgerFilters.search || '').trim().toLowerCase();
    return state.transactions
      .filter((tx) => {
        if (ledgerFilters.productId && tx.productId !== ledgerFilters.productId) return false;
        if (ledgerFilters.categoryId && tx.categoryId !== ledgerFilters.categoryId) return false;
        if (ledgerFilters.type && tx.type !== ledgerFilters.type) return false;
        if (ledgerFilters.dateFrom && tx.date < ledgerFilters.dateFrom) return false;
        if (ledgerFilters.dateTo && tx.date > ledgerFilters.dateTo) return false;
        if (q) {
          const hay = [
            tx.id,
            tx.sku,
            tx.productName,
            tx.categoryName,
            tx.referenceNo,
            tx.notes,
            tx.reason,
          ]
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        }
        return true;
      })
      .sort(NS.ledger.compareNewestFirst);
  }

  function renderApp() {
    if (!state) return;

    const metrics = NS.ledger.computeMetrics(state);
    NS.ui.setPageHeader(currentView);
    NS.ui.updateSidebarStats(state, metrics);

    const curSelect = document.getElementById('currency-select');
    if (curSelect) curSelect.value = state.currency;

    // Update nav active states & view visibility
    document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === currentView);
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== `view-${currentView}`);
    });

    if (currentView === 'dashboard') {
      NS.ui.renderDashboard(document.getElementById('view-dashboard'), state, metrics);
    } else if (currentView === 'products') {
      NS.ui.renderProducts(document.getElementById('view-products'), state, metrics, productFilters);
      bindProductsFilters();
    } else if (currentView === 'categories') {
      NS.ui.renderCategories(document.getElementById('view-categories'), state, metrics);
    } else if (currentView === 'ledger') {
      NS.ui.renderLedger(
        document.getElementById('view-ledger'),
        state,
        metrics,
        ledgerFilters,
        getFilteredLedgerTransactions
      );
      bindLedgerFilters();
    } else if (currentView === 'reports') {
      const report = NS.ledger.computePeriodReport(state, reportFilters);
      NS.ui.renderReports(document.getElementById('view-reports'), state, metrics, reportFilters, report);
      bindReportsFilters();
    } else if (currentView === 'settings') {
      NS.ui.renderSettings(document.getElementById('view-settings'), state, metrics);
      const setCur = document.getElementById('settings-currency-select');
      if (setCur) {
        setCur.onchange = (e) => changeCurrency(e.target.value);
      }
    }
  }

  function navigateTo(view) {
    currentView = view;
    closeMobileSidebar();
    renderApp();
  }

  function changeCurrency(newCurrency) {
    if (!NS.storage.ALLOWED_CURRENCIES.includes(newCurrency)) return;
    if (isCorruptMode) {
      NS.ui.showToast('Cannot change settings while storage is corrupted.', 'warning');
      return;
    }
    const next = { ...state, currency: newCurrency };
    if (persistOrToast(next)) {
      renderApp();
      NS.ui.showToast(`Display currency switched to ${newCurrency} (symbol only — stored values unchanged).`);
    }
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    NS.storage.saveTheme(next);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const moon = document.getElementById('theme-icon-moon');
    const sun = document.getElementById('theme-icon-sun');
    if (moon && sun) {
      moon.classList.toggle('hidden', theme === 'dark');
      sun.classList.toggle('hidden', theme !== 'dark');
    }
  }

  function closeMobileSidebar() {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebar-backdrop').classList.add('hidden');
  }

  /* ======================================================================
     Filter Bindings (preserve cursor focus cleanly on search inputs)
     ====================================================================== */
  function bindProductsFilters() {
    const searchEl = document.getElementById('products-search');
    const catEl = document.getElementById('products-category-filter');
    const stEl = document.getElementById('products-status-filter');

    if (searchEl) {
      searchEl.oninput = (e) => {
        const pos = e.target.selectionStart;
        productFilters.search = e.target.value;
        renderApp();
        const fresh = document.getElementById('products-search');
        if (fresh) {
          fresh.focus();
          fresh.setSelectionRange(pos, pos);
        }
      };
    }
    if (catEl) {
      catEl.onchange = (e) => {
        productFilters.categoryId = e.target.value;
        renderApp();
      };
    }
    if (stEl) {
      stEl.onchange = (e) => {
        productFilters.status = e.target.value;
        renderApp();
      };
    }
  }

  function bindLedgerFilters() {
    const searchEl = document.getElementById('ledger-search');
    const prodEl = document.getElementById('ledger-product-filter');
    const catEl = document.getElementById('ledger-category-filter');
    const typeEl = document.getElementById('ledger-type-filter');
    const fromEl = document.getElementById('ledger-date-from');
    const toEl = document.getElementById('ledger-date-to');

    if (searchEl) {
      searchEl.oninput = (e) => {
        const pos = e.target.selectionStart;
        ledgerFilters.search = e.target.value;
        renderApp();
        const fresh = document.getElementById('ledger-search');
        if (fresh) {
          fresh.focus();
          fresh.setSelectionRange(pos, pos);
        }
      };
    }
    if (prodEl) prodEl.onchange = (e) => { ledgerFilters.productId = e.target.value; renderApp(); };
    if (catEl) catEl.onchange = (e) => { ledgerFilters.categoryId = e.target.value; renderApp(); };
    if (typeEl) typeEl.onchange = (e) => { ledgerFilters.type = e.target.value; renderApp(); };
    if (fromEl) fromEl.onchange = (e) => { ledgerFilters.dateFrom = e.target.value; renderApp(); };
    if (toEl) toEl.onchange = (e) => { ledgerFilters.dateTo = e.target.value; renderApp(); };
  }

  function bindReportsFilters() {
    const fromEl = document.getElementById('report-date-from');
    const toEl = document.getElementById('report-date-to');
    const catEl = document.getElementById('report-category-filter');
    const archEl = document.getElementById('report-include-archived');

    if (fromEl) fromEl.onchange = (e) => { reportFilters.dateFrom = e.target.value; renderApp(); };
    if (toEl) toEl.onchange = (e) => { reportFilters.dateTo = e.target.value; renderApp(); };
    if (catEl) catEl.onchange = (e) => { reportFilters.categoryId = e.target.value; renderApp(); };
    if (archEl) archEl.onchange = (e) => { reportFilters.includeArchived = Boolean(e.target.checked); renderApp(); };
  }

  /* ======================================================================
     Product CRUD Modals (TC-01, TC-09, TC-10, TC-11)
     ====================================================================== */
  function openProductModal(productId) {
    if (state.categories.length === 0) {
      NS.ui.showToast('Create at least one category before adding a product.', 'warning');
      openCategoryModal(null);
      return;
    }

    const editing = productId ? state.products.find((p) => p.id === productId) : null;
    const txCount = editing ? state.transactions.filter((t) => t.productId === editing.id).length : 0;
    const unitLocked = Boolean(editing && txCount > 0);
    const today = NS.storage.getLocalDateString();

    const catOptions = state.categories
      .map(
        (c) =>
          `<option value="${NS.ui.escapeHtml(c.id)}" ${editing && editing.categoryId === c.id ? 'selected' : ''}>${NS.ui.escapeHtml(c.name)}</option>`
      )
      .join('');

    const currentUnit = editing ? editing.unit : 'PCS';
    const units = PRESET_UNITS.includes(currentUnit) ? PRESET_UNITS : [...PRESET_UNITS, currentUnit];
    const unitOptions = units
      .map((u) => `<option value="${NS.ui.escapeHtml(u)}" ${currentUnit === u ? 'selected' : ''}>${NS.ui.escapeHtml(u)}</option>`)
      .join('');

    NS.ui.openModal({
      title: editing ? 'Edit Product' : 'Add New Product',
      subtitle: editing
        ? `SKU updates and cost changes never mutate existing ledger snapshots (${txCount} entries).`
        : 'Optional opening stock creates an immutable OPENING_STOCK ledger entry.',
      bodyHtml: `
        <div id="modal-form-error" class="form-error hidden"></div>
        <form id="product-form" class="form-grid" novalidate>
          <div class="form-group">
            <label for="prd-name" class="form-label">Product Name<span class="req">*</span></label>
            <input id="prd-name" class="input" required maxlength="120" value="${editing ? NS.ui.escapeHtml(editing.name) : ''}" placeholder="e.g., Wireless Mouse" />
          </div>
          <div class="form-group">
            <label for="prd-sku" class="form-label">SKU<span class="req">*</span></label>
            <input id="prd-sku" class="input mono" required maxlength="60" value="${editing ? NS.ui.escapeHtml(editing.sku) : ''}" placeholder="e.g., GEN-003" />
            <span class="form-hint">Must be unique (case-insensitive, incl. archived).</span>
          </div>
          <div class="form-group">
            <label for="prd-category" class="form-label">Category<span class="req">*</span></label>
            <select id="prd-category" class="select" required>${catOptions}</select>
          </div>
          <div class="form-group">
            <label for="prd-unit" class="form-label">Unit of Measure<span class="req">*</span></label>
            <select id="prd-unit" class="select" ${unitLocked ? 'disabled' : ''}>${unitOptions}</select>
            ${unitLocked ? '<span class="form-hint">Locked because ledger entries exist.</span>' : ''}
          </div>
          <div class="form-group">
            <label for="prd-cost" class="form-label">Unit Cost (${NS.ui.escapeHtml(state.currency)})<span class="req">*</span></label>
            <input id="prd-cost" class="input mono" type="text" inputmode="decimal" required value="${editing ? editing.unitCost.toFixed(2) : ''}" placeholder="e.g., 200.00" />
          </div>
          <div class="form-group">
            <label for="prd-reorder" class="form-label">Low Stock Alert Level</label>
            <input id="prd-reorder" class="input mono" type="text" inputmode="decimal" value="${editing ? NS.ledger.formatQty(editing.reorderLevel || 0) : '0'}" placeholder="e.g., 10.000" />
          </div>
          ${
            !editing
              ? `
                <div class="form-group">
                  <label for="prd-opening" class="form-label">Opening Stock Qty (optional)</label>
                  <input id="prd-opening" class="input mono" type="text" inputmode="decimal" placeholder="e.g., 50 or 12.345" />
                  <span class="form-hint">Max 3 decimal places. Creates OPENING_STOCK.</span>
                </div>
                <div class="form-group">
                  <label for="prd-opening-date" class="form-label">Opening Stock Date</label>
                  <input id="prd-opening-date" class="input" type="date" value="${today}" />
                </div>
              `
              : ''
          }
          <div class="form-group full">
            <label for="prd-notes" class="form-label">Notes</label>
            <textarea id="prd-notes" class="textarea" rows="2" maxlength="300" placeholder="Optional product details…">${editing ? NS.ui.escapeHtml(editing.notes || '') : ''}</textarea>
          </div>
        </form>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" data-modal-cancel>Cancel</button>
        <button type="submit" form="product-form" class="btn btn-primary">${editing ? 'Save Changes' : 'Create Product'}</button>
      `,
    });

    document.getElementById('product-form').onsubmit = (e) => {
      e.preventDefault();
      NS.ui.setModalError('');

      const name = document.getElementById('prd-name').value.trim();
      const sku = document.getElementById('prd-sku').value.trim();
      const categoryId = document.getElementById('prd-category').value;
      const unit = unitLocked ? editing.unit : document.getElementById('prd-unit').value;
      const notes = document.getElementById('prd-notes').value.trim();

      if (!name) return NS.ui.setModalError('Product name is required.');
      if (!sku) return NS.ui.setModalError('SKU is required.');

      // Case-insensitive duplicate SKU check across ALL products (TC-10)
      const normSku = sku.toLowerCase();
      const dup = state.products.find(
        (p) => p.sku.trim().toLowerCase() === normSku && (!editing || p.id !== editing.id)
      );
      if (dup) {
        return NS.ui.setModalError(`Duplicate SKU: "${sku}" conflicts with existing product "${dup.name}" (${dup.sku}).`);
      }

      const costParsed = NS.ledger.parseUnitCost(document.getElementById('prd-cost').value);
      if (!costParsed.ok) return NS.ui.setModalError(costParsed.error);

      const reorderParsed = NS.ledger.parseNonNegativeQty(
        document.getElementById('prd-reorder').value,
        'Low stock alert level'
      );
      if (!reorderParsed.ok) return NS.ui.setModalError(reorderParsed.error);

      const now = new Date().toISOString();

      if (editing) {
        const updatedProducts = state.products.map((p) =>
          p.id === editing.id
            ? {
                ...p,
                name,
                sku,
                categoryId,
                unit,
                unitCost: costParsed.value,
                reorderLevel: reorderParsed.value,
                notes,
                updatedAt: now,
              }
            : p
        );
        if (persistOrToast({ ...state, products: updatedProducts })) {
          NS.ui.closeModal();
          renderApp();
          NS.ui.showToast(`Updated "${name}". Prior ledger snapshots remain intact.`);
        }
        return;
      }

      // Create flow with optional Opening Stock (TC-01)
      const openingRaw = document.getElementById('prd-opening').value;
      const openingParsed = NS.ledger.parseNonNegativeQty(openingRaw, 'Opening stock');
      if (!openingParsed.ok) return NS.ui.setModalError(openingParsed.error);

      const openingDate = document.getElementById('prd-opening-date').value;
      if (openingParsed.milli > 0 && !NS.storage.isValidLocalDate(openingDate)) {
        return NS.ui.setModalError('Enter a valid opening stock date (YYYY-MM-DD).');
      }

      const newProduct = {
        id: NS.storage.generateId('prd'),
        sku,
        name,
        categoryId,
        unit,
        unitCost: costParsed.value,
        reorderLevel: reorderParsed.value,
        notes,
        isArchived: false,
        createdAt: now,
        updatedAt: now,
      };

      const nextTransactions = [...state.transactions];
      let nextSeq = state.nextSeq;

      if (openingParsed.milli > 0) {
        const cat = state.categories.find((c) => c.id === categoryId);
        nextTransactions.push(
          NS.ledger.buildTransaction({
            type: 'OPENING_STOCK',
            date: openingDate,
            product: newProduct,
            category: cat,
            quantity: openingParsed.value,
            unitCost: costParsed.value,
            seq: nextSeq++,
            referenceNo: 'OPENING',
            notes: 'Initial opening stock',
          })
        );
      }

      const nextState = {
        ...state,
        nextSeq,
        products: [...state.products, newProduct],
        transactions: nextTransactions,
      };

      if (persistOrToast(nextState)) {
        NS.ui.closeModal();
        renderApp();
        NS.ui.showToast(
          openingParsed.milli > 0
            ? `Created "${name}" with opening stock ${NS.ledger.formatQty(openingParsed.value)} ${unit}.`
            : `Created "${name}".`
        );
      }
    };
  }

  function toggleArchiveProduct(productId) {
    const product = state.products.find((p) => p.id === productId);
    if (!product) return;
    const archiving = !product.isArchived;

    NS.ui.openModal({
      title: archiving ? 'Archive Product?' : 'Restore Archived Product?',
      size: 'sm',
      bodyHtml: archiving
        ? `<p>Archive <strong>${NS.ui.escapeHtml(product.name)}</strong> (<span class="mono">${NS.ui.escapeHtml(product.sku)}</span>)? It will be hidden from default active lists while all historical ledger entries remain preserved.</p>`
        : `<p>Restore <strong>${NS.ui.escapeHtml(product.name)}</strong> (<span class="mono">${NS.ui.escapeHtml(product.sku)}</span>) back to active inventory?</p>`,
      footerHtml: `
        <button type="button" class="btn btn-secondary" data-modal-cancel>Cancel</button>
        <button type="button" class="btn ${archiving ? 'btn-primary' : 'btn-primary'}" id="btn-confirm-archive">${archiving ? 'Archive Product' : 'Restore Product'}</button>
      `,
    });

    document.getElementById('btn-confirm-archive').onclick = () => {
      const updated = state.products.map((p) =>
        p.id === productId ? { ...p, isArchived: archiving, updatedAt: new Date().toISOString() } : p
      );
      if (persistOrToast({ ...state, products: updated })) {
        NS.ui.closeModal();
        renderApp();
        NS.ui.showToast(archiving ? `Archived "${product.name}".` : `Restored "${product.name}".`);
      }
    };
  }

  function deleteUnusedProduct(productId) {
    const product = state.products.find((p) => p.id === productId);
    if (!product) return;
    const txCount = state.transactions.filter((t) => t.productId === productId).length;
    if (txCount > 0) {
      NS.ui.showToast('Products with ledger history cannot be hard-deleted. Use Archive instead.', 'warning');
      return;
    }

    NS.ui.openModal({
      title: 'Delete Unused Product?',
      size: 'sm',
      bodyHtml: `<p>Permanently delete <strong>${NS.ui.escapeHtml(product.name)}</strong> (<span class="mono">${NS.ui.escapeHtml(product.sku)}</span>)? This product has 0 ledger transactions.</p>`,
      footerHtml: `
        <button type="button" class="btn btn-secondary" data-modal-cancel>Cancel</button>
        <button type="button" class="btn btn-danger" id="btn-confirm-delete-prd">Delete Permanently</button>
      `,
    });

    document.getElementById('btn-confirm-delete-prd').onclick = () => {
      const updated = state.products.filter((p) => p.id !== productId);
      if (persistOrToast({ ...state, products: updated })) {
        NS.ui.closeModal();
        renderApp();
        NS.ui.showToast(`Deleted unused product "${product.name}".`);
      }
    };
  }

  /* ======================================================================
     Category CRUD Modals (TC-12)
     ====================================================================== */
  function openCategoryModal(categoryId) {
    const editing = categoryId ? state.categories.find((c) => c.id === categoryId) : null;
    NS.ui.openModal({
      title: editing ? 'Edit Category' : 'Add Category',
      size: 'sm',
      bodyHtml: `
        <div id="modal-form-error" class="form-error hidden"></div>
        <form id="category-form" class="form-grid" novalidate>
          <div class="form-group full">
            <label for="cat-name" class="form-label">Category Name<span class="req">*</span></label>
            <input id="cat-name" class="input" required maxlength="80" value="${editing ? NS.ui.escapeHtml(editing.name) : ''}" placeholder="e.g., Fabrics & Textiles" />
          </div>
          <div class="form-group full">
            <label for="cat-desc" class="form-label">Description</label>
            <textarea id="cat-desc" class="textarea" rows="2" maxlength="200" placeholder="Optional description…">${editing ? NS.ui.escapeHtml(editing.description || '') : ''}</textarea>
          </div>
        </form>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" data-modal-cancel>Cancel</button>
        <button type="submit" form="category-form" class="btn btn-primary">${editing ? 'Save Changes' : 'Create Category'}</button>
      `,
    });

    document.getElementById('category-form').onsubmit = (e) => {
      e.preventDefault();
      NS.ui.setModalError('');
      const name = document.getElementById('cat-name').value.trim();
      const description = document.getElementById('cat-desc').value.trim();
      if (!name) return NS.ui.setModalError('Category name is required.');

      const dup = state.categories.find(
        (c) => c.name.trim().toLowerCase() === name.toLowerCase() && (!editing || c.id !== editing.id)
      );
      if (dup) return NS.ui.setModalError(`A category named "${dup.name}" already exists.`);

      const now = new Date().toISOString();
      const nextCats = editing
        ? state.categories.map((c) => (c.id === editing.id ? { ...c, name, description, updatedAt: now } : c))
        : [...state.categories, { id: NS.storage.generateId('cat'), name, description, createdAt: now, updatedAt: now }];

      if (persistOrToast({ ...state, categories: nextCats })) {
        NS.ui.closeModal();
        renderApp();
        NS.ui.showToast(editing ? `Updated category "${name}".` : `Created category "${name}".`);
      }
    };
  }

  function deleteCategory(categoryId) {
    const cat = state.categories.find((c) => c.id === categoryId);
    if (!cat) return;

    // Guard counts BOTH active and archived products (approved default #1)
    const assigned = state.products.filter((p) => p.categoryId === categoryId);
    if (assigned.length > 0) {
      const activeCount = assigned.filter((p) => !p.isArchived).length;
      const archCount = assigned.length - activeCount;
      NS.ui.openModal({
        title: 'Cannot Delete Category',
        size: 'sm',
        bodyHtml: `
          <div class="info-callout callout-danger">
            <strong>Category Guard:</strong> "${NS.ui.escapeHtml(cat.name)}" still has
            <strong>${assigned.length}</strong> assigned product(s) (${activeCount} active, ${archCount} archived).
          </div>
          <p class="text-secondary" style="font-size:13px;">
            Reassign all active and archived products to another category before deleting this category.
          </p>`,
        footerHtml: `<button type="button" class="btn btn-primary" data-modal-cancel>Got It</button>`,
      });
      return;
    }

    NS.ui.openModal({
      title: 'Delete Category?',
      size: 'sm',
      bodyHtml: `<p>Delete empty category <strong>${NS.ui.escapeHtml(cat.name)}</strong>?</p>`,
      footerHtml: `
        <button type="button" class="btn btn-secondary" data-modal-cancel>Cancel</button>
        <button type="button" class="btn btn-danger" id="btn-confirm-del-cat">Delete Category</button>
      `,
    });

    document.getElementById('btn-confirm-del-cat').onclick = () => {
      const nextCats = state.categories.filter((c) => c.id !== categoryId);
      if (persistOrToast({ ...state, categories: nextCats })) {
        NS.ui.closeModal();
        renderApp();
        NS.ui.showToast(`Deleted category "${cat.name}".`);
      }
    };
  }

  /* ======================================================================
     Stock Transaction & Reversal Modals (TC-02, TC-03, TC-04, TC-06..09, TC-13, TC-14)
     ====================================================================== */
  function openStockMoveModal(defaultType, preselectedProductId) {
    const activeProducts = state.products
      .filter((p) => !p.isArchived)
      .sort((a, b) => a.name.localeCompare(b.name));

    if (activeProducts.length === 0) {
      NS.ui.showToast('Add an active product before recording stock movements.', 'warning');
      return;
    }

    const metrics = NS.ledger.computeMetrics(state);
    const initialType = defaultType === 'STOCK_OUT' ? 'STOCK_OUT' : 'STOCK_IN';
    const initialProd =
      activeProducts.find((p) => p.id === preselectedProductId) || activeProducts[0];
    const today = NS.storage.getLocalDateString();

    const prodOptions = activeProducts
      .map((p) => {
        const bal = NS.ledger.fromMilli(metrics.balanceMilliByProduct.get(p.id) || 0);
        return `<option value="${NS.ui.escapeHtml(p.id)}" ${p.id === initialProd.id ? 'selected' : ''}>${NS.ui.escapeHtml(p.name)} (${NS.ui.escapeHtml(p.sku)}) — ${NS.ledger.formatQty(bal)} ${NS.ui.escapeHtml(p.unit)}</option>`;
      })
      .join('');

    NS.ui.openModal({
      title: 'Record Stock Movement',
      subtitle: 'Chronological balance guard blocks overselling and invalid backdated entries.',
      bodyHtml: `
        <div id="modal-form-error" class="form-error hidden"></div>
        <form id="stock-move-form" class="form-grid" novalidate>
          <div class="form-group full">
            <label for="tx-product" class="form-label">Product<span class="req">*</span></label>
            <select id="tx-product" class="select" required>${prodOptions}</select>
          </div>
          <div class="form-group">
            <label for="tx-type" class="form-label">Movement Type<span class="req">*</span></label>
            <select id="tx-type" class="select" required>
              <option value="STOCK_IN" ${initialType === 'STOCK_IN' ? 'selected' : ''}>STOCK_IN (+ Add Stock)</option>
              <option value="STOCK_OUT" ${initialType === 'STOCK_OUT' ? 'selected' : ''}>STOCK_OUT (− Issue / Reduce)</option>
            </select>
          </div>
          <div class="form-group">
            <label for="tx-date" class="form-label">Transaction Date (Local)<span class="req">*</span></label>
            <input id="tx-date" class="input mono" type="date" required value="${today}" />
          </div>
          <div class="form-group">
            <label for="tx-qty" class="form-label">Quantity (<span id="tx-unit-label">${NS.ui.escapeHtml(initialProd.unit)}</span>)<span class="req">*</span></label>
            <input id="tx-qty" class="input mono" type="text" inputmode="decimal" required placeholder="e.g., 12.345" />
            <span class="form-hint">Positive only, max 3 decimal places.</span>
          </div>
          <div class="form-group">
            <label for="tx-cost" class="form-label">Unit Cost (${NS.ui.escapeHtml(state.currency)})</label>
            <input id="tx-cost" class="input mono" type="text" inputmode="decimal" value="${initialProd.unitCost.toFixed(2)}" />
            <span id="tx-cost-hint" class="form-hint">Optional override on STOCK_IN; uses saved cost on STOCK_OUT.</span>
          </div>
          <div class="form-group full">
            <label for="tx-ref" class="form-label">Reference No. (PO / Invoice / Slip)</label>
            <input id="tx-ref" class="input mono" maxlength="60" placeholder="Optional reference…" />
          </div>
          <div class="form-group full">
            <label for="tx-notes" class="form-label">Notes</label>
            <textarea id="tx-notes" class="textarea" rows="2" maxlength="300" placeholder="Optional notes…"></textarea>
          </div>
        </form>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" data-modal-cancel>Cancel</button>
        <button type="submit" form="stock-move-form" class="btn btn-primary">Record Entry</button>
      `,
    });

    const prodSel = document.getElementById('tx-product');
    const typeSel = document.getElementById('tx-type');
    const unitLbl = document.getElementById('tx-unit-label');
    const costInput = document.getElementById('tx-cost');
    const costHint = document.getElementById('tx-cost-hint');

    const syncProductAndType = () => {
      const p = state.products.find((x) => x.id === prodSel.value);
      if (!p) return;
      unitLbl.textContent = p.unit;
      costInput.value = p.unitCost.toFixed(2);
      if (typeSel.value === 'STOCK_OUT') {
        costInput.disabled = true;
        costHint.textContent = 'STOCK_OUT automatically snapshots the current saved unit cost.';
      } else {
        costInput.disabled = false;
        costHint.textContent = 'Defaults to saved cost. Override applies only to this ledger entry.';
      }
    };
    prodSel.onchange = syncProductAndType;
    typeSel.onchange = syncProductAndType;
    syncProductAndType();

    document.getElementById('stock-move-form').onsubmit = (e) => {
      e.preventDefault();
      NS.ui.setModalError('');

      const product = state.products.find((p) => p.id === prodSel.value);
      if (!product) return NS.ui.setModalError('Select a valid product.');
      if (product.isArchived) return NS.ui.setModalError('Cannot record new movements on an archived product.');

      const type = typeSel.value;
      const date = document.getElementById('tx-date').value;
      if (!NS.storage.isValidLocalDate(date)) {
        return NS.ui.setModalError('Enter a valid local date (YYYY-MM-DD).');
      }

      const qtyParsed = NS.ledger.parsePositiveQty(document.getElementById('tx-qty').value);
      if (!qtyParsed.ok) return NS.ui.setModalError(qtyParsed.error);

      let unitCost = product.unitCost;
      if (type === 'STOCK_IN') {
        const costParsed = NS.ledger.parseUnitCost(costInput.value);
        if (!costParsed.ok) return NS.ui.setModalError(costParsed.error);
        unitCost = costParsed.value;
      }

      const category = state.categories.find((c) => c.id === product.categoryId);
      const candidate = NS.ledger.buildTransaction({
        type,
        date,
        product,
        category,
        quantity: qtyParsed.value,
        unitCost,
        seq: state.nextSeq,
        referenceNo: document.getElementById('tx-ref').value,
        notes: document.getElementById('tx-notes').value,
      });

      // Chronological Stock Guard (TC-03, TC-04)
      const guard = NS.ledger.evaluateProductTimeline(product.id, state.transactions, candidate);
      if (!guard.ok) {
        return NS.ui.setModalError(guard.error);
      }

      const nextState = {
        ...state,
        nextSeq: state.nextSeq + 1,
        transactions: [...state.transactions, candidate],
      };

      if (persistOrToast(nextState)) {
        NS.ui.closeModal();
        renderApp();
        NS.ui.showToast(
          `${type === 'STOCK_IN' ? 'Added' : 'Issued'} ${NS.ledger.formatQty(qtyParsed.value)} ${product.unit} for "${product.name}".`
        );
      }
    };
  }

  function openReversalModal(txId) {
    const tx = state.transactions.find((t) => t.id === txId);
    if (!tx) return;
    if (tx.type === 'REVERSAL') {
      return NS.ui.showToast('A REVERSAL entry cannot be reversed.', 'warning');
    }
    const reversalMap = NS.ledger.buildReversalMap(state.transactions);
    if (reversalMap.has(tx.id)) {
      return NS.ui.showToast('This transaction has already been reversed.', 'warning');
    }

    const revProd = state.products.find((p) => p.id === tx.productId);
    const archivedNotice =
      revProd && revProd.isArchived
        ? `<div class="info-callout callout-danger" style="margin-bottom:10px;">
            <strong>Archived product:</strong> This entry belongs to an archived product. Reversing a <code>STOCK_OUT</code> will restore stock on that archived item (tracked separately from active KPIs).
          </div>`
        : '';

    NS.ui.openModal({
      title: 'Reverse Ledger Transaction',
      subtitle: 'Creates a linked REVERSAL entry on the original date; original record stays immutable.',
      size: 'sm',
      bodyHtml: `
        <div id="modal-form-error" class="form-error hidden"></div>
        ${archivedNotice}
        <div class="info-callout callout-amber">
          <strong>${NS.ui.escapeHtml(tx.type)}</strong> on <span class="mono">${NS.ui.escapeHtml(tx.date)}</span><br/>
          ${NS.ui.escapeHtml(tx.productName)} (<span class="mono">${NS.ui.escapeHtml(tx.sku)}</span>)<br/>
          Original delta: <strong class="mono">${NS.ledger.formatSignedQty(tx.delta)} ${NS.ui.escapeHtml(tx.unit)}</strong>
          → Reversal delta: <strong class="mono">${NS.ledger.formatSignedQty(-tx.delta)} ${NS.ui.escapeHtml(tx.unit)}</strong>
        </div>
        <form id="reversal-form" novalidate>
          <div class="form-group">
            <label for="rev-reason" class="form-label">Cancellation Reason<span class="req">*</span></label>
            <textarea id="rev-reason" class="textarea" rows="3" maxlength="300" required placeholder="Explain why this entry is being reversed…"></textarea>
          </div>
        </form>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" data-modal-cancel>Cancel</button>
        <button type="submit" form="reversal-form" class="btn btn-danger">Confirm Reversal</button>
      `,
    });

    document.getElementById('reversal-form').onsubmit = (e) => {
      e.preventDefault();
      NS.ui.setModalError('');
      const reason = document.getElementById('rev-reason').value;
      const result = NS.ledger.createReversal(state, tx.id, reason);
      if (!result.ok) {
        return NS.ui.setModalError(result.error);
      }

      const nextState = {
        ...state,
        nextSeq: state.nextSeq + 1,
        transactions: [...state.transactions, result.transaction],
      };

      if (persistOrToast(nextState)) {
        NS.ui.closeModal();
        renderApp();
        NS.ui.showToast(`Reversed ${tx.type} on ${tx.date} with linked audit entry.`);
      }
    };
  }

  /* ======================================================================
     Backup, Restore & Recovery (TC-16, TC-17)
     ====================================================================== */
  function exportBackupJson() {
    if (isCorruptMode) {
      return downloadCorruptPayload();
    }
    const payload = NS.storage.buildBackupPayload(state);
    const stamp = NS.storage.getLocalDateString();
    NS.storage.downloadTextFile(
      `stockease-backup-${stamp}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8;'
    );
    const nextState = { ...state, lastBackupAt: payload.exportedAt };
    if (persistOrToast(nextState)) {
      renderApp();
    }
    NS.ui.showToast('JSON backup downloaded successfully.');
  }

  function downloadCorruptPayload(preferStoredQuarantine) {
    const raw =
      !preferStoredQuarantine && isCorruptMode && corruptRawPayload
        ? corruptRawPayload
        : NS.storage.getQuarantineRaw() || corruptRawPayload || '';
    const stamp = NS.storage.getLocalDateString();
    NS.storage.downloadTextFile(`stockease-corrupt-backup-${stamp}.json`, raw, 'application/json;charset=utf-8;');
    NS.ui.showToast(
      !preferStoredQuarantine && isCorruptMode && corruptRawPayload
        ? 'Downloaded current corrupted storage payload.'
        : 'Downloaded quarantined corrupt payload.'
    );
  }

  function triggerRestoreFilePicker() {
    const input = document.getElementById('backup-file-input');
    if (input) {
      input.value = '';
      input.click();
    }
  }

  function handleBackupFileSelected(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = NS.storage.parseAndValidateBackup(String(reader.result || ''));
      if (!parsed.ok) {
        const shownErrors = parsed.errors.slice(0, 10);
        const remainingCount = parsed.errors.length - shownErrors.length;
        NS.ui.openModal({
          title: 'Backup Validation Failed',
          size: 'sm',
          bodyHtml: `
            <div class="info-callout callout-danger">
              Found <strong>${parsed.errors.length}</strong> validation issue${parsed.errors.length === 1 ? '' : 's'}. Existing data was not modified.
            </div>
            <ul style="padding-left:18px;font-size:12.5px;color:var(--text-secondary);">
              ${shownErrors.map((err) => `<li>${NS.ui.escapeHtml(err)}</li>`).join('')}
            </ul>
            ${
              remainingCount > 0
                ? `<p class="text-muted" style="font-size:12px;margin-top:8px;">…and ${remainingCount} more validation error${remainingCount === 1 ? '' : 's'} not shown.</p>`
                : ''
            }`,
          footerHtml: `<button type="button" class="btn btn-primary" data-modal-cancel>Close</button>`,
        });
        return;
      }

      const exportedDate = parsed.exportedAt ? new Date(parsed.exportedAt) : null;
      const exportedLabel =
        exportedDate && !Number.isNaN(exportedDate.getTime())
          ? exportedDate.toLocaleString()
          : null;

      NS.ui.openModal({
        title: 'Confirm Backup Restore',
        size: 'sm',
        bodyHtml: `
          <div class="info-callout callout-amber">
            <strong>Recommended:</strong> Export a backup of your current data before replacing it.
          </div>
          <p style="font-size:13px;margin-bottom:10px;">Validated snapshot ready to restore:</p>
          <div class="info-kv"><span class="text-muted">Categories</span><span class="mono">${parsed.state.categories.length}</span></div>
          <div class="info-kv"><span class="text-muted">Products</span><span class="mono">${parsed.state.products.length}</span></div>
          <div class="info-kv"><span class="text-muted">Transactions</span><span class="mono">${parsed.state.transactions.length}</span></div>
          <div class="info-kv"><span class="text-muted">Currency</span><span class="mono">${NS.ui.escapeHtml(parsed.state.currency)}</span></div>
          ${exportedLabel ? `<div class="info-kv"><span class="text-muted">Exported At</span><span class="mono">${NS.ui.escapeHtml(exportedLabel)}</span></div>` : ''}
        `,
        footerHtml: `
          ${!isCorruptMode ? '<button type="button" class="btn btn-secondary btn-sm" id="btn-pre-restore-backup">Backup First</button>' : ''}
          <button type="button" class="btn btn-secondary" data-modal-cancel>Cancel</button>
          <button type="button" class="btn btn-primary" id="btn-confirm-restore">Restore Snapshot</button>
        `,
      });

      const preBtn = document.getElementById('btn-pre-restore-backup');
      if (preBtn) preBtn.onclick = () => exportBackupJson();

      document.getElementById('btn-confirm-restore').onclick = () => {
        const res = NS.storage.saveState(parsed.state);
        if (!res.ok) {
          return NS.ui.showToast(res.error, 'error');
        }
        state = res.state;
        isCorruptMode = false;
        corruptRawPayload = '';
        corruptErrors = [];
        corruptQuarantineHasOlder = false;
        NS.ui.hideCorruptionBanner();
        NS.ui.closeModal();
        renderApp();
        NS.ui.showToast('Full JSON backup restored cleanly.');
      };
    };
    reader.readAsText(file);
  }

  function openSafeResetModal(mode) {
    // mode: 'demo' | 'empty' | 'corrupt-choice'
    const isDemo = mode === 'demo';
    const isCorruptChoice = mode === 'corrupt-choice';

    NS.ui.openModal({
      title: isCorruptChoice
        ? 'Safe Recovery Reset'
        : isDemo
        ? 'Reset to Demo Data?'
        : 'Clear All Inventory Data?',
      size: 'sm',
      bodyHtml: `
        <div class="info-callout callout-danger">
          ${
            isCorruptChoice
              ? 'Make sure you have downloaded the corrupt raw backup if you want to inspect it later.'
              : 'This replaces all data in <code>stockease_state_v1</code>. Download a JSON backup first if you need to keep current records.'
          }
        </div>
        <p style="font-size:13px;">
          ${
            isCorruptChoice
              ? 'Choose how to initialize Stock Ease Manager cleanly:'
              : isDemo
              ? 'This will replace existing records with the default fictional sample dataset.'
              : 'This will remove all categories, products, and transactions (leaving a clean empty app).'
          }
        </p>`,
      footerHtml: isCorruptChoice
        ? `
          <button type="button" class="btn btn-secondary" data-modal-cancel>Cancel</button>
          <button type="button" class="btn btn-danger-soft" id="btn-init-empty">Start Blank</button>
          <button type="button" class="btn btn-primary" id="btn-init-demo">Load Demo Data</button>
        `
        : `
          <button type="button" class="btn btn-secondary" data-modal-cancel>Cancel</button>
          <button type="button" class="btn btn-danger" id="btn-confirm-reset">${isDemo ? 'Reset to Demo' : 'Clear Everything'}</button>
        `,
    });

    const applyFresh = (freshState, msg) => {
      const res = NS.storage.saveState(freshState);
      if (!res.ok) return NS.ui.showToast(res.error, 'error');
      state = res.state;
      isCorruptMode = false;
      corruptRawPayload = '';
      corruptErrors = [];
      corruptQuarantineHasOlder = false;
      NS.ui.hideCorruptionBanner();
      NS.ui.closeModal();
      renderApp();
      NS.ui.showToast(msg);
    };

    if (isCorruptChoice) {
      document.getElementById('btn-init-empty').onclick = () =>
        applyFresh(NS.storage.createEmptyState('PKR'), 'Initialized blank Stock Ease Manager database.');
      document.getElementById('btn-init-demo').onclick = () =>
        applyFresh(createSeedState(), 'Initialized with fictional demo dataset.');
    } else {
      document.getElementById('btn-confirm-reset').onclick = () =>
        applyFresh(
          isDemo ? createSeedState() : NS.storage.createEmptyState(state.currency),
          isDemo ? 'Reset to fictional demo data.' : 'All data cleared (empty state saved).'
        );
    }
  }

  /* ======================================================================
     Global Click Delegation & Startup
     ====================================================================== */
  function bindGlobalEvents() {
    // Sidebar nav
    document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
      btn.onclick = () => navigateTo(btn.dataset.view);
    });

    // Topbar controls
    document.getElementById('currency-select').onchange = (e) => changeCurrency(e.target.value);
    document.getElementById('btn-theme-toggle').onclick = toggleTheme;
    document.getElementById('btn-quick-stock').onclick = () => openStockMoveModal('STOCK_IN');
    document.getElementById('btn-sidebar-backup').onclick = exportBackupJson;

    // Mobile drawer
    document.getElementById('btn-mobile-menu').onclick = () => {
      document.getElementById('sidebar').classList.add('open');
      document.getElementById('sidebar-backdrop').classList.remove('hidden');
    };
    document.getElementById('sidebar-backdrop').onclick = closeMobileSidebar;

    // Modal close bindings
    document.getElementById('modal-close').onclick = NS.ui.closeModal;
    document.getElementById('modal-overlay').addEventListener('click', (e) => {
      if (e.target.id === 'modal-overlay' || e.target.closest('[data-modal-cancel]')) {
        NS.ui.closeModal();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const overlay = document.getElementById('modal-overlay');
        if (!overlay.classList.contains('hidden')) NS.ui.closeModal();
      }
    });

    // Backup file input
    document.getElementById('backup-file-input').onchange = (e) => {
      handleBackupFileSelected(e.target.files[0]);
    };

    // Corruption banner actions
    document.getElementById('btn-download-corrupt').onclick = () => downloadCorruptPayload(false);
    document.getElementById('btn-restore-from-banner').onclick = triggerRestoreFilePicker;
    document.getElementById('btn-reset-from-banner').onclick = () => openSafeResetModal('corrupt-choice');

    // Sync banner actions
    document.getElementById('btn-reload-sync').onclick = () => root.location.reload();
    document.getElementById('btn-dismiss-sync').onclick = () => {
      document.getElementById('sync-banner').classList.add('hidden');
    };

    // Multi-tab localStorage listener (including localStorage.clear() where e.key === null)
    root.addEventListener('storage', (e) => {
      if (e.key === NS.storage.STORAGE_KEY || e.key === null) {
        document.getElementById('sync-banner').classList.remove('hidden');
      }
    });

    // Delegated actions inside main content
    document.querySelector('.main-content').addEventListener('click', (e) => {
      const jump = e.target.closest('[data-view-jump]');
      if (jump) return navigateTo(jump.dataset.viewJump);

      const act = e.target.closest('[data-action]');
      if (!act) return;

      const action = act.dataset.action;
      const id = act.dataset.id;

      switch (action) {
        case 'open-new-product':
          openProductModal(null);
          break;
        case 'edit-product':
          openProductModal(id);
          break;
        case 'toggle-archive-product':
          toggleArchiveProduct(id);
          break;
        case 'delete-product':
          deleteUnusedProduct(id);
          break;
        case 'open-new-category':
          openCategoryModal(null);
          break;
        case 'edit-category':
          openCategoryModal(id);
          break;
        case 'delete-category':
          deleteCategory(id);
          break;
        case 'open-stock-in':
          openStockMoveModal('STOCK_IN');
          break;
        case 'open-stock-out':
          openStockMoveModal('STOCK_OUT');
          break;
        case 'quick-stock-in':
          openStockMoveModal('STOCK_IN', id);
          break;
        case 'filter-ledger-product':
          ledgerFilters.productId = id;
          ledgerFilters.categoryId = '';
          ledgerFilters.type = '';
          ledgerFilters.search = '';
          ledgerFilters.dateFrom = '';
          ledgerFilters.dateTo = '';
          navigateTo('ledger');
          break;
        case 'clear-ledger-filters':
          ledgerFilters.search = '';
          ledgerFilters.productId = '';
          ledgerFilters.categoryId = '';
          ledgerFilters.type = '';
          ledgerFilters.dateFrom = '';
          ledgerFilters.dateTo = '';
          renderApp();
          break;
        case 'report-preset-all':
          reportFilters.dateFrom = '';
          reportFilters.dateTo = '';
          renderApp();
          break;
        case 'report-preset-month': {
          const now = new Date();
          const firstDay = NS.storage.getLocalDateString(new Date(now.getFullYear(), now.getMonth(), 1));
          reportFilters.dateFrom = firstDay;
          reportFilters.dateTo = NS.storage.getLocalDateString(now);
          renderApp();
          break;
        }
        case 'report-preset-30d':
          reportFilters.dateFrom = offsetLocalDate(-29);
          reportFilters.dateTo = NS.storage.getLocalDateString();
          renderApp();
          break;
        case 'report-tab-products':
          reportFilters.tab = 'products';
          renderApp();
          break;
        case 'report-tab-categories':
          reportFilters.tab = 'categories';
          renderApp();
          break;
        case 'export-report-products-csv': {
          const report = NS.ledger.computePeriodReport(state, reportFilters);
          const count = NS.csv.exportPeriodReportCsv(state, report);
          NS.ui.showToast(`Exported Period Report CSV (${count} products).`);
          break;
        }
        case 'export-report-categories-csv': {
          const report = NS.ledger.computePeriodReport(state, reportFilters);
          const count = NS.csv.exportCategoryReportCsv(state, report);
          NS.ui.showToast(`Exported Historical Category Report CSV (${count} categories).`);
          break;
        }
        case 'reverse-tx':
          openReversalModal(id);
          break;
        case 'export-backup-json':
          exportBackupJson();
          break;
        case 'trigger-restore-json':
          triggerRestoreFilePicker();
          break;
        case 'export-summary-csv': {
          const metrics = NS.ledger.computeMetrics(state);
          const count = NS.csv.exportStockSummaryCsv(state, metrics);
          NS.ui.showToast(`Exported Stock Summary CSV (${count} products).`);
          break;
        }
        case 'export-ledger-csv': {
          const metrics = NS.ledger.computeMetrics(state);
          const count = NS.csv.exportLedgerCsv(state, metrics, getFilteredLedgerTransactions());
          NS.ui.showToast(`Exported Ledger CSV (${count} entries).`);
          break;
        }
        case 'export-ledger-csv-all': {
          const metrics = NS.ledger.computeMetrics(state);
          const count = NS.csv.exportLedgerCsv(state, metrics, null);
          NS.ui.showToast(`Exported Full Ledger CSV (${count} entries).`);
          break;
        }
        case 'download-quarantine':
          downloadCorruptPayload(true);
          break;
        case 'clear-quarantine':
          NS.storage.clearQuarantine();
          renderApp();
          NS.ui.showToast('Cleared quarantined backup copy.');
          break;
        case 'recompute-verify': {
          const check = NS.ledger.verifyAllProductBalances(state.transactions, state.products);
          if (check.ok) {
            renderApp();
            NS.ui.showToast(`Ledger verified: all ${state.products.length} products and ${state.transactions.length} entries are chronologically sound.`);
          } else {
            NS.ui.showToast(check.error, 'error');
          }
          break;
        }
        case 'reset-demo-data':
          openSafeResetModal('demo');
          break;
        case 'clear-all-data':
          openSafeResetModal('empty');
          break;
        default:
          break;
      }
    });
  }

  function init() {
    applyTheme(NS.storage.loadTheme());
    bindGlobalEvents();

    const loaded = NS.storage.loadState();
    if (loaded.status === 'ok') {
      state = loaded.state;
      renderApp();
      return;
    }

    if (loaded.status === 'empty') {
      const seed = createSeedState();
      const saved = NS.storage.saveState(seed);
      state = saved.ok ? saved.state : seed;
      renderApp();
      return;
    }

    // Corrupt storage path (TC-17): NEVER silently overwrite!
    isCorruptMode = true;
    corruptRawPayload = loaded.raw;
    corruptErrors = loaded.errors;
    corruptQuarantineHasOlder = Boolean(loaded.quarantinePreservedOlder);
    state = NS.storage.createEmptyState('PKR');
    NS.ui.renderCorruptionBanner(corruptErrors, {
      quarantinePreservedOlder: corruptQuarantineHasOlder,
    });
    renderApp();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  NS.app = {
    init,
    navigateTo,
    getState: () => state,
  };
})(window);
