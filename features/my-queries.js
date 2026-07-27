// XrmInspect — my-queries.js
// FetchXML saved query library (My Queries tab)
// NOTE: The bootstrap call (init()) is at the BOTTOM of this file — it must run
// after ALL feature files have been loaded so every function is defined.

// ── Time + CSV helpers ───────────────────────────────────────────────────────

function formatRelativeTime(ts) {
  if (!ts) return '';
  const d = Date.now() - ts;
  if (d < 60000)    return 'ahora mismo';
  if (d < 3600000)  return Math.floor(d / 60000) + 'min atrás';
  if (d < 86400000) return Math.floor(d / 3600000) + 'h atrás';
  return new Date(ts).toLocaleDateString();
}

function buildCsvString(columns, rows) {
  const esc = v => '"' + String(v === null ? '' : v).replace(/"/g, '""') + '"';
  return [columns.map(esc).join(','), ...rows.map(r => r.map(esc).join(','))].join('\r\n');
}

// Build a results-table <td> that expands when the value is long
function buildResultCell(value) {
  const td = document.createElement('td');
  if (value === null) { td.textContent = 'null'; td.className = 'null-val'; return td; }
  const str = String(value);
  const MAX = 60;
  if (str.length <= MAX) { td.textContent = str; return td; }
  const preview = document.createElement('span');
  preview.textContent = str.slice(0, MAX) + '…';
  const full = document.createElement('span');
  full.textContent = str;
  full.style.cssText = 'display:none;white-space:pre-wrap;word-break:break-all';
  const btn = document.createElement('button');
  btn.className = 'cell-expand-btn'; btn.textContent = '▼'; btn.title = 'Expandir';
  let open = false;
  btn.addEventListener('click', (e) => {
    e.stopPropagation(); open = !open;
    preview.style.display = open ? 'none' : '';
    full.style.display = open ? 'inline' : 'none';
    btn.textContent = open ? '▲' : '▼';
    btn.title = open ? 'Colapsar' : 'Expandir';
  });
  td.appendChild(preview); td.appendChild(full); td.appendChild(btn);
  return td;
}

// ── Storage helpers ──────────────────────────────────────────────────────────

// Load persisted queries from chrome.storage.local into state, then re-render.
function loadQueriesFromStorage() {
  chrome.storage.local.get('xrmInspectQueries', (data) => {
    state.queries = Array.isArray(data.xrmInspectQueries) ? data.xrmInspectQueries : [];
    state.queriesLoaded = true;
    renderSidebar();
  });
}

// Persist current state.queries to chrome.storage.local.
function saveQueriesToStorage() {
  chrome.storage.local.set({ xrmInspectQueries: state.queries });
}

// Generate a short unique ID for a new query.
function generateQueryId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// Parse a FetchXML string and return the root entity logical name, or null.
function parseFetchXmlEntity(fetchXml) {
  try {
    const doc = new DOMParser().parseFromString(fetchXml.trim(), 'text/xml');
    // Check for XML parse errors (DOMParser sets the root tag to "parsererror")
    if (doc.querySelector('parsererror')) return null;
    const entityEl = doc.querySelector('fetch > entity');
    return entityEl ? entityEl.getAttribute('name') : null;
  } catch (_) {
    return null;
  }
}

// ── My Queries root ──────────────────────────────────────────────────────────

function buildMyQueriesTab() {
  const c = h('div', {});

  if (!state.queriesLoaded) {
    c.appendChild(spinner('Cargando consultas guardadas…'));
    return c;
  }

  // Show add/edit form when editingQuery is set
  if (state.editingQuery !== null) {
    c.appendChild(buildQueryForm(state.editingQuery));
    return c;
  }

  // Default: query list + optional results panel below
  c.appendChild(buildQueryList(state.queries));
  if (state.queryResults) {
    c.appendChild(buildQueryResultsPanel(state.queryResults));
  }
  return c;
}

// ── Add / Edit form ──────────────────────────────────────────────────────────

function buildQueryForm(query) {
  const isNew = !query.id;

  // Build inputs — values set imperatively to avoid attribute vs property issues
  const nameInput = document.createElement('input');
  nameInput.className = 'form-input';
  nameInput.type = 'text';
  nameInput.placeholder = 'Ej. Cuentas Activas';
  nameInput.value = query.name || '';

  const descInput = document.createElement('input');
  descInput.className = 'form-input';
  descInput.type = 'text';
  descInput.placeholder = 'Descripción opcional';
  descInput.value = query.description || '';

  const fetchInput = document.createElement('textarea');
  fetchInput.className = 'form-textarea';
  fetchInput.placeholder = '<fetch version="1.0">\n  <entity name="account">\n    <attribute name="name" />\n  </entity>\n</fetch>';
  fetchInput.value = query.fetchXml || '';

  const fetchErrEl = document.createElement('div');
  fetchErrEl.style.cssText = 'color:#f87171;font-size:10px;margin-top:3px;display:none;';
  fetchErrEl.textContent = 'No se puede analizar el nombre de entidad — verificá <fetch><entity name="…"> en tu XML.';

  fetchInput.addEventListener('input', () => {
    fetchInput.style.borderColor = '';
    fetchErrEl.style.display = 'none';
  });

  const saveBtn = h('button', { class: 'btn-primary' }, isNew ? 'Guardar Consulta' : 'Actualizar Consulta');
  const cancelBtn = h('button', { class: 'btn-ghost' }, 'Cancelar');

  saveBtn.addEventListener('click', () => {
    const name = nameInput.value.trim();
    const fetchXml = fetchInput.value.trim();

    // Basic validation with visual feedback
    if (!name) { nameInput.style.borderColor = '#ef4444'; nameInput.focus(); return; }
    if (!fetchXml) { fetchInput.style.borderColor = '#ef4444'; fetchInput.focus(); return; }

    // Validate FetchXML structure before saving
    if (!parseFetchXmlEntity(fetchXml)) {
      fetchInput.style.borderColor = '#ef4444';
      fetchErrEl.style.display = '';
      fetchInput.focus();
      return;
    }

    if (isNew) {
      state.queries = [{
        id: generateQueryId(),
        name,
        description: descInput.value.trim(),
        fetchXml,
        createdAt: Date.now(),
      }, ...state.queries];
      state.editingQuery = null;
      state.querySavedFlash = true;
      saveQueriesToStorage();
      renderSidebar();
      setTimeout(() => { state.querySavedFlash = false; renderSidebar(); }, 1500);
    } else {
      state.queries = state.queries.map(q =>
        q.id === query.id
          ? { ...q, name, description: descInput.value.trim(), fetchXml }
          : q
      );
      state.editingQuery = null;
      saveQueriesToStorage();
      renderSidebar();
    }
  });

  cancelBtn.addEventListener('click', () => {
    state.editingQuery = null;
    renderSidebar();
  });

  const fetchGroup = h('div', { class: 'form-group' },
    h('label', { class: 'form-label' }, 'FetchXML *'),
    fetchInput
  ); // label kept as FetchXML since it's a technical term
  fetchGroup.appendChild(fetchErrEl);

  return h('div', { class: 'form-section' },
    h('div', { class: 'form-group' },
      h('label', { class: 'form-label' }, 'Nombre de Consulta *'),
      nameInput
    ),
    h('div', { class: 'form-group' },
      h('label', { class: 'form-label' }, 'Descripción'),
      descInput
    ),
    fetchGroup,
    h('div', { class: 'form-actions' }, saveBtn, cancelBtn)
  );
}

// ── Query list ───────────────────────────────────────────────────────────────

function buildQueryList(queries) {
  const c = h('div', {});

  // Phase 5: Export / Import / Add toolbar
  const addBtn = h('button', { class: 'btn-add-query' }, '+ Nueva');
  addBtn.addEventListener('click', () => {
    state.editingQuery = {};
    renderSidebar();
  });

  const exportBtn = h('button', { class: 'btn-io' }, '⬇ Exportar');
  exportBtn.title = 'Descargar todas las consultas como JSON';
  exportBtn.addEventListener('click', () => {
    const json = JSON.stringify(state.queries, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'xrminspect-queries.json';
    a.click();
    URL.revokeObjectURL(url);
  });

  const importInput = h('input', { type: 'file', accept: '.json', style: 'display:none' });
  importInput.addEventListener('change', () => {
    const file = importInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const imported = JSON.parse(e.target.result);
        if (!Array.isArray(imported)) throw new Error('Se esperaba un array de consultas');
        const existingIds = new Set(state.queries.map(q => q.id));
        let added = 0;
        imported.forEach(q => {
          if (q && q.id && !existingIds.has(q.id)) {
            state.queries.push(q);
            existingIds.add(q.id);
            added++;
          }
        });
        saveQueriesToStorage();
        state.queryImportMsg = `✓ ${added} consulta${added !== 1 ? 's' : ''} importada${added !== 1 ? 's' : ''}.`;
      } catch (err) {
        state.queryImportMsg = `⚠ Error al importar: ${err.message}`;
      }
      renderSidebar();
      setTimeout(() => { state.queryImportMsg = null; renderSidebar(); }, 2000);
    };
    reader.readAsText(file);
    importInput.value = '';
  });
  const importBtn = h('button', { class: 'btn-io' }, '⬆ Importar');
  importBtn.title = 'Importar consultas desde archivo JSON (fusiona por ID)';
  importBtn.addEventListener('click', () => importInput.click());

  c.appendChild(h('div', { class: 'queries-toolbar' },
    h('span', { class: 'queries-title' }, `Mis Consultas (${queries.length})`),
    h('div', { class: 'queries-iobar' }, exportBtn, importBtn, addBtn)
  ));
  c.appendChild(importInput);

  if (state.querySavedFlash) {
    c.appendChild(h('div', { class: 'query-saved-flash' }, '✓ ¡Consulta guardada!'));
  }
  if (state.queryImportMsg) {
    const cls = state.queryImportMsg.startsWith('⚠') ? 'error-box' : 'query-saved-flash';
    c.appendChild(h('div', { class: cls, style: 'margin-bottom:4px' }, state.queryImportMsg));
  }

  if (!queries.length) {
    c.appendChild(h('div', { class: 'query-empty' },
      h('div', { class: 'query-empty-icon' }, '📂'),
      h('strong', {}, 'No hay consultas guardadas aún'),
      document.createTextNode('Guardá una consulta FetchXML y ejecutala desde cualquier página de Dynamics.')
    ));
    return c;
  }

  const list = h('div', { class: 'query-list' });
  queries.forEach(q => list.appendChild(buildQueryItem(q)));
  c.appendChild(list);
  return c;
}

function buildQueryItem(query) {
  const isRunning = state.runningQueryId === query.id;
  const isConfirming = state.confirmDeleteId === query.id;
  const item = h('div', { class: 'query-item' });

  // Header: name + description + last run time
  const lastRun = state.queryLastRunAt[query.id];
  item.appendChild(h('div', { class: 'query-item-header' },
    h('div', { class: 'query-item-name' }, query.name),
    query.description ? h('div', { class: 'query-item-desc' }, query.description) : null,
    lastRun ? h('div', { class: 'query-item-last-run' }, '⏱ ' + formatRelativeTime(lastRun)) : null
  ));

  // Run button
  const runBtn = h('button', { class: `qaction run${isRunning ? ' running' : ''}` },
    isRunning ? '⏳ Ejecutando…' : '▶ Ejecutar'
  );
  if (isRunning) runBtn.disabled = true;
  runBtn.addEventListener('click', () => runQuery(query));

  // Copy FetchXML button
  const copyBtn = h('button', { class: 'qaction' }, '📋 Copiar FetchXML');
  copyBtn.addEventListener('click', () => copyText(query.fetchXml, copyBtn));

  // Edit button
  const editBtn = h('button', { class: 'qaction' }, '✏️ Editar');
  editBtn.addEventListener('click', () => {
    state.editingQuery = { ...query };
    renderSidebar();
  });

  // Delete — two-step inline confirmation to avoid accidental deletes
  const actions = h('div', { class: 'query-item-actions' });
  actions.appendChild(runBtn);
  actions.appendChild(copyBtn);
  actions.appendChild(editBtn);

  if (isConfirming) {
    const confirmBtn = h('button', { class: 'qaction del confirm' }, '⚠ Confirmar Eliminación');
    confirmBtn.addEventListener('click', () => {
      state.queries = state.queries.filter(q => q.id !== query.id);
      state.confirmDeleteId = null;
      // Clear results if this query's results are currently displayed
      if (state.queryResults && state.queryResults.queryId === query.id) {
        state.queryResults = null;
      }
      saveQueriesToStorage();
      renderSidebar();
    });
    const cancelDelBtn = h('button', { class: 'qaction' }, 'Cancelar');
    cancelDelBtn.addEventListener('click', () => {
      state.confirmDeleteId = null;
      renderSidebar();
    });
    actions.appendChild(confirmBtn);
    actions.appendChild(cancelDelBtn);
  } else {
    const delBtn = h('button', { class: 'qaction del' }, '🗑 Eliminar');
    delBtn.addEventListener('click', () => {
      state.confirmDeleteId = query.id;
      renderSidebar();
    });
    actions.appendChild(delBtn);
  }

  item.appendChild(actions);
  return item;
}

// ── Query execution ──────────────────────────────────────────────────────────

async function runQuery(query) {
  const api = window.XrmInspectAPI;
  if (!api) {
    state.queryResults = { queryId: query.id, queryName: query.name, error: 'Módulo API no cargado. Recargá la página.' };
    renderSidebar();
    return;
  }

  // FetchXML execution requires a Dynamics org URL (native or resolved from make.powerapps.com)
  const orgUrl = api.getOrgUrl ? api.getOrgUrl() : '';
  if (!orgUrl.includes('dynamics.com')) {
    state.queryResults = {
      queryId: query.id, queryName: query.name,
      error: 'Las consultas FetchXML requieren una URL de org Dynamics. Navegá a tu entorno Dynamics o esperá la resolución de URL en make.powerapps.com.',
    };
    renderSidebar();
    return;
  }

  // Parse entity name from the FetchXML before making any API calls
  const entityName = parseFetchXmlEntity(query.fetchXml);
  if (!entityName) {
    state.queryResults = {
      queryId: query.id, queryName: query.name,
      error: 'No se pudo analizar el nombre de entidad del FetchXML. Verificá que tu XML tenga <fetch><entity name="…">.',
    };
    renderSidebar();
    return;
  }

  state.runningQueryId = query.id;
  state.queryResults = { queryId: query.id, queryName: query.name, loading: true, entityName };
  renderSidebar();

  try {
    // Step 1: resolve entity set name ("account" → "accounts")
    const entitySetName = await api.getEntitySetName(entityName);

    // Step 2: execute the FetchXML
    const data = await api.executeFetchXml(entitySetName, query.fetchXml);
    const records = data.value || [];
    const { columns, rows } = extractTableData(records);

    state.queryLastRunAt[query.id] = Date.now();
    state.queryResults = {
      queryId: query.id,
      queryName: query.name,
      entityName,
      columns,
      rows,
      totalCount: records.length,
      // nextLink present = server has more pages beyond our 100-row cap
      morePages: !!data['@odata.nextLink'],
    };
  } catch (err) {
    state.queryResults = {
      queryId: query.id,
      queryName: query.name,
      error: err.message || String(err),
    };
  } finally {
    state.runningQueryId = null;
  }
  renderSidebar();
}

// Extract display columns and cell values from a raw OData records array.
// Prefers formatted values (option set labels, lookup names) over raw values.
function extractTableData(records) {
  if (!records.length) return { columns: [], rows: [] };

  // Collect column names — skip OData annotation keys (contain '@')
  const colSet = new Set();
  records.forEach(r =>
    Object.keys(r).forEach(k => { if (!k.includes('@')) colSet.add(k); })
  );
  const columns = Array.from(colSet);

  const rows = records.map(r =>
    columns.map(col => {
      // Use formatted value when available (e.g. "Active" instead of "1")
      const fv = r[`${col}@OData.Community.Display.V1.FormattedValue`];
      if (fv !== undefined) return fv;
      const val = r[col];
      if (val === null || val === undefined) return null;
      return String(val);
    })
  );

  return { columns, rows };
}

// ── Results panel ────────────────────────────────────────────────────────────

function buildQueryResultsPanel(result) {
  const panel = h('div', { class: 'results-panel' });

  const closeBtn = h('button', { class: 'results-close' }, '✕');
  closeBtn.addEventListener('click', () => {
    state.queryResults = null;
    renderSidebar();
  });

  // CSV copy button — only shown once results are ready
  const csvBtn = h('button', { class: 'results-csv' }, '⬇ CSV');
  csvBtn.title = 'Copiar resultados como CSV al portapapeles';
  csvBtn.style.display = 'none';
  csvBtn.addEventListener('click', () => {
    if (!result.columns) return;
    const csv = buildCsvString(result.columns, result.rows);
    navigator.clipboard.writeText(csv).then(() => {
      const orig = csvBtn.textContent;
      csvBtn.textContent = '✓ Copied';
      csvBtn.classList.add('copied');
      setTimeout(() => { csvBtn.textContent = orig; csvBtn.classList.remove('copied'); }, 1500);
    });
  });

  // Phase 5: Save CSV as file download
  const saveCsvBtn = h('button', { class: 'results-csv' }, '💾 Guardar CSV');
  saveCsvBtn.title = 'Descargar resultados como archivo CSV';
  saveCsvBtn.style.display = 'none';
  saveCsvBtn.addEventListener('click', () => {
    if (!result.columns) return;
    const csv = buildCsvString(result.columns, result.rows);
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = (result.queryName || 'query').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '_');
    a.download = safeName + '.csv';
    a.click();
    URL.revokeObjectURL(url);
  });

  // Top bar: query name + row count + CSV + close button
  panel.appendChild(h('div', { class: 'results-bar' },
    h('span', { class: 'results-name' }, result.queryName || 'Results'),
    h('div', { style: 'display:flex;gap:6px;align-items:center' },
      result.totalCount != null
        ? h('span', { class: 'results-meta' },
            `${result.totalCount} fila${result.totalCount !== 1 ? 's' : ''}${result.morePages ? '+' : ''}`)
        : null,
      csvBtn,
      saveCsvBtn,
      closeBtn
    )
  ));

  // Loading state
  if (result.loading) {
    panel.appendChild(h('div', { style: 'padding:12px' }, spinner(`Consultando ${result.entityName}…`)));
    return panel;
  }

  // Error state
  if (result.error) {
    const errEl = h('div', { class: 'error-box' }, '⚠ ' + result.error);
    errEl.style.borderRadius = '0';
    errEl.style.border = 'none';
    errEl.style.borderTop = '1px solid #7f1d1d';
    errEl.style.margin = '0';
    panel.appendChild(errEl);
    return panel;
  }

  // Empty result set
  if (!result.columns || !result.columns.length) {
    panel.appendChild(h('div', { class: 'query-empty', style: 'padding:16px' },
      document.createTextNode('La consulta devolvió 0 filas.')
    ));
    return panel;
  }

  // Table
  const wrap = h('div', { class: 'results-table-wrap' });
  const table = h('table', { class: 'results-table' });

  // thead
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  result.columns.forEach(col => {
    const th = document.createElement('th');
    th.textContent = col;
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);
  table.appendChild(thead);

  // tbody — use buildResultCell for expandable long values
  const tbody = document.createElement('tbody');
  result.rows.forEach(row => {
    const tr = document.createElement('tr');
    row.forEach(cell => tr.appendChild(buildResultCell(cell)));
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  wrap.appendChild(table);
  panel.appendChild(wrap);

  // Show CSV buttons now that we have data
  csvBtn.style.display = '';
  saveCsvBtn.style.display = '';

  // Pagination notice when results are capped
  if (result.morePages) {
    panel.appendChild(h('div', { class: 'results-paginate' },
      '⚠ Resultados limitados a 100 filas. Agregá top="N" a tu FetchXML para controlar el límite.'
    ));
  }

  return panel;
}

// ── Bootstrap ────────────────────────────────────────────────────────────────
// Placed here (end of the last feature file) so that ALL functions from all
// feature files are already defined when init() runs.

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
