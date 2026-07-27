// XrmInspect — validations.js
// "Validaciones" tab: saved FetchXML assertions — each should return 0 rows.
// A validation that returns results signals a data-quality problem.

'use strict';

const VAL_KEY = 'xrminspect_validations';

function loadValidations() {
  try { return JSON.parse(localStorage.getItem(VAL_KEY) || '[]'); } catch (_) { return []; }
}

function saveValidations(list) {
  try { localStorage.setItem(VAL_KEY, JSON.stringify(list)); } catch (_) {}
}

function generateValId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// ── Root ──────────────────────────────────────────────────────────────────────

function buildValidationsTab() {
  const list = loadValidations();
  const c = h('div', {});

  if (state.validationsEditingId !== null) {
    const editing = state.validationsEditingId === 'new'
      ? null
      : list.find(v => v.id === state.validationsEditingId) || null;
    c.appendChild(buildValidationForm(editing));
    return c;
  }

  c.appendChild(buildValidationList(list));
  return c;
}

// ── Create / Edit form ────────────────────────────────────────────────────────

function buildValidationForm(v) {
  const isNew = !v;

  const nameInput = document.createElement('input');
  nameInput.className = 'form-input';
  nameInput.type = 'text';
  nameInput.placeholder = 'Ej. Contactos sin cuenta principal';
  nameInput.value = v ? v.name : '';

  const fetchInput = document.createElement('textarea');
  fetchInput.className = 'form-textarea';
  fetchInput.placeholder =
    '<fetch version="1.0" top="1">\n  <entity name="contact">\n    <attribute name="contactid" />\n    <filter>\n      <condition attribute="parentcustomerid" operator="null" />\n    </filter>\n  </entity>\n</fetch>';
  fetchInput.value = v ? v.fetchxml : '';

  const fetchErrEl = document.createElement('div');
  fetchErrEl.style.cssText = 'color:#f87171;font-size:10px;margin-top:3px;display:none';
  fetchErrEl.textContent = 'FetchXML inválido — verificá <fetch><entity name="…">.';
  fetchInput.addEventListener('input', () => {
    fetchInput.style.borderColor = '';
    fetchErrEl.style.display = 'none';
  });

  const saveBtn   = h('button', { class: 'btn-primary' }, isNew ? 'Guardar Validación' : 'Actualizar Validación');
  const cancelBtn = h('button', { class: 'btn-ghost' }, 'Cancelar');

  saveBtn.addEventListener('click', () => {
    const name     = nameInput.value.trim();
    const fetchxml = fetchInput.value.trim();
    if (!name)     { nameInput.style.borderColor = '#ef4444'; nameInput.focus(); return; }
    if (!fetchxml) { fetchInput.style.borderColor = '#ef4444'; fetchInput.focus(); return; }
    if (!parseFetchXmlEntity(fetchxml)) {
      fetchInput.style.borderColor = '#ef4444';
      fetchErrEl.style.display = '';
      fetchInput.focus();
      return;
    }
    const list = loadValidations();
    if (isNew) {
      list.unshift({ id: generateValId(), name, fetchxml, lastRun: null, lastResult: null });
    } else {
      const idx = list.findIndex(x => x.id === v.id);
      if (idx >= 0) list[idx] = { ...list[idx], name, fetchxml };
    }
    saveValidations(list);
    state.validationsEditingId = null;
    renderSidebar();
  });

  cancelBtn.addEventListener('click', () => {
    state.validationsEditingId = null;
    renderSidebar();
  });

  const fetchGroup = h('div', { class: 'form-group' },
    h('label', { class: 'form-label' }, 'FetchXML *'),
    fetchInput
  );
  fetchGroup.appendChild(fetchErrEl);

  return h('div', { class: 'form-section' },
    h('div', { class: 'form-group' },
      h('label', { class: 'form-label' }, 'Nombre *'),
      nameInput
    ),
    fetchGroup,
    h('div', { class: 'form-actions' }, saveBtn, cancelBtn)
  );
}

// ── List ──────────────────────────────────────────────────────────────────────

function buildValidationList(list) {
  const c = h('div', {});
  const anyRunning = state.validationsRunningId !== null;

  const newBtn = h('button', { class: 'btn-add-query' }, '+ Nueva');
  newBtn.addEventListener('click', () => { state.validationsEditingId = 'new'; renderSidebar(); });

  const runAllBtn = h('button', { class: 'btn-io' },
    anyRunning ? '⏳ Ejecutando…' : '▶ Ejecutar todas'
  );
  runAllBtn.style.fontWeight = '600';
  if (anyRunning || !list.length) runAllBtn.disabled = true;
  runAllBtn.addEventListener('click', () => runAllValidations());

  c.appendChild(h('div', { class: 'queries-toolbar' },
    h('span', { class: 'queries-title' }, `VALIDACIONES (${list.length})`),
    h('div', { class: 'queries-iobar' }, runAllBtn, newBtn)
  ));

  if (state.validationsRunSummary) {
    const s = state.validationsRunSummary;
    const parts = [];
    if (s.ok        > 0) parts.push(`✅ ${s.ok} OK`);
    if (s.errors    > 0) parts.push(`❌ ${s.errors} con errores`);
    if (s.apiErrors > 0) parts.push(`⚠ ${s.apiErrors} error de API`);
    c.appendChild(h('div', { class: 'query-saved-flash', style: 'margin-bottom:6px' },
      parts.join(' · ')
    ));
  }

  if (!list.length) {
    c.appendChild(h('div', { class: 'query-empty' },
      h('div', { class: 'query-empty-icon' }, '✔️'),
      h('strong', {}, 'No hay validaciones'),
      document.createTextNode(
        'Agregá un FetchXML que debería devolver 0 resultados — si devuelve algo, hay un error.'
      )
    ));
    return c;
  }

  const listEl = h('div', { class: 'query-list' });
  list.forEach(v => listEl.appendChild(buildValidationItem(v)));
  c.appendChild(listEl);
  return c;
}

function buildValidationItem(v) {
  const isThisRunning = state.validationsRunningId === v.id;
  const anyRunning    = state.validationsRunningId !== null;
  const r             = v.lastResult;

  // Status icon + optional result count
  let statusIcon, extraText;
  if (isThisRunning) {
    statusIcon = '⏳'; extraText = null;
  } else if (!r) {
    statusIcon = '⚪'; extraText = null;
  } else if (r.error) {
    statusIcon = '⚠'; extraText = null;
  } else if (r.count === 0) {
    statusIcon = '✅'; extraText = null;
  } else {
    statusIcon = '❌';
    extraText  = h('span', { style: 'font-size:11px;color:#f87171;font-weight:600;flex-shrink:0' },
      `${r.count} registro${r.count !== 1 ? 's' : ''}`
    );
  }

  // Inline-editable name
  const nameEl = document.createElement('div');
  nameEl.className = 'query-item-name';
  nameEl.style.cursor = 'text';
  nameEl.title = 'Clic para editar nombre';
  nameEl.textContent = v.name;
  nameEl.addEventListener('click', () => {
    if (anyRunning) return;
    const inp = document.createElement('input');
    inp.className = 'form-input';
    inp.style.cssText = 'padding:2px 6px;font-size:13px;height:auto;margin:0';
    inp.value = v.name;
    nameEl.replaceWith(inp);
    inp.focus();
    inp.select();
    const commit = () => {
      const newName = inp.value.trim();
      if (newName && newName !== v.name) {
        const list = loadValidations();
        const idx  = list.findIndex(x => x.id === v.id);
        if (idx >= 0) { list[idx].name = newName; saveValidations(list); }
      }
      renderSidebar();
    };
    inp.addEventListener('blur', commit);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter')  { e.preventDefault(); commit(); }
      if (e.key === 'Escape') renderSidebar();
    });
  });

  const timestamp = (r && r.timestamp) ? formatRelativeTime(r.timestamp) : '';
  const errorHint = (r && r.error)
    ? h('div', { style: 'font-size:10px;color:#f87171;margin-top:2px;word-break:break-word' }, r.error)
    : null;

  const nameRow = h('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' },
    h('span', { style: 'font-size:14px;flex-shrink:0;line-height:1' }, statusIcon),
    nameEl,
    extraText
  );

  const headerEl = h('div', { class: 'query-item-header' },
    nameRow,
    errorHint,
    timestamp ? h('div', { class: 'query-item-last-run' }, '⏱ ' + timestamp) : null
  );

  // Run
  const runBtn = h('button',
    { class: `qaction run${isThisRunning ? ' running' : ''}` },
    isThisRunning ? '⏳' : '▶ Ejecutar'
  );
  if (anyRunning) runBtn.disabled = true;
  runBtn.addEventListener('click', () => runSingleValidation(v));

  // Edit
  const editBtn = h('button', { class: 'qaction' }, '✏️ Editar');
  if (anyRunning) editBtn.disabled = true;
  editBtn.addEventListener('click', () => { state.validationsEditingId = v.id; renderSidebar(); });

  // Delete — two-step confirm via closure
  const delBtn = h('button', { class: 'qaction del' }, '🗑 Eliminar');
  if (anyRunning) delBtn.disabled = true;
  let delConfirm = false;
  delBtn.addEventListener('click', () => {
    if (!delConfirm) {
      delConfirm = true;
      delBtn.textContent = '⚠ Confirmar';
      delBtn.classList.add('confirm');
    } else {
      saveValidations(loadValidations().filter(x => x.id !== v.id));
      renderSidebar();
    }
  });

  const item = h('div', { class: 'query-item' });
  item.appendChild(headerEl);
  item.appendChild(h('div', { class: 'query-item-actions' }, runBtn, editBtn, delBtn));
  return item;
}

// ── Execution ─────────────────────────────────────────────────────────────────

async function runSingleValidation(v) {
  state.validationsRunningId  = v.id;
  state.validationsRunSummary = null;
  renderSidebar();

  const result = await executeValidation(v);
  const list   = loadValidations();
  const idx    = list.findIndex(x => x.id === v.id);
  if (idx >= 0) { list[idx].lastResult = result; saveValidations(list); }

  state.validationsRunningId = null;
  renderSidebar();
}

async function runAllValidations() {
  state.validationsRunningId  = 'all';
  state.validationsRunSummary = null;
  renderSidebar();

  const list = loadValidations();
  let ok = 0, errors = 0, apiErrors = 0;

  for (const v of list) {
    state.validationsRunningId = v.id;
    renderSidebar();

    const result = await executeValidation(v);
    const idx = list.findIndex(x => x.id === v.id);
    if (idx >= 0) { list[idx].lastResult = result; saveValidations(list); }

    if (result.error)        apiErrors++;
    else if (result.count === 0) ok++;
    else                     errors++;

    renderSidebar();
  }

  state.validationsRunningId  = null;
  state.validationsRunSummary = { ok, errors, apiErrors };
  renderSidebar();
}

async function executeValidation(v) {
  const api = window.XrmInspectAPI;
  if (!api) return { count: 0, error: 'API no disponible', timestamp: Date.now() };

  const orgUrl = api.getOrgUrl ? api.getOrgUrl() : '';
  if (!orgUrl.includes('dynamics.com')) {
    return { count: 0, error: 'URL de org Dynamics no disponible — navegá a tu entorno', timestamp: Date.now() };
  }

  const entityName = parseFetchXmlEntity(v.fetchxml);
  if (!entityName) return { count: 0, error: 'FetchXML inválido', timestamp: Date.now() };

  try {
    const entitySetName = await api.getEntitySetName(entityName);
    const data          = await api.executeFetchXml(entitySetName, v.fetchxml);
    return { count: (data.value || []).length, error: null, timestamp: Date.now() };
  } catch (err) {
    return { count: 0, error: err.message || String(err), timestamp: Date.now() };
  }
}
