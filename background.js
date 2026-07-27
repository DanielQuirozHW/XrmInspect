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
    return {
      logicalName: subgridName,
      targetEntity,
      viewId: viewId ? viewId.replace(/[{}]/g, '') : null,
      viewLabel,
    };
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

// Returns the org client URL from Xrm.Utility — used on make.powerapps.com to
// resolve the actual Dynamics org URL so API calls are routed correctly.
function getClientUrl() {
  try {
    return { url: Xrm.Utility.getGlobalContext().getClientUrl() };
  } catch (_) {
    return { url: null };
  }
}

// Registry: maps message fnName → function reference
const PAGE_FUNCTIONS = {
  getFormInfo,
  getFieldInfo,
  unlockField,
  getSubgridInfo,
  getFormControlNames,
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
});
