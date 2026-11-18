// XrmInspect — Service Worker

chrome.runtime.onInstalled.addListener(() => {
  console.log('[XrmInspect] Extension installed.');
});

// ── Page-context functions ────────────────────────────────────────────────────
// Executed in the page's MAIN world via chrome.scripting.executeScript.
// Rules: pure functions only — no closures, no external scope references.
// All needed values must come in via the args parameter.

function getFormInfo() {
  try {
    if (typeof Xrm === 'undefined') return { error: 'Xrm no está disponible. ¿Estás en un formulario de Dynamics completamente cargado?' };
    if (!Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
      return { error: 'Xrm.Page no está listo. El formulario puede seguir cargando — intentá de nuevo en un momento.' };
    }
    const entity = Xrm.Page.data.entity;
    const ui = Xrm.Page.ui;
    const entityName = entity.getEntityName();
    const recordId = entity.getId();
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
    if (typeof Xrm === 'undefined' || !Xrm.Page) return { error: 'Xrm.Page no disponible.' };
    const attr = Xrm.Page.getAttribute(fieldName);
    const ctrl = Xrm.Page.getControl(fieldName);
    if (!attr) return { error: 'Atributo de campo no encontrado: ' + fieldName };
    let onChangeHandlers = [];
    try {
      const evts = attr._events && attr._events.onchange ? attr._events.onchange : [];
      onChangeHandlers = evts.map(h => (h.toString ? h.toString() : String(h)).substring(0, 200));
    } catch (_) {}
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
    if (typeof Xrm === 'undefined' || !Xrm.Page) return { error: 'Xrm.Page no disponible.' };
    const ctrl = Xrm.Page.getControl(fieldName);
    if (!ctrl) return { error: 'Control no encontrado: ' + fieldName };
    ctrl.setDisabled(false);
    return { success: true, fieldName };
  } catch (e) {
    return { error: e.message };
  }
}

// Reverts unlockField — re-disables a field this same tool unlocked.
function lockField(fieldName) {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page) return { error: 'Xrm.Page no disponible.' };
    const ctrl = Xrm.Page.getControl(fieldName);
    if (!ctrl) return { error: 'Control no encontrado: ' + fieldName };
    ctrl.setDisabled(true);
    return { success: true, fieldName };
  } catch (e) {
    return { error: e.message };
  }
}

function getSubgridInfo(subgridName) {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page) return { error: 'Xrm.Page no disponible.' };
    const ctrl = Xrm.Page.getControl(subgridName);
    if (!ctrl) return { error: 'Control de subgrilla no encontrado: ' + subgridName };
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

function getAllFieldValues() {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
      return { error: 'Xrm.Page no está listo. El formulario puede seguir cargando — intentá de nuevo en un momento.' };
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

function getRelatedTables() {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page || !Xrm.Page.ui) {
      return { error: 'Xrm.Page no está listo. El formulario puede seguir cargando — intentá de nuevo en un momento.' };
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

function showAllHiddenFields() {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page || !Xrm.Page.ui) {
      return { error: 'Xrm.Page no está listo. El formulario puede seguir cargando — intentá de nuevo en un momento.' };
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

function hideFields(payload) {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page || !Xrm.Page.ui) {
      return { error: 'Xrm.Page no está listo. El formulario puede seguir cargando — intentá de nuevo en un momento.' };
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

function getFormControlNames() {
  try {
    if (typeof Xrm === 'undefined' || !Xrm.Page) return { error: 'Xrm.Page no disponible.' };
    const controls = [];
    Xrm.Page.ui.controls.forEach(ctrl => {
      try { const n = ctrl.getName(); if (n) controls.push(n); } catch (_) {}
    });
    return { controls };
  } catch (e) {
    return { error: e.message };
  }
}

// UNVERIFIED / best-effort — there is no officially documented Client API to
// read the MAIN grid's row selection from arbitrary injected script.
// getGrid().getSelectedRows() only exists for a form's subgrid control
// (Xrm.Page.getControl("name").getGrid()) or, for the main grid, as the
// PrimaryControl argument the platform injects into a ribbon command handler
// — neither is reachable from here. This scrapes the rendered grid DOM
// instead (rows with aria-selected="true", falling back to checked row
// checkboxes), which is NOT a supported API and can break on any Microsoft
// UCI grid control update without notice. Needs validation against a real org.
function getSelectedGridRecordIds() {
  try {
    const GUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    const ids = new Set();

    document.querySelectorAll('[role="row"][aria-selected="true"]').forEach(row => {
      const raw = row.getAttribute('data-id') || row.getAttribute('data-lp-id') || row.id || '';
      const m = raw.match(GUID_RE);
      if (m) ids.add(m[0].toLowerCase());
    });

    if (!ids.size) {
      document.querySelectorAll('input[type="checkbox"]:checked').forEach(cb => {
        const row = cb.closest('[role="row"]');
        if (!row) return;
        const raw = row.getAttribute('data-id') || row.getAttribute('data-lp-id') || row.id || '';
        const m = raw.match(GUID_RE);
        if (m) ids.add(m[0].toLowerCase());
      });
    }

    return { ids: [...ids] };
  } catch (e) {
    return { error: e.message };
  }
}

// Returns the org client URL from Xrm.Utility — used on make.powerapps.com to
// resolve the actual Dynamics org URL so API calls are routed correctly.
function getClientUrl() {
  try {
    return { url: Xrm.Utility.getGlobalContext().getClientUrl() };
  } catch (_) {
    return { url: null };
  }
}

// ── Lazily-loaded feature scripts ─────────────────────────────────────────────
// Not in manifest.json's content_scripts — they're only relevant inside one
// specific context (solution / workflow) and were previously parsed+executed
// on every single Dynamics/Power Apps tab regardless of whether the user ever
// opened that section. Loaded on demand via loadFeatureScript below, into the
// same ISOLATED world as the manifest-declared content scripts (the default
// world for chrome.scripting.executeScript with `files`), so they share
// globals with the rest of the feature files exactly like a static <script> would.
const LAZY_FEATURE_FILES = new Set([
  'features/solution-checker.js',
  'features/debug-plugins.js',
  'features/debug-webresources.js',
  'features/workflow-tools.js',
]);

// Registry: maps message fnName → function reference
const PAGE_FUNCTIONS = {
  getFormInfo,
  getFieldInfo,
  unlockField,
  lockField,
  showAllHiddenFields,
  hideFields,
  getRelatedTables,
  getSubgridInfo,
  getFormControlNames,
  getSelectedGridRecordIds,
  getAllFieldValues,
  getClientUrl,
};

// ── Message relay ─────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.action === 'getContext') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        chrome.tabs.sendMessage(tabs[0].id, { action: 'getContext' }, (response) => {
          sendResponse(response || { context: 'unknown' });
        });
      } else {
        sendResponse({ context: 'unknown' });
      }
    });
    return true;
  }

  if (message.action === 'toggleSidebar') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        chrome.tabs.sendMessage(tabs[0].id, { action: 'toggleSidebar' }, sendResponse);
      } else {
        sendResponse({});
      }
    });
    return true;
  }

  // Execute a named page-context function in the MAIN world of the content script's tab.
  // Content script sends { action: 'runInPage', fnName, args }.
  if (message.action === 'runInPage') {
    const fn = PAGE_FUNCTIONS[message.fnName];
    if (!fn) {
      sendResponse({ error: 'Unknown page function: ' + message.fnName });
      return;
    }
    const tabId = sender.tab && sender.tab.id;
    if (!tabId) {
      sendResponse({ error: 'No sender tab ID — message must come from a content script.' });
      return;
    }
    chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: fn,
      args: message.args || [],
    }).then(results => {
      sendResponse(results[0]?.result ?? { error: 'No result returned' });
    }).catch(err => {
      sendResponse({ error: err.message });
    });
    return true; // keep channel open for async response
  }

  // Inject one of the deferred feature scripts into the ISOLATED world of the
  // calling tab. Content script sends { action: 'loadFeatureScript', file }.
  if (message.action === 'loadFeatureScript') {
    if (!LAZY_FEATURE_FILES.has(message.file)) {
      sendResponse({ error: 'Unknown feature file: ' + message.file });
      return;
    }
    const tabId = sender.tab && sender.tab.id;
    if (!tabId) {
      sendResponse({ error: 'No sender tab ID — message must come from a content script.' });
      return;
    }
    chrome.scripting.executeScript({
      target: { tabId },
      files: [message.file],
    }).then(() => {
      sendResponse({ ok: true });
    }).catch(err => {
      sendResponse({ error: err.message });
    });
    return true; // keep channel open for async response
  }
});
