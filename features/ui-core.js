// XrmInspect — ui-core.js
// Core framework: state, DOM helpers, sidebar shell, SPA nav, pick mode, constants.
// All feature files (form-info.js, form-inspector.js, …) are loaded AFTER this file
// and reference these globals directly — no imports needed (shared content-script scope).

'use strict';

if (window.__xrmInspectLoaded) throw new Error('[XrmInspect] Already loaded — duplicate injection detected.');
window.__xrmInspectLoaded = true;

// ══════════════════════════════════════════════════════════════════════════════
// CONTEXT DETECTION
// ══════════════════════════════════════════════════════════════════════════════

function detectContext() {
  const { href, host, pathname, search } = window.location;
  const params = new URLSearchParams(search);
  const pagetype = params.get('pagetype');
  const etn = params.get('etn');

  // ── SOLUTION ──
  if (pathname.includes('/tools/solution/edit.aspx')) return 'solution';
  if (pagetype === 'entityrecord' && etn === 'solution') return 'solution';
  if (pagetype === 'entitylist' && etn === 'solution') return 'solution';
  // make.powerapps.com /environments/{env}/solutions/...
  if (host.includes('make.powerapps.com') && /\/environments\/[^/]+\/solutions(\/|$)/.test(pathname)) return 'solution';

  // ── WORKFLOW ──
  if (pathname.includes('/sfa/workflow/edit.aspx')) return 'workflow';
  // make.powerapps.com Power Automate flow detail
  if (host.includes('make.powerapps.com') && /\/flows\/[^/]+\/detail/.test(pathname)) return 'workflow';
  if (pagetype === 'workflow') return 'workflow';

  // ── FORM ──
  if (pagetype === 'entityrecord') return 'form';

  // ── VIEW ──
  if (pagetype === 'entitylist') return 'view';
  if (search.includes('&view=') || search.includes('?view=')) return 'view';

  // ── DEFAULT ──
  const isDynamics = host.includes('.dynamics.com') || host.includes('.powerapps.com');
  return isDynamics ? 'default' : 'unknown';
}

// Identifies the specific record/entity/page being viewed, not just the context
// type — two forms both resolve to context 'form' but are different pages.
function getNavKey() {
  const { pathname, search } = window.location;
  const params = new URLSearchParams(search);
  const etn = params.get('etn') || '';
  const id = params.get('id') || '';
  const viewid = params.get('viewid') || params.get('viewId') || '';
  return [detectContext(), pathname, etn, id, viewid].join('|');
}

// Extract solution GUID from the current URL.
function getSolutionInfoFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const idParam = params.get('id') || params.get('solutionid');
  if (idParam) return { id: idParam.replace(/[{}]/g, ''), name: null };

  // make.powerapps.com: /environments/{env}/solutions/{guid}
  const match = window.location.pathname.match(/\/solutions\/([0-9a-f-]{36})/i);
  if (match) return { id: match[1], name: null };

  return null;
}

// ══════════════════════════════════════════════════════════════════════════════
// XRM PAGE-CONTEXT HELPERS  (injected via <script> tag into page context)
// ══════════════════════════════════════════════════════════════════════════════

function getFormInfo() {
  try {
    if (typeof Xrm === 'undefined') return { error: 'Xrm is not available. Are you on a fully loaded Dynamics form?' };
    if (!Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
      return { error: 'Xrm.Page is not ready. The form may still be loading — try again in a moment.' };
    }
    const entity = Xrm.Page.data.entity;
    const ui = Xrm.Page.ui;
    const entityName = entity.getEntityName();
    const recordId = entity.getId();
    // Phase 5: capture formId for Edit Form navigation link
    let formName = 'N/A', formId = null;
    try {
      if (ui.formSelector) {
        const fi = ui.formSelector.getCurrentItem();
        formName = fi ? fi.getLabel() : 'N/A';
        formId = fi ? fi.getId().replace(/[{}]/g, '') : null;
      }
    } catch (_) {}
    const scripts = Array.from(document.querySelectorAll('script[src]'))
      .map(s => s.src)
      .filter(s => s.includes('WebResource') || s.includes('webresource'));
    return {
      entityName,
      recordId: recordId ? recordId.replace(/[{}]/g, '') : null,
      formName,
      formId,
      scripts,
    };
  } catch (e) {
    return { error: e.message };
  }
}

function getFieldInfo(fieldName) {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page) return { error: 'Xrm.Page not available.' };
    const attr = Xrm.Page.getAttribute(fieldName);
    const ctrl = Xrm.Page.getControl(fieldName);
    if (!attr) return { error: 'Field attribute not found: ' + fieldName };
    let onChangeHandlers = [];
    try {
      const evts = attr._events && attr._events.onchange ? attr._events.onchange : [];
      onChangeHandlers = evts.map(h => (h.toString ? h.toString() : String(h)).substring(0, 200));
    } catch (_) {}
    // Phase 5: capture option set choices for OptionSet / MultiSelectPicklist fields
    const type = attr.getAttributeType();
    let options = null;
    if (type === 'optionset' || type === 'multiselectpicklist') {
      try { options = attr.getOptions().map(o => ({ text: String(o.text), value: o.value })); } catch (_) {}
    }
    return {
      logicalName: fieldName,
      schemaName: fieldName,
      fieldType: type,
      requiredLevel: attr.getRequiredLevel(),
      value: String(attr.getValue()),
      isDisabled: ctrl ? ctrl.getDisabled() : null,
      isVisible: ctrl ? ctrl.getVisible() : null,
      onChangeHandlers,
      options,
    };
  } catch (e) {
    return { error: e.message };
  }
}

function unlockField(fieldName) {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page) return { error: 'Xrm.Page not available.' };
    const ctrl = Xrm.Page.getControl(fieldName);
    if (!ctrl) return { error: 'Control not found: ' + fieldName };
    ctrl.setDisabled(false);
    return { success: true, fieldName };
  } catch (e) {
    return { error: e.message };
  }
}

// Scans the current form's controls to find every related table it actually
// touches: lookup targets (getEntityTypes — handles polymorphic lookups) and
// subgrid targets (getEntityName). Purely for a security-role checklist, so
// it only reports what's really on the form, not the full relationship graph.
function getRelatedTables() {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page || !Xrm.Page.ui) {
      return { error: 'Xrm.Page is not ready. The form may still be loading — try again in a moment.' };
    }
    const lookups = [];
    const subgrids = [];
    Xrm.Page.ui.controls.forEach(ctrl => {
      try {
        const type = ctrl.getControlType ? ctrl.getControlType() : null;
        const name = ctrl.getName ? ctrl.getName() : null;
        if (type === 'lookup') {
          let targets = [];
          try { targets = ctrl.getEntityTypes ? ctrl.getEntityTypes() : []; } catch (_) {}
          if (targets && targets.length) lookups.push({ field: name, targets });
        } else if (type === 'subgrid') {
          let targetEntity = null;
          try { targetEntity = ctrl.getEntityName ? ctrl.getEntityName() : null; } catch (_) {}
          if (targetEntity) subgrids.push({ field: name, targetEntity });
        }
      } catch (_) {}
    });
    return { lookups, subgrids };
  } catch (e) {
    return { error: e.message };
  }
}

// Walks every control, tab and section on the current form and forces
// setVisible(true) on any that report hidden — client-side only, same caveat
// as unlockField: doesn't touch security or business rules that may re-hide
// them on next run.
function showAllHiddenFields() {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page || !Xrm.Page.ui) {
      return { error: 'Xrm.Page is not ready. The form may still be loading — try again in a moment.' };
    }
    const fields = [];
    Xrm.Page.ui.controls.forEach(control => {
      try {
        if (control.getVisible && control.setVisible && !control.getVisible()) {
          control.setVisible(true);
          fields.push(control.getName ? control.getName() : '(sin nombre)');
        }
      } catch (_) {}
    });

    const tabs = [];
    const sections = [];
    Xrm.Page.ui.tabs.forEach(tab => {
      let tabName = null;
      try { tabName = tab.getName ? tab.getName() : null; } catch (_) {}
      try {
        if (tab.getVisible && tab.setVisible && !tab.getVisible()) {
          tab.setVisible(true);
          tabs.push(tabName || '(sin nombre)');
        }
      } catch (_) {}
      try {
        tab.sections.forEach(sec => {
          try {
            if (sec.getVisible && sec.setVisible && !sec.getVisible()) {
              sec.setVisible(true);
              sections.push({ tab: tabName, name: sec.getName ? sec.getName() : '(sin nombre)' });
            }
          } catch (_) {}
        });
      } catch (_) {}
    });

    return { shown: fields.length + tabs.length + sections.length, fields, tabs, sections };
  } catch (e) {
    return { error: e.message };
  }
}

// Reverts controls/tabs/sections previously forced visible by
// showAllHiddenFields — sets setVisible(false) only on the given names, not
// the whole form.
function hideFields(payload) {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page || !Xrm.Page.ui) {
      return { error: 'Xrm.Page is not ready. The form may still be loading — try again in a moment.' };
    }
    const { fields, tabs, sections } = payload || {};
    let hidden = 0;
    (fields || []).forEach(name => {
      try {
        const control = Xrm.Page.getControl(name);
        if (control && control.setVisible) { control.setVisible(false); hidden++; }
      } catch (_) {}
    });
    (tabs || []).forEach(name => {
      try {
        const tab = Xrm.Page.ui.tabs.get(name);
        if (tab && tab.setVisible) { tab.setVisible(false); hidden++; }
      } catch (_) {}
    });
    (sections || []).forEach(s => {
      try {
        const tab = Xrm.Page.ui.tabs.get(s.tab);
        const sec = tab && tab.sections.get(s.name);
        if (sec && sec.setVisible) { sec.setVisible(false); hidden++; }
      } catch (_) {}
    });
    return { hidden };
  } catch (e) {
    return { error: e.message };
  }
}

function getSubgridInfo(subgridName) {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page) return { error: 'Xrm.Page not available.' };
    const ctrl = Xrm.Page.getControl(subgridName);
    if (!ctrl) return { error: 'Subgrid control not found: ' + subgridName };
    // getViewSelector() can be null for associated subgrids or subgrids not yet loaded
    let viewId = null, viewLabel = null;
    try {
      const vs = ctrl.getViewSelector ? ctrl.getViewSelector() : null;
      if (vs) {
        const cv = vs.getCurrentView();
        viewId    = cv ? cv.id   : null;
        viewLabel = cv ? cv.name : null;
      }
    } catch (_) {}
    const targetEntity = ctrl.getEntityName ? ctrl.getEntityName() : null;
    let fetchXml = null;
    try { fetchXml = ctrl.getFetchXml ? ctrl.getFetchXml() : null; } catch (_) {}
    return {
      logicalName: subgridName,
      targetEntity,
      viewId: viewId ? viewId.replace(/[{}]/g, '') : null,
      viewLabel,
      fetchXml,
    };
  } catch (e) {
    return { error: e.message };
  }
}

// Enumerate every attribute bound to the form's entity — logical name, current
// value (formatted for lookups/optionsets/dates) and whether it's dirty since
// load/save. Powers both the "Valores del Registro" dump and the "Sin guardar"
// diagnostic (isDirty per-attribute is exactly what drives Dynamics' own
// unsaved-changes indicator).
function getAllFieldValues() {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
      return { error: 'Xrm.Page is not ready. The form may still be loading — try again in a moment.' };
    }
    const fields = [];
    Xrm.Page.data.entity.attributes.forEach(attr => {
      let name = null;
      try { name = attr.getName(); } catch (_) {}
      if (!name) return;
      let type = null;
      try { type = attr.getAttributeType(); } catch (_) {}
      let isDirty = false;
      try { isDirty = attr.getIsDirty(); } catch (_) {}
      let value = null;
      try {
        const raw = attr.getValue();
        if (raw === null || raw === undefined) {
          value = null;
        } else if (type === 'lookup') {
          value = raw.map(l => `${l.name || ''} [${l.entityType || ''}:${(l.id || '').replace(/[{}]/g, '')}]`).join('; ');
        } else if (type === 'datetime') {
          value = raw instanceof Date ? raw.toISOString() : String(raw);
        } else if (type === 'optionset' || type === 'multiselectoptionset') {
          let text = null;
          try { text = attr.getText(); } catch (_) {}
          value = Array.isArray(text) ? text.join(', ') : (text != null ? text : (Array.isArray(raw) ? raw.join(', ') : String(raw)));
        } else {
          value = String(raw);
        }
      } catch (e) {
        value = '⚠ ' + e.message;
      }
      fields.push({ logicalName: name, type, value, isDirty });
    });
    fields.sort((a, b) => a.logicalName.localeCompare(b.logicalName));
    let entityIsDirty = null;
    try { entityIsDirty = Xrm.Page.data.entity.getIsDirty(); } catch (_) {}
    return { fields, entityIsDirty };
  } catch (e) {
    return { error: e.message };
  }
}

// Phase 5 — Logical Name Overlay: enumerate all control names from Xrm.Page
function getFormControlNames() {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page) return { error: 'Xrm.Page not available.' };
    const controls = [];
    Xrm.Page.ui.controls.forEach(ctrl => {
      try { const n = ctrl.getName(); if (n) controls.push(n); } catch (_) {}
    });
    return { controls };
  } catch (e) {
    return { error: e.message };
  }
}

// Stub — name used to dispatch to background.js PAGE_FUNCTIONS registry.
// Actual execution happens in MAIN world via chrome.scripting.executeScript.
function getClientUrl() { /* background only */ }

// Execute a page-context function in the MAIN world by sending its name to the
// background service worker, which calls chrome.scripting.executeScript.
// This avoids inline <script> injection which Dynamics' CSP blocks.
function runInPageContext(fn, args) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ error: 'Xrm no respondió — intentá reabrir el panel lateral en un formulario completamente cargado.' });
    }, 5000);
    chrome.runtime.sendMessage(
      { action: 'runInPage', fnName: fn.name, args: args || [] },
      (result) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          resolve({ error: chrome.runtime.lastError.message });
        } else {
          resolve(result || { error: 'Sin resultado' });
        }
      }
    );
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// PHASE 4 — SPA NAVIGATION  (500ms poll catches URL changes without page reload)
// ══════════════════════════════════════════════════════════════════════════════

function initSpaNavigation() {
  let lastUrl = window.location.href;
  setInterval(() => {
    const url = window.location.href;
    if (url !== lastUrl) { lastUrl = url; handleNavigationChange(); }
  }, 500);
  window.addEventListener('popstate', handleNavigationChange);
}

function handleNavigationChange() {
  const newKey = getNavKey();
  if (newKey === state.navKey) return;
  state.navKey = newKey;
  const newCtx = detectContext();
  cancelPickingQuiet();
  state.context = newCtx;
  state.settingsOpen = false;
  state.formInfo = null;
  state.formInfoError = null;
  state.fieldResult = null;
  state.subgridResult = null;
  state.unlockResult = null;
  state.showHiddenFieldsResult = null;
  state.relatedTablesResult = null;
  state.fieldDepsResult = null;
  state.pluginChainResult = null;
  state.solutionInfo = null;
  state.solutionCompsResult = null;
  state.missingDepsResult = null;
  state.businessRulesResult = null;
  state.viewResult = null;
  state.workflowResult = null;
  state.formXmlResult = null;
  state.entityMetadataResult = null;
  state.formSummaryResult = null;
  state.inlineFieldDeps = null;
  state.fieldValuesResult = null;
  state.unsavedDiffResult = null;
  state.compareRecordsResult = null;
  // Injected overlay labels are gone after SPA DOM swap — clean our reference set
  removeLogicalNameLabels();
  tryResolveOrgUrl();
  if (state.sidebarOpen) {
    renderSidebar();
    if (newCtx === 'form') {
      tryAutoLoadFormInfo(500);
      // Re-apply logical name overlay after the new form DOM settles
      if (state.logicalNamesVisible) setTimeout(() => applyLogicalNameOverlay(), 1200);
    }
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// PHASE 4 — ORG URL FOR make.powerapps.com
// ══════════════════════════════════════════════════════════════════════════════

async function tryResolveOrgUrl() {
  if (!window.location.host.includes('make.powerapps.com')) return;
  const result = await runInPageContext(getClientUrl, []);
  const url = result && result.url;
  if (url && url.includes('dynamics.com')) {
    if (window.XrmInspectAPI && window.XrmInspectAPI.setOrgBaseUrl) {
      window.XrmInspectAPI.setOrgBaseUrl(url);
    }
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// PHASE 4 — FIELD PICK HOVER HIGHLIGHT  (outline on hover during pick mode)
// ══════════════════════════════════════════════════════════════════════════════

let _pickHoveredEl = null;

function enablePickHoverHighlight() {
  if (!document.getElementById('xrminspect-hl-style')) {
    const s = document.createElement('style');
    s.id = 'xrminspect-hl-style';
    s.textContent =
      '.xrminspect-hover{outline:2px solid rgba(59,130,246,.6)!important;outline-offset:2px!important;}' +
      '.xrminspect-selected{outline:2px solid rgba(99,102,241,.9)!important;outline-offset:2px!important;}';
    document.head.appendChild(s);
  }
  document.addEventListener('mouseover', _onPickHover, true);
  document.addEventListener('mouseout',  _onPickHoverOut, true);
}

function disablePickHoverHighlight() {
  document.removeEventListener('mouseover', _onPickHover, true);
  document.removeEventListener('mouseout',  _onPickHoverOut, true);
  if (_pickHoveredEl) {
    _pickHoveredEl.classList.remove('xrminspect-hover');
    _pickHoveredEl = null;
  }
}

// ── Pick mode UX helpers ─────────────────────────────────────────────────────

// Crosshair cursor across entire page during pick mode
function showPickCursor() {
  if (document.getElementById('xrminspect-cursor-style')) return;
  const s = document.createElement('style');
  s.id = 'xrminspect-cursor-style';
  s.textContent = 'body * { cursor: crosshair !important; }';
  document.head.appendChild(s);
}

function removePickCursor() {
  const el = document.getElementById('xrminspect-cursor-style');
  if (el) el.remove();
}

// ESC key cancels any active pick mode
function _onPickEsc(e) {
  if (e.key === 'Escape') cancelPicking();
}

function _onPickHover(e) {
  const host = document.getElementById('xrminspect-host');
  if (host && host.contains(e.target)) return;
  if (_pickHoveredEl) _pickHoveredEl.classList.remove('xrminspect-hover');
  _pickHoveredEl = e.target;
  e.target.classList.add('xrminspect-hover');
}

function _onPickHoverOut(e) {
  if (_pickHoveredEl === e.target) {
    e.target.classList.remove('xrminspect-hover');
    _pickHoveredEl = null;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// PHASE 4 — RESIZE HANDLE  (drag left edge of sidebar, 280–600 px)
// ══════════════════════════════════════════════════════════════════════════════

function createResizeHandle() {
  const host = document.getElementById('xrminspect-host');
  if (!host) return null;
  const handle = document.createElement('div');
  handle.id = 'xrminspect-resize-handle';
  document.body.appendChild(handle);

  const MIN = 280, MAX = 800, KEY = 'xrmInspectW';
  try {
    const saved = parseInt(localStorage.getItem(KEY) || '380', 10);
    if (saved >= MIN && saved <= MAX) host.style.setProperty('--sidebar-width', saved + 'px');
  } catch (_) {}
  // Position handle at current sidebar width so it's ready when sidebar opens
  handle.style.right = host.offsetWidth + 'px';

  let dragging = false, startX = 0, startW = 0;

  handle.addEventListener('mousedown', (e) => {
    dragging = true; startX = e.clientX; startW = host.offsetWidth;
    handle.classList.add('dragging');
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const newW = Math.max(MIN, Math.min(MAX, startW + (startX - e.clientX)));
    host.style.setProperty('--sidebar-width', newW + 'px');
    handle.style.right = newW + 'px';
  });

  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('dragging');
    document.body.style.userSelect = '';
    try { localStorage.setItem(KEY, host.offsetWidth); } catch (_) {}
  });

  return handle;
}

// ══════════════════════════════════════════════════════════════════════════════
// COMPONENT TYPE CONSTANTS
// ══════════════════════════════════════════════════════════════════════════════

const COMP_TYPE = {
  1:  { name: 'Entidad',              group: 'other',   icon: '🗃️' },
  2:  { name: 'Campo',               group: 'other',   icon: '🏷️' },
  3:  { name: 'Relación',            group: 'other',   icon: '🔗' },
  20: { name: 'Paso SDK',            group: 'plugins', icon: '🔌' },
  23: { name: 'Ensamblado Plugin',   group: 'plugins', icon: '🔌' },
  24: { name: 'Tipo de Plugin',      group: 'plugins', icon: '🔌' },
  26: { name: 'Formulario',          group: 'forms',   icon: '📋' },
  28: { name: 'Vista (Saved Query)', group: 'views',   icon: '👁️' },
  29: { name: 'Workflow / Flow',     group: 'flows',   icon: '🔁' },
  44: { name: 'Regla de Negocio',    group: 'rules',   icon: '📜' },
  48: { name: 'Reporte',             group: 'other',   icon: '📊' },
  55: { name: 'Recurso Web',         group: 'other',   icon: '🌐' },
  60: { name: 'Formulario Sistema',  group: 'forms',   icon: '📋' },
  61: { name: 'Vista',               group: 'views',   icon: '👁️' },
  62: { name: 'Vista de Usuario',    group: 'views',   icon: '👁️' },
  71: { name: 'Gráfico',             group: 'views',   icon: '📊' },
  80: { name: 'Ensamblado Plugin',   group: 'plugins', icon: '🔌' },
  81: { name: 'Canvas App',          group: 'flows',   icon: '📱' },
  89: { name: 'Referencia Conexión', group: 'flows',   icon: '🔗' },
  91: { name: 'API Personalizada',   group: 'plugins', icon: '⚡' },
};

// Component type names for the solutioncomponents entity (different numbering from COMP_TYPE)
const SOL_COMP_TYPE = {
  1:   { name: 'Entidad',             icon: '🗃️' },
  2:   { name: 'Atributo',            icon: '🏷️' },
  3:   { name: 'Relación',            icon: '🔗' },
  4:   { name: 'Opción Global',       icon: '📋' },
  9:   { name: 'Recurso Artículo',    icon: '📄' },
  11:  { name: 'SDK Message',         icon: '📨' },
  12:  { name: 'SDK Msg Filter',      icon: '🔍' },
  22:  { name: 'Regla Conversión',    icon: '📜' },
  23:  { name: 'Ensamblado Plugin',   icon: '🔌' },
  24:  { name: 'Tipo de Plugin',      icon: '🔌' },
  26:  { name: 'Formulario Sistema',  icon: '📋' },
  29:  { name: 'Vista',               icon: '👁️' },
  36:  { name: 'Dashboard',           icon: '📊' },
  44:  { name: 'Regla de Negocio',    icon: '📜' },
  47:  { name: 'Regla Duplicados',    icon: '🔍' },
  55:  { name: 'Recurso Web',         icon: '🌐' },
  60:  { name: 'Gráfico',             icon: '📊' },
  61:  { name: 'Metadatos App',       icon: '📱' },
  62:  { name: 'Cinta de Opciones',   icon: '🎀' },
  65:  { name: 'Jerarquía',           icon: '🌳' },
  70:  { name: 'Perfil Seg. Campo',   icon: '🔒' },
  80:  { name: 'Ensamblado Plugin',   icon: '🔌' },
  81:  { name: 'Canvas App',          icon: '📱' },
  90:  { name: 'Ensamblado Plugin',   icon: '🔌' },
  91:  { name: 'Paso de Plugin',      icon: '🔌' },
  92:  { name: 'Tipo de Plugin',      icon: '🔌' },
  95:  { name: 'Endpoint Servicio',   icon: '🔗' },
  154: { name: 'Control PCF',         icon: '⚡' },
  300: { name: 'Canvas App',          icon: '📱' },
  301: { name: 'Conector',            icon: '🔗' },
  302: { name: 'Conector',            icon: '🔗' },
  380: { name: 'Flow / Proceso',      icon: '🔁' },
};

const DEP_GROUPS = [
  { key: 'flows',   label: '🔁 Flows & Power Automate' },
  { key: 'plugins', label: '🔌 Plugins y Pasos SDK' },
  { key: 'forms',   label: '📋 Formularios' },
  { key: 'views',   label: '👁️ Vistas' },
  { key: 'rules',   label: '📜 Reglas de Negocio' },
  { key: 'other',   label: '📦 Otros Componentes' },
];

const PLUGIN_STAGE = {
  10: { label: 'Pre-Validación',     cls: 'PreValidation' },
  20: { label: 'Pre-Operación',      cls: 'PreOperation'  },
  30: { label: 'Operación Principal',cls: 'PostOperation' },
  40: { label: 'Post-Operación',     cls: 'PostOperation' },
};

// ══════════════════════════════════════════════════════════════════════════════
// SIDEBAR STYLES  (shadow DOM — isolated from Dynamics CSS)
// ══════════════════════════════════════════════════════════════════════════════

const SIDEBAR_STYLES = `
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :host { all: initial; display: block; height: 100%; }

    /* ── Panel shell ── */
    .panel {
      height: 100vh; background: #141720; border-left: 1px solid #252a3d;
      display: flex; flex-direction: column;
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      font-size: 13px; color: #e2e8f0;
      box-shadow: -8px 0 40px rgba(0,0,0,0.5); overflow: hidden;
    }

    /* ── Header ── */
    .header {
      display: flex; align-items: center; gap: 10px;
      padding: 14px 16px; background: #0f1219;
      border-bottom: 1px solid #252a3d; flex-shrink: 0;
    }
    .logo {
      width: 32px; height: 32px;
      background: linear-gradient(135deg, #3b82f6, #7c3aed);
      border-radius: 8px; display: flex; align-items: center;
      justify-content: center; font-weight: 700; font-size: 13px;
      color: #fff; flex-shrink: 0;
    }
    .header-text { flex: 1; }
    .header-title { font-weight: 700; font-size: 15px; color: #f1f5f9; }
    .ctx-badge {
      font-size: 10px; font-weight: 600;
      padding: 2px 8px; border-radius: 12px; letter-spacing: 0.4px;
    }
    .ctx-form     { background:#1e3a5f; color:#60a5fa; }
    .ctx-solution { background:#1e3f2e; color:#4ade80; }
    .ctx-view     { background:#2d1f3f; color:#c084fc; }
    .ctx-workflow { background:#3a2008; color:#fb923c; }
    .ctx-default  { background:#1e2130; color:#94a3b8; }
    .btn-close {
      width: 28px; height: 28px; border: none; cursor: pointer;
      background: #1e2130; color: #94a3b8; border-radius: 6px;
      display: flex; align-items: center; justify-content: center;
      transition: background 0.15s, color 0.15s; flex-shrink: 0;
      font-size: 14px;
    }
    .btn-close:hover { background: #ef4444; color: #fff; }

    /* ── Quick Copy toolbar ── */
    .quick-copy {
      display: flex; gap: 6px; flex-wrap: wrap;
      padding: 10px 14px; background: #1a1d23;
      border-bottom: 1px solid #252a3d; flex-shrink: 0;
    }
    .qbtn {
      padding: 4px 9px; border-radius: 5px; border: 1px solid #2d3142;
      background: #1e2235; color: #94a3b8; cursor: pointer;
      font-size: 11px; font-family: inherit;
      transition: background 0.12s, color 0.12s;
    }
    .qbtn:hover { background: #2d3557; color: #e2e8f0; }
    .qbtn.copied { background: #163a2a; color: #4ade80; border-color: #16a34a; }

    /* ── Scrollable body ── */
    .body {
      flex: 1; overflow-y: auto; padding: 14px;
      display: flex; flex-direction: column; gap: 12px;
    }
    .body::-webkit-scrollbar { width: 5px; }
    .body::-webkit-scrollbar-track { background: #141720; }
    .body::-webkit-scrollbar-thumb { background: #2d3142; border-radius: 3px; }

    /* ── Cards ── */
    .card { background: #1a1d23; border: 1px solid #252a3d; border-radius: 10px; overflow: hidden; }
    .card-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 10px 14px; background: #1e2235; border-bottom: 1px solid #252a3d;
    }
    .card-title {
      font-weight: 600; font-size: 12px;
      text-transform: uppercase; letter-spacing: 0.6px; color: #94a3b8;
    }
    .card-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }

    /* ── Info rows ── */
    .info-row { display: flex; align-items: flex-start; gap: 8px; }
    .info-label { font-size: 11px; color: #64748b; min-width: 90px; flex-shrink: 0; padding-top: 1px; }
    .info-value { font-size: 13px; color: #e2e8f0; font-family: 'Consolas','Courier New',monospace; word-break: break-all; flex: 1; }
    .info-copy {
      padding: 2px 6px; font-size: 10px; border: 1px solid #2d3142;
      border-radius: 4px; background: #1e2235; color: #94a3b8;
      cursor: pointer; flex-shrink: 0; font-family: inherit;
    }
    .info-copy:hover { background: #2d3557; color: #e2e8f0; }
    .info-copy.copied { background: #163a2a; color: #4ade80; border-color: #16a34a; }
    .scripts-list { display: flex; flex-direction: column; gap: 4px; margin-top: 4px; }
    .script-item {
      font-size: 10px; color: #64748b; font-family: monospace;
      word-break: break-all; background: #141720; padding: 4px 8px; border-radius: 4px;
    }
    .script-item:hover { color: #94a3b8; }

    /* ── Feature buttons ── */
    .feature-section { display: flex; flex-direction: column; gap: 8px; }
    .feature-btn {
      width: 100%; padding: 10px 14px; border-radius: 8px; border: 1px solid #2d3142;
      background: #1e2235; color: #e2e8f0; cursor: pointer;
      font-size: 13px; font-family: inherit; font-weight: 500;
      text-align: left; display: flex; align-items: center; gap: 10px;
      transition: background 0.15s, border-color 0.15s;
    }
    .feature-btn:hover:not(:disabled) { background: #2d3557; border-color: #3b82f6; }
    .feature-btn:disabled { opacity: 0.4; cursor: not-allowed; border-style: dashed; }
    .feature-btn.active { background: #1e3a5f; border-color: #3b82f6; color: #93c5fd; }
    .feature-btn.warn-active { background: #3b2008; border-color: #f97316; color: #fdba74; }
    .feature-icon { font-size: 16px; flex-shrink: 0; }
    .feature-text { flex: 1; }
    .feature-name { font-weight: 600; }
    .feature-desc { font-size: 11px; color: #64748b; margin-top: 1px; }
    .feature-btn:disabled .feature-desc { color: #3d4462; }
    .lock-icon { font-size: 13px; color: #3d4462; }

    /* ── Result panels ── */
    .result-panel {
      background: #0f1219; border: 1px solid #252a3d;
      border-radius: 8px; padding: 12px 14px; display: none;
    }
    .result-panel.visible { display: block; }
    .result-title {
      font-size: 11px; font-weight: 600; text-transform: uppercase;
      letter-spacing: 0.6px; color: #64748b; margin-bottom: 10px;
    }
    .result-row { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 6px; }
    .result-label { font-size: 11px; color: #64748b; min-width: 100px; flex-shrink: 0; padding-top: 1px; }
    .result-value { font-size: 12px; color: #e2e8f0; font-family: monospace; word-break: break-all; flex: 1; }
    .result-copy {
      padding: 2px 6px; font-size: 10px; border: 1px solid #2d3142;
      border-radius: 4px; background: #1e2235; color: #94a3b8;
      cursor: pointer; font-family: inherit; flex-shrink: 0;
    }
    .result-copy:hover { background: #2d3557; color: #e2e8f0; }
    .result-copy.copied { background: #163a2a; color: #4ade80; border-color: #16a34a; }

    /* ── Feedback boxes ── */
    .warn-box {
      background: #3b1f08; border: 1px solid #c2410c;
      border-radius: 6px; padding: 8px 12px;
      font-size: 11px; color: #fb923c; margin-top: 8px; line-height: 1.5;
    }
    .error-box {
      background: #2a1215; border: 1px solid #b91c1c;
      border-radius: 6px; padding: 8px 12px; font-size: 11px; color: #f87171;
    }
    .success-box {
      background: #0f2e1e; border: 1px solid #16a34a;
      border-radius: 6px; padding: 8px 12px; font-size: 11px; color: #4ade80;
    }

    /* ── Handlers list ── */
    .handlers-list { display: flex; flex-direction: column; gap: 4px; margin-top: 4px; }
    .handler-item {
      font-size: 10px; color: #a78bfa; font-family: monospace;
      background: #1a1235; padding: 4px 8px; border-radius: 4px; word-break: break-all;
    }

    /* ── Subgrid action buttons ── */
    .subgrid-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    .subgrid-btn {
      padding: 5px 10px; border-radius: 5px; border: 1px solid #2d3142;
      background: #1e2235; color: #94a3b8; cursor: pointer; font-size: 11px;
      font-family: inherit; transition: background 0.12s;
    }
    .subgrid-btn:hover { background: #2d3557; color: #e2e8f0; }
    .subgrid-btn.copied { background: #163a2a; color: #4ade80; border-color: #16a34a; }

    /* ── Click hint ── */
    .click-hint {
      padding: 10px 14px; background: #1e2a3a; border: 1px dashed #2d4a6d;
      border-radius: 8px; font-size: 12px; color: #60a5fa; text-align: center;
      animation: pulse 1.5s ease-in-out infinite;
    }
    @keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:0.6; } }

    /* ── Phase 2: Spinner ── */
    .spinner-row {
      display: flex; align-items: center; gap: 10px;
      padding: 10px; color: #64748b; font-size: 12px;
    }
    .spinner {
      width: 16px; height: 16px; border: 2px solid #2d3142;
      border-top-color: #3b82f6; border-radius: 50%;
      animation: spin 0.7s linear infinite; flex-shrink: 0;
    }
    @keyframes spin { to { transform: rotate(360deg); } }

    /* ── Phase 2: Dependency groups ── */
    .dep-group { margin-bottom: 6px; }
    .dep-group-header {
      display: flex; align-items: center; gap: 8px;
      padding: 7px 10px; background: #1e2235; border-radius: 7px;
      cursor: pointer; user-select: none; border: 1px solid #252a3d;
    }
    .dep-group-header:hover { background: #252a44; }
    .dep-group-title { font-weight: 600; font-size: 12px; flex: 1; }
    .dep-group-count {
      font-size: 10px; color: #64748b;
      background: #141720; padding: 1px 7px; border-radius: 10px;
    }
    .dep-group-chevron { color: #64748b; font-size: 10px; transition: transform 0.2s; }
    .dep-group-chevron.open { transform: rotate(90deg); }
    .dep-items { display: none; padding-top: 5px; }
    .dep-items.open { display: flex; flex-direction: column; gap: 3px; }
    .dep-item {
      display: flex; align-items: center; gap: 8px;
      padding: 7px 10px; border-radius: 6px;
      border: 1px solid #1e2235; background: #141720;
    }
    .dep-item:hover { border-color: #2d3142; }
    .dep-item-icon { font-size: 13px; flex-shrink: 0; }
    .dep-item-info { flex: 1; min-width: 0; }
    .dep-item-name { font-size: 11px; color: #e2e8f0; word-break: break-all; }
    .dep-item-type { font-size: 10px; color: #64748b; margin-top: 1px; }
    .dep-open-btn {
      padding: 3px 9px; border-radius: 4px; border: 1px solid #2d3142;
      background: #1e2235; color: #60a5fa; cursor: pointer; font-size: 10px;
      font-family: inherit; flex-shrink: 0;
    }
    .dep-open-btn:hover { background: #1e3a5f; border-color: #3b82f6; }
    .dep-empty { font-size: 11px; color: #475569; padding: 4px 10px; font-style: italic; }

    /* ── Phase 2: Plugin chain ── */
    .stage-section { margin-bottom: 10px; }
    .stage-label {
      font-size: 10px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.8px; padding: 3px 8px; border-radius: 4px;
      margin-bottom: 6px; display: inline-block;
    }
    .stage-PreValidation { background: #2a1a3a; color: #c084fc; }
    .stage-PreOperation  { background: #1a2a3a; color: #60a5fa; }
    .stage-PostOperation { background: #1a3a2a; color: #4ade80; }
    .plugin-step {
      background: #141720; border: 1px solid #1e2235;
      border-radius: 6px; padding: 8px 10px; margin-bottom: 5px;
    }
    .plugin-step-name { font-size: 12px; color: #e2e8f0; font-weight: 500; margin-bottom: 4px; }
    .plugin-step-meta { display: flex; gap: 6px; flex-wrap: wrap; }
    .step-tag {
      font-size: 10px; padding: 1px 6px; border-radius: 3px;
      background: #1e2235; color: #94a3b8;
    }
    .step-tag.sync  { background: #1e3a2a; color: #4ade80; }
    .step-tag.async { background: #3a3a1e; color: #fbbf24; }
    .step-tag.msg   { background: #1e2a3a; color: #60a5fa; }

    /* ── Phase 2: Solution components ── */
    .sol-header {
      display: flex; align-items: center; justify-content: space-between;
      margin-bottom: 8px;
    }
    .sol-title { font-size: 12px; font-weight: 600; color: #94a3b8; }
    .sol-count  { font-size: 10px; color: #475569; }
    .sol-filter {
      width: 100%; padding: 6px 10px; background: #1a1d23;
      border: 1px solid #2d3142; border-radius: 6px; color: #e2e8f0;
      font-family: inherit; font-size: 12px; margin-bottom: 8px;
      outline: none;
    }
    .sol-filter:focus { border-color: #3b82f6; }
    .sol-list { display: flex; flex-direction: column; gap: 4px; max-height: 320px; overflow-y: auto; }
    .sol-list::-webkit-scrollbar { width: 4px; }
    .sol-list::-webkit-scrollbar-thumb { background: #2d3142; border-radius: 2px; }
    .sol-comp {
      display: flex; align-items: center; gap: 8px;
      background: #141720; border: 1px solid #1e2235;
      border-radius: 6px; padding: 7px 10px;
    }
    .sol-comp:hover { border-color: #2d3142; }
    .sol-comp-icon { font-size: 14px; flex-shrink: 0; }
    .sol-comp-info { flex: 1; min-width: 0; }
    .sol-comp-name { font-size: 11px; color: #e2e8f0; word-break: break-all; }
    .sol-comp-type { font-size: 10px; color: #64748b; margin-top: 1px; }
    .sol-auto-badge {
      font-size: 9px; padding: 1px 5px; border-radius: 3px;
      background: #2d1f3f; color: #a78bfa; flex-shrink: 0; white-space: nowrap;
    }
    .sol-manual-badge {
      font-size: 9px; padding: 1px 5px; border-radius: 3px;
      background: #1e3f2e; color: #4ade80; flex-shrink: 0; white-space: nowrap;
    }

    /* ── Phase 2: Missing dependencies ── */
    .missing-group { margin-bottom: 8px; }
    .missing-group-label {
      font-size: 10px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.7px; color: #f87171; margin-bottom: 5px; display: block;
    }
    .missing-item {
      background: #2a1215; border: 1px solid #7f1d1d;
      border-radius: 6px; padding: 8px 10px; margin-bottom: 4px;
    }
    .missing-item-name { font-size: 12px; color: #fca5a5; font-weight: 500; }
    .missing-item-detail { font-size: 10px; color: #f87171; margin-top: 3px; line-height: 1.4; }

    /* ── Status bar ── */
    .status-bar {
      padding: 8px 14px; border-top: 1px solid #252a3d;
      background: #0f1219; font-size: 10px; color: #475569; flex-shrink: 0;
    }

    /* ══ Phase 3: Tab navigation ══ */
    .tab-bar {
      display: flex; flex-shrink: 0;
      background: #0f1219; border-bottom: 1px solid #252a3d;
    }
    .tab-btn {
      flex: 1; padding: 10px 6px; border: none; background: transparent;
      color: #64748b; cursor: pointer; font-family: inherit; font-size: 12px;
      font-weight: 500; border-bottom: 2px solid transparent;
      transition: color 0.15s, border-color 0.15s; letter-spacing: 0.2px;
    }
    .tab-btn:hover { color: #94a3b8; }
    .tab-btn.active { color: #60a5fa; border-bottom-color: #3b82f6; }

    /* ══ Phase 3: Query add/edit form ══ */
    .form-section { display: flex; flex-direction: column; gap: 10px; }
    .form-group { display: flex; flex-direction: column; gap: 4px; }
    .form-label { font-size: 11px; color: #64748b; font-weight: 500; letter-spacing: 0.3px; }
    .form-input {
      padding: 7px 10px; background: #1a1d23; border: 1px solid #2d3142;
      border-radius: 6px; color: #e2e8f0; font-family: inherit; font-size: 12px;
      outline: none; width: 100%;
    }
    .form-input:focus { border-color: #3b82f6; }
    .form-textarea {
      padding: 7px 10px; background: #1a1d23; border: 1px solid #2d3142;
      border-radius: 6px; color: #e2e8f0;
      font-family: 'Consolas','Courier New',monospace; font-size: 11px;
      outline: none; width: 100%; resize: vertical; min-height: 130px; line-height: 1.5;
    }
    .form-textarea:focus { border-color: #3b82f6; }
    .form-actions { display: flex; gap: 6px; }
    .btn-primary {
      flex: 1; padding: 8px 12px;
      background: linear-gradient(135deg, #3b82f6, #6d28d9);
      color: #fff; border: none; border-radius: 6px; font-family: inherit;
      font-size: 12px; font-weight: 600; cursor: pointer; transition: opacity 0.15s;
    }
    .btn-primary:hover { opacity: 0.88; }
    .btn-ghost {
      padding: 8px 12px; background: transparent; color: #64748b;
      border: 1px solid #2d3142; border-radius: 6px; font-family: inherit;
      font-size: 12px; cursor: pointer;
    }
    .btn-ghost:hover { background: #1e2235; color: #94a3b8; }

    /* ══ Phase 3: Query list ══ */
    .queries-toolbar {
      display: flex; align-items: center; justify-content: space-between;
      margin-bottom: 8px;
    }
    .queries-title {
      font-size: 11px; font-weight: 700; color: #94a3b8;
      text-transform: uppercase; letter-spacing: 0.7px;
    }
    .btn-add-query {
      padding: 5px 12px; background: #1e3a5f; color: #60a5fa;
      border: 1px solid #1d4ed8; border-radius: 5px; font-family: inherit;
      font-size: 11px; font-weight: 600; cursor: pointer;
    }
    .btn-add-query:hover { background: #1e4a7f; }
    .query-list { display: flex; flex-direction: column; gap: 6px; }
    .query-item {
      background: #1a1d23; border: 1px solid #252a3d;
      border-radius: 8px; overflow: hidden;
    }
    .query-item-header { padding: 10px 12px 6px; }
    .query-item-name { font-size: 13px; font-weight: 600; color: #e2e8f0; }
    .query-item-desc { font-size: 10px; color: #64748b; margin-top: 2px; }
    .query-item-actions { display: flex; gap: 4px; padding: 0 12px 10px; flex-wrap: wrap; }
    .qaction {
      padding: 4px 9px; border-radius: 4px; border: 1px solid #2d3142;
      background: #1e2235; color: #94a3b8; cursor: pointer; font-size: 11px;
      font-family: inherit; transition: background 0.12s, color 0.12s;
    }
    .qaction:hover { background: #2d3557; color: #e2e8f0; }
    .qaction.run { background: #1e3a2a; color: #4ade80; border-color: #166534; }
    .qaction.run:hover { background: #1e4a35; }
    .qaction.del { color: #fca5a5; }
    .qaction.del:hover { background: #2a1215; border-color: #b91c1c; color: #f87171; }
    .qaction.del.confirm { background: #7f1d1d; border-color: #ef4444; color: #fff; }
    .qaction.copied { background: #163a2a; color: #4ade80; border-color: #16a34a; }
    .query-empty {
      text-align: center; padding: 28px 16px; color: #475569;
      font-size: 12px; line-height: 1.7;
    }
    .query-empty strong { display: block; color: #64748b; font-size: 13px; margin-bottom: 4px; }

    /* ══ Phase 3: Results table ══ */
    .results-panel {
      background: #0f1219; border: 1px solid #252a3d;
      border-radius: 8px; overflow: hidden; margin-top: 8px;
    }
    .results-bar {
      display: flex; align-items: center; justify-content: space-between;
      padding: 8px 12px; background: #1e2235; border-bottom: 1px solid #252a3d;
    }
    .results-name { font-size: 11px; font-weight: 600; color: #94a3b8; }
    .results-meta { font-size: 10px; color: #64748b; }
    .results-table-wrap { overflow-x: auto; max-height: 300px; overflow-y: auto; }
    .results-table-wrap::-webkit-scrollbar { width: 4px; height: 4px; }
    .results-table-wrap::-webkit-scrollbar-thumb { background: #2d3142; border-radius: 2px; }
    .results-table {
      border-collapse: collapse; font-size: 11px;
      font-family: 'Consolas','Courier New',monospace; width: 100%;
    }
    .results-table th {
      background: #141720; color: #64748b; font-weight: 600; padding: 5px 8px;
      text-align: left; white-space: nowrap; border-bottom: 1px solid #252a3d;
      position: sticky; top: 0; z-index: 1;
    }
    .results-table td {
      padding: 5px 8px; color: #e2e8f0; border-bottom: 1px solid #1a1d23;
      max-width: 200px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .results-table tr:hover td { background: #1a1d23; }
    .results-table .null-val { color: #3d4462; font-style: italic; }
    .results-paginate {
      padding: 6px 12px; font-size: 10px; color: #64748b;
      border-top: 1px solid #252a3d; background: #141720;
    }
    .results-close {
      padding: 2px 7px; font-size: 10px; border: 1px solid #2d3142;
      border-radius: 4px; background: transparent; color: #64748b;
      cursor: pointer; font-family: inherit;
    }
    .results-close:hover { background: #1e2235; color: #94a3b8; }

    /* ══ Phase 4: entity badge + settings button ══ */
    .header-ctx { font-size: 10px; color: #64748b; margin-top: 2px; display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
    .entity-badge {
      font-size: 10px; color: #a78bfa;
      background: #2d1f3f; padding: 1px 7px; border-radius: 10px;
    }
    .btn-settings {
      width: 28px; height: 28px; border: none; cursor: pointer;
      background: #1e2130; color: #64748b; border-radius: 6px;
      display: flex; align-items: center; justify-content: center;
      transition: background 0.15s, color 0.15s; flex-shrink: 0;
      font-size: 14px; margin-right: 4px;
    }
    .btn-settings:hover  { background: #2d3142; color: #94a3b8; }
    .btn-settings.active { background: #1e2a3a; color: #60a5fa; }

    /* ══ Phase 4: settings overlay ══ */
    .settings-overlay {
      background: #1a1d23; border-bottom: 1px solid #252a3d;
      padding: 10px 14px; flex-shrink: 0;
    }
    .settings-ov-title {
      font-size: 10px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.7px; color: #475569; margin-bottom: 6px;
    }
    .settings-ov-row {
      display: flex; justify-content: space-between; align-items: center;
      padding: 4px 0; font-size: 11px;
    }
    .settings-ov-label { color: #64748b; }
    .settings-ov-value { color: #60a5fa; font-family: monospace; font-size: 10px; }

    /* ══ Phase 4: result card border-left accent colours ══ */
    .result-panel.border-blue   { border-left: 3px solid #3b82f6; }
    .result-panel.border-purple { border-left: 3px solid #8b5cf6; }
    .result-panel.border-orange { border-left: 3px solid #f97316; }
    .result-panel.border-teal   { border-left: 3px solid #14b8a6; }

    /* ══ Phase 4: last run timestamp ══ */
    .query-item-last-run { font-size: 10px; color: #475569; margin-top: 3px; }

    /* ══ Phase 4: expandable result cell ══ */
    .cell-expand-btn {
      padding: 0 3px; font-size: 9px; background: transparent;
      border: none; color: #475569; cursor: pointer;
      vertical-align: middle; margin-left: 2px; line-height: 1;
    }
    .cell-expand-btn:hover { color: #64748b; }

    /* ══ Phase 4: query empty state ══ */
    .query-empty-icon { font-size: 32px; margin-bottom: 6px; opacity: 0.45; }

    /* ══ Phase 4: CSV copy button in results bar ══ */
    .results-csv {
      padding: 2px 7px; font-size: 10px; border: 1px solid #2d3142;
      border-radius: 4px; background: transparent; color: #64748b;
      cursor: pointer; font-family: inherit;
    }
    .results-csv:hover  { background: #1e2235; color: #94a3b8; }
    .results-csv.copied { background: #163a2a; color: #4ade80; border-color: #16a34a; }

    /* ══ Phase 4: running query state ══ */
    .qaction.running { opacity: 0.7; }

    /* ══ Phase 4: query saved flash ══ */
    .query-saved-flash {
      padding: 6px 12px; background: #0f2e1e; border: 1px solid #16a34a;
      border-radius: 6px; font-size: 11px; color: #4ade80; margin-bottom: 8px;
    }

    /* ══ Phase 5: OptionSet values table ══ */
    .options-section { margin-top: 10px; }
    .options-toggle {
      display: flex; align-items: center; gap: 6px; cursor: pointer;
      font-size: 11px; font-weight: 600; color: #64748b; padding: 4px 0; user-select: none;
    }
    .options-toggle:hover { color: #94a3b8; }
    .options-chevron { font-size: 10px; transition: transform 0.2s; }
    .options-chevron.open { transform: rotate(90deg); }
    .options-body { display: none; margin-top: 4px; }
    .options-body.open { display: block; }
    .options-table { width: 100%; border-collapse: collapse; font-size: 11px; font-family: 'Consolas','Courier New',monospace; }
    .options-table th { color: #475569; font-weight: 600; padding: 3px 6px; text-align: left; border-bottom: 1px solid #1e2235; }
    .options-table td { padding: 3px 6px; color: #e2e8f0; border-bottom: 1px solid #141720; }
    .options-table tr:hover td { background: #1a1d23; }
    .options-copy { padding: 1px 5px; font-size: 9px; border: 1px solid #2d3142; border-radius: 3px; background: #1e2235; color: #94a3b8; cursor: pointer; font-family: inherit; }
    .options-copy:hover { background: #2d3557; color: #e2e8f0; }
    .options-copy.copied { background: #163a2a; color: #4ade80; border-color: #16a34a; }

    /* ══ Phase 5: Business Rule cards ══ */
    .biz-rule-card { background: #141720; border: 1px solid #1e2235; border-radius: 6px; padding: 8px 10px; margin-bottom: 6px; }
    .biz-rule-header { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; flex-wrap: wrap; }
    .biz-rule-name { font-size: 12px; color: #e2e8f0; font-weight: 500; flex: 1; min-width: 0; word-break: break-word; }
    .biz-rule-status { font-size: 10px; padding: 1px 6px; border-radius: 3px; font-weight: 600; flex-shrink: 0; }
    .biz-rule-status.active { background: #1e3f2e; color: #4ade80; }
    .biz-rule-status.draft  { background: #1e2235; color: #64748b; }
    .biz-rule-meta { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 2px; }

    /* ══ Phase 5: Query toolbar import/export ══ */
    .queries-iobar { display: flex; gap: 4px; align-items: center; }
    .btn-io {
      padding: 4px 9px; border-radius: 4px; border: 1px solid #2d3142;
      background: #1e2235; color: #64748b; cursor: pointer; font-size: 11px;
      font-family: inherit; transition: background 0.12s, color 0.12s;
    }
    .btn-io:hover { background: #2d3557; color: #e2e8f0; }

    /* ══ Phase 6: Collapsible sections ══ */
    .collapsible-section { margin-bottom: 4px; }
    .section-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 8px 12px; background: rgba(255,255,255,0.05); border-radius: 6px;
      cursor: pointer; font-size: 11px; font-weight: 600; letter-spacing: 0.08em;
      color: #94a3b8; text-transform: uppercase; margin-bottom: 4px; user-select: none;
    }
    .section-header:hover { background: rgba(255,255,255,0.08); }
    .section-chevron { transition: transform 0.2s; font-size: 13px; }
    .section-header.collapsed .section-chevron { transform: rotate(-90deg); }
    .section-content { margin-bottom: 8px; }
    .section-content.collapsed { display: none; }

    /* ══ Phase 6: Form Info card redesign ══ */
    .form-info-card {
      background: #1a1d23; border: 1px solid #252a3d; border-left: 3px solid #6366f1;
      border-radius: 10px; overflow: hidden; margin-bottom: 8px;
    }
    .form-info-entity-row {
      display: flex; align-items: center; justify-content: space-between; padding: 10px 14px 4px;
    }
    .form-info-entity-name { font-size: 15px; font-weight: 700; color: #f1f5f9; font-family: 'Consolas','Courier New',monospace; }
    .form-info-entity-link {
      padding: 3px 8px; font-size: 11px; border: 1px solid #2d3142; border-radius: 4px;
      background: #1e2235; color: #60a5fa; cursor: pointer; flex-shrink: 0; font-family: inherit;
    }
    .form-info-entity-link:hover { background: #1e3a5f; }
    .form-info-form-label { font-size: 12px; color: #64748b; padding: 0 14px 8px; }
    .form-info-divider { border: none; border-top: 1px solid #252a3d; margin: 0; }
    .form-info-rows { padding: 8px 14px; display: flex; flex-direction: column; gap: 5px; }
    .form-info-row { display: flex; align-items: center; gap: 6px; }
    .form-info-row-label { font-size: 11px; color: #64748b; min-width: 75px; flex-shrink: 0; }
    .form-info-row-value {
      font-size: 12px; color: #e2e8f0; font-family: 'Consolas','Courier New',monospace;
      flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .form-info-actions {
      display: flex; flex-wrap: wrap; gap: 4px; padding: 6px 14px 8px;
      border-top: 1px solid #252a3d;
    }
    .form-info-btn {
      padding: 4px 8px; font-size: 11px; border: 1px solid #2d3142; border-radius: 5px;
      background: #1e2235; color: #94a3b8; cursor: pointer; font-family: inherit;
      transition: background 0.12s, color 0.12s; white-space: nowrap;
    }
    .form-info-btn:hover:not(:disabled) { background: #2d3557; color: #e2e8f0; }
    .form-info-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .form-info-btn.copied { background: #163a2a; color: #4ade80; border-color: #16a34a; }

    /* ══ Phase 6: XML panel ══ */
    .xml-panel { background: #0f1219; border: 1px solid #252a3d; border-radius: 8px; overflow: hidden; margin-top: 6px; }
    .xml-panel-bar {
      display: flex; align-items: center; justify-content: space-between;
      padding: 6px 10px; background: #1e2235; border-bottom: 1px solid #252a3d;
      font-size: 11px; color: #94a3b8;
    }
    .xml-panel pre {
      margin: 0; padding: 10px;
      font-family: 'Consolas','Courier New',monospace; font-size: 10px; color: #a5b4fc;
      overflow-x: auto; max-height: 300px; overflow-y: auto;
      white-space: pre-wrap; word-break: break-all;
    }
    .xml-panel pre::-webkit-scrollbar { width: 4px; height: 4px; }
    .xml-panel pre::-webkit-scrollbar-thumb { background: #2d3142; border-radius: 2px; }

    /* ══ Phase 6: Metadata table ══ */
    .meta-search {
      width: 100%; padding: 6px 10px; background: #1a1d23; border: 1px solid #2d3142;
      border-radius: 6px; color: #e2e8f0; font-family: inherit; font-size: 12px;
      margin-bottom: 6px; outline: none;
    }
    .meta-search:focus { border-color: #3b82f6; }
    .meta-section-title {
      font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.7px;
      color: #64748b; margin: 8px 0 4px; display: block;
    }
    .meta-table { width: 100%; border-collapse: collapse; font-size: 11px; }
    .meta-table th { color: #475569; font-weight: 600; padding: 3px 6px; text-align: left; border-bottom: 1px solid #1e2235; }
    .meta-table td { padding: 3px 6px; color: #e2e8f0; border-bottom: 1px solid #141720; font-family: 'Consolas','Courier New',monospace; font-size: 10px; }
    .meta-table tr:hover td { background: #1a1d23; }
    .meta-custom { color: #a5b4fc !important; }
    .meta-required { color: #fca5a5 !important; }
  `;

// ══════════════════════════════════════════════════════════════════════════════
// STATE
// ══════════════════════════════════════════════════════════════════════════════

const state = {
  context: detectContext(),
  navKey: getNavKey(),
  sidebarOpen: false,
  // picking modes
  pickingField: false,
  pickingUnlock: false,
  pickingSubgrid: false,
  pickingDeps: false,
  // Phase 1 results
  formInfo: null,
  fieldResult: null,
  subgridResult: null,
  unlockResult: null,
  // Phase 2 results
  fieldDepsResult: null,
  pluginChainResult: null,
  solutionInfo: null,       // { id, name, uniquename, friendlyname }
  solutionCompsResult: null,
  missingDepsResult: null,
  // Phase 3 — My Queries
  activeTab: 'inspector',   // 'inspector' | 'queries'
  queries: [],              // array of { id, name, description, fetchXml, createdAt }
  queriesLoaded: false,     // true once chrome.storage has been read
  editingQuery: null,       // null = list view; {} = new; { ...query } = editing
  queryResults: null,       // current result panel data
  runningQueryId: null,     // ID of query currently executing
  confirmDeleteId: null,    // ID of query awaiting delete confirmation
  // Phase 4
  settingsOpen: false,
  queryLastRunAt: {},       // { [queryId]: timestamp } — session only, not persisted
  querySavedFlash: false,   // true for 1.5s after a new query is saved
  // Phase 5
  businessRulesResult: null,
  logicalNamesVisible: false, // Logical Name Overlay toggle — persists across SPA nav
  queryImportMsg: null,       // brief import confirmation message
  viewResult: null,           // View Tools fetch result
  workflowResult: null,       // Workflow Tools fetch result
  // Phase 6 — Collapsible sections + new panels
  sectionStates: (() => {
    try { const s = sessionStorage.getItem('xrmInspectSections'); if (s) return JSON.parse(s); } catch (_) {}
    return { info: true, inspectors: true, dependencies: false, utilities: false };
  })(),
  formInfoError: null,
  formXmlResult: null,
  entityMetadataResult: null,
  formSummaryResult: null,  // "Resumen del Formulario" — { tabs, subgrids } parsed from FormXML
  inlineFieldDeps: null,
  fieldValuesResult: null,   // "Ver Valores del Registro" — full attribute/value dump
  unsavedDiffResult: null,   // "¿Por qué dice Sin guardar?" — dirty-field diagnostic
  compareRecordsResult: null, // "Comparar Registros (DEV vs PROD)" — { entityName, fieldNames, records } | { error }
  showHiddenFieldsResult: null, // "Mostrar Campos Ocultos" — { shown, fields } | { error }
  relatedTablesResult: null, // "Tablas para Rol de Seguridad" — { lookups, subgrids } | { error }
  // Validaciones tab
  validationsEditingId: null,   // null=list | 'new' | <id>=editing
  validationsRunningId: null,   // null | 'all' | <id>
  validationsRunSummary: null,  // null | { ok, errors, apiErrors }
};

// ══════════════════════════════════════════════════════════════════════════════
// DOM HELPERS
// ══════════════════════════════════════════════════════════════════════════════

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (typeof v === 'boolean') { if (v) el.setAttribute(k, ''); else el.removeAttribute(k); }
      else el.setAttribute(k, v);
    }
  }
  for (const c of children) {
    if (c == null) continue;
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

function copyText(text, btn) {
  function flash() {
    const orig = btn.textContent;
    btn.textContent = '✓';
    btn.classList.add('copied');
    setTimeout(() => { btn.textContent = orig; btn.classList.remove('copied'); }, 1500);
  }
  navigator.clipboard.writeText(text).then(flash).catch(() => {
    // Fallback for shadow DOM / restricted clipboard contexts
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try { document.execCommand('copy'); } catch (_) {}
    document.body.removeChild(ta);
    flash();
  });
}

// Pretty-print a minified XML string (FetchXML/LayoutXML come back from the
// Web API as one line) — collapses any existing whitespace between tags
// first so re-formatting is idempotent, then re-indents by nesting depth.
function formatXml(xml) {
  if (!xml) return xml;
  try {
    const PADDING = '  ';
    const collapsed = xml.trim().replace(/>\s+</g, '><');
    const withBreaks = collapsed.replace(/(>)(<)(\/*)/g, '$1\n$2$3');
    let pad = 0;
    return withBreaks.split('\n').map(node => {
      let indent = 0;
      if (/^<\/\w/.test(node)) {
        if (pad !== 0) pad -= 1;
      } else if (/^<\w[^>]*[^/]>.*$/.test(node) && !/<\/\w[^>]*>$/.test(node)) {
        indent = 1;
      }
      const line = PADDING.repeat(pad) + node;
      pad += indent;
      return line;
    }).join('\n');
  } catch (_) {
    return xml;
  }
}

// Small "✕" pinned to a result panel's top-right corner, added unconditionally
// before any loading/error/success branching so it's there in every state —
// most of these panels previously only closed by scrolling back up and
// re-clicking whatever button opened them, which wasn't obvious.
function resultCloseButton(onClose) {
  const btn = h('button', { class: 'results-close', title: 'Cerrar' }, '✕');
  btn.addEventListener('click', onClose);
  return h('div', { style: 'display:flex;justify-content:flex-end;margin:-4px -4px 6px 0;' }, btn);
}

function contextLabel(ctx) {
  return { form: 'Formulario', solution: 'Solución', view: 'Vista', workflow: 'Workflow', default: 'Dynamics' }[ctx] || 'Desconocido';
}

function spinner(msg) {
  return h('div', { class: 'spinner-row' },
    h('div', { class: 'spinner' }),
    document.createTextNode(msg || 'Cargando…')
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// FAB (floating action button)
// ══════════════════════════════════════════════════════════════════════════════

function createFAB() {
  const FAB_POS_KEY    = 'xrmInspectFabPos';
  const FAB_HIDDEN_KEY = 'xrmInspectFabHidden';

  const wrap = document.createElement('div');
  wrap.id = 'xrminspect-fab-wrap';

  const closeBtn = document.createElement('button');
  closeBtn.id = 'xrminspect-fab-close';
  closeBtn.title = 'Ocultar botón (Alt+X para volver)';
  closeBtn.textContent = '✕';

  const fab = document.createElement('button');
  fab.id = 'xrminspect-fab';
  fab.title = 'Abrir XrmInspect (Alt+X — arrastrar para mover)';
  fab.innerHTML = '<span style="pointer-events:none">Xi</span>';

  wrap.appendChild(closeBtn);
  wrap.appendChild(fab);
  document.body.appendChild(wrap);

  const btnW = () => wrap.offsetWidth  || 52;
  const btnH = () => wrap.offsetHeight || 52;

  function clampPos(x, y) {
    return {
      x: Math.max(0, Math.min(window.innerWidth  - btnW(), x)),
      y: Math.max(0, Math.min(window.innerHeight - btnH(), y)),
    };
  }

  function applyPosition() {
    let x, y;
    try {
      const saved = JSON.parse(localStorage.getItem(FAB_POS_KEY) || 'null');
      if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
        x = saved.x; y = saved.y;
      }
    } catch (_) {}
    if (x === undefined) {
      x = window.innerWidth  - btnW() - 20;
      y = window.innerHeight - btnH() - 20;
    }
    const c = clampPos(x, y);
    wrap.style.left   = c.x + 'px';
    wrap.style.top    = c.y + 'px';
    wrap.style.right  = 'auto';
    wrap.style.bottom = 'auto';
  }

  applyPosition();

  // Restore hidden state
  try {
    if (localStorage.getItem(FAB_HIDDEN_KEY) === 'true') wrap.style.display = 'none';
  } catch (_) {}

  // Re-clamp on viewport resize (DevTools open/close/dock)
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      // Always restore from the last manually-saved position, clamped to current viewport
      let savedX, savedY;
      try {
        const saved = JSON.parse(localStorage.getItem(FAB_POS_KEY) || 'null');
        if (saved && typeof saved.x === 'number') { savedX = saved.x; savedY = saved.y; }
      } catch (_) {}
      // If no saved position, use bottom-right default
      const x = savedX !== undefined ? savedX : (window.innerWidth  - btnW() - 20);
      const y = savedY !== undefined ? savedY : (window.innerHeight - btnH() - 20);
      const c = clampPos(x, y);
      wrap.style.left   = c.x + 'px';
      wrap.style.top    = c.y + 'px';
      wrap.style.right  = 'auto';
      wrap.style.bottom = 'auto';
      // Do NOT persist here — only persist on manual drag
    }, 150);
  });

  // Drag logic
  let dragging = false, dragMoved = false;
  let startX = 0, startY = 0, startLeft = 0, startTop = 0;

  fab.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    dragging  = true;
    dragMoved = false;
    const rect = wrap.getBoundingClientRect();
    startX    = e.clientX;
    startY    = e.clientY;
    startLeft = rect.left;
    startTop  = rect.top;
    wrap.style.left   = rect.left + 'px';
    wrap.style.top    = rect.top  + 'px';
    wrap.style.right  = 'auto';
    wrap.style.bottom = 'auto';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMoved = true;
    if (!dragMoved) return;
    const c = clampPos(startLeft + dx, startTop + dy);
    wrap.style.left = c.x + 'px';
    wrap.style.top  = c.y + 'px';
  });

  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    document.body.style.userSelect = '';
    if (dragMoved) {
      try {
        localStorage.setItem(FAB_POS_KEY, JSON.stringify({
          x: parseInt(wrap.style.left, 10),
          y: parseInt(wrap.style.top,  10),
        }));
      } catch (_) {}
    }
  });

  fab.addEventListener('click', () => {
    if (dragMoved) { dragMoved = false; return; }
    toggleSidebar();
  });

  // Hide button — Alt+X restores
  closeBtn.addEventListener('click', () => {
    wrap.style.display = 'none';
    try { localStorage.setItem(FAB_HIDDEN_KEY, 'true'); } catch (_) {}
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// SIDEBAR  (Shadow DOM)
// ══════════════════════════════════════════════════════════════════════════════

let shadowRoot = null;

function createSidebar() {
  const host = document.createElement('div');
  host.id = 'xrminspect-host';
  document.body.appendChild(host);
  shadowRoot = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = SIDEBAR_STYLES;
  shadowRoot.appendChild(style);
  renderSidebar();
  return host;
}

function renderSidebar() {
  // Every render rebuilds the DOM from scratch, so the scrollable .body is a
  // brand-new element each time — its scrollTop defaults to 0 unless we carry
  // the old one over, which used to yank the panel back to the top on every click.
  const prevBody = shadowRoot.querySelector('.body');
  const prevScrollTop = prevBody ? prevBody.scrollTop : 0;

  while (shadowRoot.children.length > 1) shadowRoot.removeChild(shadowRoot.lastChild);
  shadowRoot.appendChild(buildPanel());

  const nextBody = shadowRoot.querySelector('.body');
  if (nextBody) nextBody.scrollTop = prevScrollTop;
}

function buildPanel() {
  const ctx = state.context;
  return h('div', { class: 'panel' },
    buildHeader(ctx),
    state.settingsOpen ? buildSettingsOverlay() : null,
    buildTabBar(),    // always visible — Inspector | My Queries
    buildBody(ctx)
  );
}

function buildSettingsOverlay() {
  return h('div', { class: 'settings-overlay' },
    h('div', { class: 'settings-ov-title' }, 'Configuración'),
    h('div', { class: 'settings-ov-row' },
      h('span', { class: 'settings-ov-label' }, 'Alternar panel'),
      h('span', { class: 'settings-ov-value' }, 'Alt + X')
    ),
    h('div', { class: 'settings-ov-row' },
      h('span', { class: 'settings-ov-label' }, 'Redimensionar panel'),
      h('span', { class: 'settings-ov-value' }, 'Arrastrar borde izquierdo')
    ),
    h('div', { class: 'settings-ov-row' },
      h('span', { class: 'settings-ov-label' }, 'Versión'),
      h('span', { class: 'settings-ov-value' }, 'XrmInspect v4.0')
    )
  );
}

function buildHeader(ctx) {
  const showEntity = ctx === 'form' && state.formInfo && state.formInfo.entityName;
  return h('div', { class: 'header' },
    h('div', { class: 'logo' }, 'Xi'),
    h('div', { class: 'header-text' },
      h('div', { class: 'header-title' }, 'XrmInspect'),
      h('div', { class: 'header-ctx' },
        h('span', { class: `ctx-badge ctx-${ctx}` }, contextLabel(ctx)),
        showEntity ? h('span', { class: 'entity-badge' }, '📋 ' + state.formInfo.entityName) : null
      )
    ),
    h('button', {
      class: 'btn-settings' + (state.settingsOpen ? ' active' : ''),
      title: 'Configuración',
      onclick: () => { state.settingsOpen = !state.settingsOpen; renderSidebar(); }
    }, '⚙️'),
    h('button', { class: 'btn-close', title: 'Cerrar (Alt+X)', onclick: () => toggleSidebar() }, '✕')
  );
}

function buildQuickCopy() {
  const info = state.formInfo;
  function qBtn(label, getValue) {
    const btn = h('button', { class: 'qbtn' }, label);
    btn.addEventListener('click', () => { const v = getValue(); if (v) copyText(v, btn); });
    return btn;
  }
  return h('div', { class: 'quick-copy' },
    qBtn('Copiar GUID',         () => info && info.recordId),
    qBtn('Copiar Entidad',      () => info && info.entityName),
    qBtn('Copiar ID Formulario',() => info && info.formId),
    qBtn('Copiar URL',          () => window.location.href),
  );
}

function buildBody(ctx) {
  const body = h('div', { class: 'body' });

  // Context-agnostic tabs first
  if (state.activeTab === 'queries') {
    body.appendChild(buildMyQueriesTab());
  } else if (state.activeTab === 'validations') {
    body.appendChild(buildValidationsTab());
  } else {
    // Inspector tab — context-sensitive (Phase 1 + Phase 2)
    if (ctx === 'form') {
      body.appendChild(buildFormFeatureSection());
    } else if (ctx === 'solution') {
      body.appendChild(buildSolutionSection());
    } else if (ctx === 'view') {
      body.appendChild(buildViewSection());
    } else if (ctx === 'workflow') {
      body.appendChild(buildWorkflowSection());
    } else {
      body.appendChild(buildLockedMessage());
    }
  }

  body.appendChild(buildStatusBar());
  return body;
}

// ── Tab bar ──────────────────────────────────────────────────────────────────

function buildTabBar() {
  const tabs = [
    { key: 'inspector',   label: '🔍 Inspector' },
    { key: 'queries',     label: '📂 Mis Consultas' },
    { key: 'validations', label: '✔️ Validaciones' },
  ];
  const bar = h('div', { class: 'tab-bar' });
  tabs.forEach(({ key, label }) => {
    const btn = h('button', { class: `tab-btn${state.activeTab === key ? ' active' : ''}` }, label);
    btn.addEventListener('click', () => {
      if (state.activeTab === key) return;
      state.activeTab = key;
      // Load from storage on first visit to the queries tab
      if (key === 'queries' && !state.queriesLoaded) loadQueriesFromStorage();
      else renderSidebar();
    });
    bar.appendChild(btn);
  });
  return bar;
}

// ── Collapsible sections ──────────────────────────────────────────────────────

function saveSectionStates(states) {
  try { sessionStorage.setItem('xrmInspectSections', JSON.stringify(states)); } catch (_) {}
}

function buildCollapsibleSection(id, title, defaultOpen, contentBuilder) {
  const isOpen = state.sectionStates[id] !== undefined ? state.sectionStates[id] : defaultOpen;
  const chevron = h('span', { class: 'section-chevron' }, '›');
  const header  = h('div',  { class: `section-header${isOpen ? '' : ' collapsed'}` },
    h('span', {}, title), chevron
  );
  const content = h('div', { class: `section-content${isOpen ? '' : ' collapsed'}` });
  contentBuilder(content);
  header.addEventListener('click', () => {
    const nowOpen = !(state.sectionStates[id] !== undefined ? state.sectionStates[id] : defaultOpen);
    state.sectionStates[id] = nowOpen;
    header.classList.toggle('collapsed', !nowOpen);
    content.classList.toggle('collapsed', !nowOpen);
    saveSectionStates(state.sectionStates);
  });
  const wrapper = h('div', { class: 'collapsible-section' });
  wrapper.appendChild(header);
  wrapper.appendChild(content);
  return wrapper;
}

// ── Shared inline prompt when Form Info hasn't been loaded yet ────────────────

function buildFormInfoRequiredNote() {
  const row = h('div', { class: 'warn-box', style: 'margin-top:6px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;' },
    '⚠ Info del Formulario requerida'
  );
  const loadBtn = h('button', { class: 'btn-primary', style: 'padding:3px 10px;font-size:11px;flex-shrink:0;' }, 'Cargar');
  loadBtn.addEventListener('click', async () => {
    loadBtn.disabled = true;
    loadBtn.textContent = '…';
    const r = await runInPageContext(getFormInfo, []);
    if (!r.error) { state.formInfo = r; renderSidebar(); }
    else { loadBtn.textContent = 'Error'; loadBtn.disabled = false; }
  });
  row.appendChild(loadBtn);
  return row;
}

// ── Locked message (non-form, non-solution contexts) ─────────────────────────

function buildLockedMessage() {
  const section = h('div', { class: 'feature-section' });
  section.appendChild(h('div', { class: 'warn-box' },
    '⚠ No hay herramientas disponibles en esta página. Navegá a un formulario, vista, solución o workflow de Dynamics para usar XrmInspect.'
  ));
  return section;
}

// ── Status bar ────────────────────────────────────────────────────────────────

function buildStatusBar() {
  return h('div', { class: 'status-bar' }, `XrmInspect v4.0 · contexto ${state.context}`);
}

// ══════════════════════════════════════════════════════════════════════════════
// PICK CANCEL
// ══════════════════════════════════════════════════════════════════════════════

function cancelPickingQuiet() {
  state.pickingField   = false;
  state.pickingUnlock  = false;
  state.pickingSubgrid = false;
  state.pickingDeps    = false;
  disablePickHoverHighlight();
  removePickCursor();
  document.removeEventListener('click',   onFieldClick,     true);
  document.removeEventListener('click',   onUnlockClick,    true);
  document.removeEventListener('click',   onSubgridClick,   true);
  document.removeEventListener('click',   onDepsFieldClick, true);
  document.removeEventListener('keydown', _onPickEsc,       true);
}

function cancelPicking() {
  cancelPickingQuiet();
  renderSidebar();
}

// ══════════════════════════════════════════════════════════════════════════════
// SIDEBAR TOGGLE
// ══════════════════════════════════════════════════════════════════════════════

function toggleSidebar() {
  const host   = document.getElementById('xrminspect-host');
  const fab    = document.getElementById('xrminspect-fab');
  const wrap   = document.getElementById('xrminspect-fab-wrap');
  const handle = document.getElementById('xrminspect-resize-handle');

  state.sidebarOpen = !state.sidebarOpen;
  if (host) host.classList.toggle('open', state.sidebarOpen);
  if (fab)  fab.classList.toggle('open', state.sidebarOpen);

  // The FAB sits bottom-right at max z-index (2147483647) so it floats above
  // the Dynamics page — but the open sidebar docks against that same right
  // edge (z-index 2147483645), so the FAB ends up stacked on top of whatever
  // sidebar content happens to render in that corner, silently swallowing
  // clicks meant for it. Hide it while the panel is open — the panel has its
  // own close control — and restore it (clearing any manual ✕ hide) on close.
  if (wrap) {
    if (state.sidebarOpen) {
      wrap.style.display = 'none';
    } else {
      wrap.style.display = '';
      try { localStorage.removeItem('xrmInspectFabHidden'); } catch (_) {}
    }
  }

  if (handle) {
    handle.classList.toggle('visible', state.sidebarOpen);
    if (state.sidebarOpen && host) {
      // Sync handle position after the CSS slide animation settles
      setTimeout(() => { handle.style.right = host.offsetWidth + 'px'; }, 250);
    }
  }
  // Auto-load form info when opening on a form
  if (state.sidebarOpen && state.context === 'form' && !state.formInfo) {
    tryAutoLoadFormInfo(300);
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// MESSAGE LISTENER
// ══════════════════════════════════════════════════════════════════════════════

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'getContext')    { sendResponse({ context: state.context }); }
  if (message.action === 'toggleSidebar') { toggleSidebar(); sendResponse({ ok: true }); }
});

// ══════════════════════════════════════════════════════════════════════════════
// INIT  (called from my-queries.js bootstrap — the last file loaded)
// ══════════════════════════════════════════════════════════════════════════════

function init() {
  createFAB();
  createSidebar();
  createResizeHandle();
  loadQueriesFromStorage();
  initSpaNavigation();
  tryResolveOrgUrl();

  // Alt+X keyboard shortcut to toggle sidebar
  document.addEventListener('keydown', (e) => {
    if (e.altKey && (e.key === 'x' || e.key === 'X')) {
      e.preventDefault();
      toggleSidebar();
    }
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// PUBLIC API  (consumed by popup.js and other extension pages)
// ══════════════════════════════════════════════════════════════════════════════

window.XrmInspect = {
  state,
  h,
  copyText,
  renderSidebar,
  buildFormInfoRequiredNote,
  buildCollapsibleSection,
  buildLockedMessage,
  showPickCursor,
  removePickCursor,
  runInPageContext,
};
