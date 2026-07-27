// XrmInspect — form-inspector.js
// Field inspector, unlock field, subgrid inspector, logical name overlay,
// business rules, element detection helpers

// ── Logical Name Overlay ─────────────────────────────────────────────────────

// Remove all injected logical name badges from the real page DOM and undo
// the temporary position:relative we added to their containers.
function removeLogicalNameLabels() {
  document.querySelectorAll('.xrm-ln-label').forEach(el => el.remove());
  document.querySelectorAll('[data-xrm-ln-rel]').forEach(el => {
    el.style.position = '';
    el.removeAttribute('data-xrm-ln-rel');
  });
}

// Inject an absolute-positioned badge in the top-right corner of each field
// container — does NOT insert inline elements that push layout content.
async function applyLogicalNameOverlay() {
  removeLogicalNameLabels();
  if (!state.logicalNamesVisible || state.context !== 'form') return;

  const result = await runInPageContext(getFormControlNames, []);
  if (result.error || !result.controls || !result.controls.length) return;

  result.controls.forEach(name => {
    let container = null;
    try { container = document.querySelector(`[data-id="${CSS.escape(name)}"]`); } catch (_) {}
    if (!container) return;

    // Guard: don't double-inject
    if (container.querySelector('.xrm-ln-label[data-ctrl="' + name + '"]')) return;

    // Make container a positioning context if it isn't already
    if (window.getComputedStyle(container).position === 'static') {
      container.style.position = 'relative';
      container.setAttribute('data-xrm-ln-rel', '1');
    }

    const badge = document.createElement('div');
    badge.className = 'xrm-ln-label';
    badge.setAttribute('data-ctrl', name);
    badge.textContent = name;
    badge.style.cssText = [
      'position:absolute', 'top:2px', 'right:4px', 'z-index:9999',
      'background:rgba(99,102,241,0.15)', 'border:1px solid #6366f1',
      'border-radius:3px', 'font-size:10px', 'font-family:monospace',
      'color:#a5b4fc', 'padding:1px 4px', 'pointer-events:auto',
      'cursor:pointer', 'white-space:nowrap', 'line-height:1.4',
    ].join(';');

    badge.addEventListener('click', e => {
      e.stopPropagation();
      navigator.clipboard.writeText(name).then(() => {
        badge.textContent = '✓';
        setTimeout(() => { badge.textContent = name; }, 1200);
      });
    });

    container.appendChild(badge);
  });
}

// ── Flash selected element ───────────────────────────────────────────────────

function flashSelectedElement(el) {
  if (!el) return;
  // Walk up to find the field container (same heuristic as getFieldNameFromElement)
  let target = el;
  let cur = el;
  for (let i = 0; i < 12; i++) {
    if (!cur) break;
    const fieldName = cur.getAttribute && cur.getAttribute('data-field-name');
    const ctrlName  = cur.getAttribute && (cur.getAttribute('controlname') || cur.getAttribute('data-control-name'));
    const dataId    = cur.getAttribute && cur.getAttribute('data-id');
    if (fieldName || ctrlName || dataId) { target = cur; break; }
    cur = cur.parentElement;
  }
  target.classList.remove('xrminspect-hover');
  target.classList.add('xrminspect-selected');
  setTimeout(() => target && target.classList.remove('xrminspect-selected'), 2000);
}

// ── Field Inspector ──────────────────────────────────────────────────────────

function buildFieldInspectorFeature() {
  const c = h('div', {});
  const btn = h('button', { class: state.pickingField ? 'feature-btn active' : 'feature-btn' },
    h('span', { class: 'feature-icon' }, '🔍'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, state.pickingField ? 'Hacé clic en un campo…' : 'Inspeccionar Campo'),
      h('div', { class: 'feature-desc' }, 'Nombre lógico, tipo, valor, manejadores de evento')
    )
  );
  btn.addEventListener('click', () => state.pickingField ? cancelPicking() : startFieldPick());
  c.appendChild(btn);
  if (state.fieldResult) c.appendChild(buildFieldResult(state.fieldResult));
  if (state.pickingField) c.appendChild(h('div', { class: 'click-hint' }, '👆 Hacé clic en un campo del formulario'));
  return c;
}

function startFieldPick() {
  state.pickingField = true;
  state.pickingUnlock = state.pickingSubgrid = state.pickingDeps = false;
  renderSidebar();
  enablePickHoverHighlight();
  showPickCursor();
  document.addEventListener('click',   onFieldClick, true);
  document.addEventListener('keydown', _onPickEsc,   true);
}

async function onFieldClick(e) {
  const host = document.getElementById('xrminspect-host');
  if (host && host.contains(e.target)) return;
  e.preventDefault(); e.stopPropagation();
  flashSelectedElement(e.target);
  cancelPicking();
  const fieldName = getFieldNameFromElement(e.target);
  if (!fieldName) { state.fieldResult = { error: 'No se pudo determinar el nombre del campo. Hacé clic directamente en el campo.' }; renderSidebar(); return; }
  state.fieldResult = { loading: true };
  renderSidebar();
  state.fieldResult = await runInPageContext(getFieldInfo, [fieldName]);
  renderSidebar();
}

function buildFieldResult(result) {
  const panel = h('div', { class: 'result-panel visible border-blue', style: 'position:relative;padding-top:30px;' });

  // Fix 3 — Close button clears the result and re-renders
  const closeBtn = h('button', {
    style: 'position:absolute;top:6px;right:8px;background:#1e2235;border:1px solid #2d3142;color:#94a3b8;cursor:pointer;font-size:11px;padding:2px 8px;border-radius:4px;',
    title: 'Cerrar',
    onclick: () => { state.fieldResult = null; state.inlineFieldDeps = null; renderSidebar(); }
  }, '✕ Cerrar');
  panel.appendChild(closeBtn);

  if (result.loading) { panel.appendChild(spinner()); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }
  panel.appendChild(h('div', { class: 'result-title' }, 'Inspector de Campo'));

  function rRow(label, value, copiable) {
    const row = h('div', { class: 'result-row' },
      h('span', { class: 'result-label' }, label),
      h('span', { class: 'result-value' }, value ?? '—')
    );
    if (copiable && value != null) {
      const cb = h('button', { class: 'result-copy' }, 'Copiar');
      cb.addEventListener('click', () => copyText(String(value), cb));
      row.appendChild(cb);
    }
    return row;
  }

  panel.appendChild(rRow('Nombre Lógico',  result.logicalName,  true));
  panel.appendChild(rRow('Nombre Esquema', result.schemaName,   true));
  panel.appendChild(rRow('Tipo de Campo',  result.fieldType));
  panel.appendChild(rRow('Nivel Requerido',result.requiredLevel));
  panel.appendChild(rRow('Valor Actual',   result.value));
  panel.appendChild(rRow('Deshabilitado',  result.isDisabled !== null ? String(result.isDisabled) : 'N/A'));

  if (result.onChangeHandlers && result.onChangeHandlers.length) {
    panel.appendChild(h('div', { class: 'result-label', style: 'margin-top:8px' }, 'Manejadores OnChange'));
    const list = h('div', { class: 'handlers-list' });
    result.onChangeHandlers.forEach(fn => list.appendChild(h('div', { class: 'handler-item' }, fn)));
    panel.appendChild(list);
  }

  // Change 5 — "Ver dependencias" inline button
  if (result.logicalName && state.formInfo) {
    const isLoadingDeps = state.inlineFieldDeps && state.inlineFieldDeps.loading;
    const hasInlineDeps = !!state.inlineFieldDeps && !isLoadingDeps;
    const depsBtn = h('button', { class: 'feature-btn', style: 'margin-top:8px;' },
      isLoadingDeps ? '⏳ Cargando…' : hasInlineDeps ? '✕ Cerrar dependencias' : '🔗 Ver dependencias'
    );
    if (isLoadingDeps) depsBtn.disabled = true;
    depsBtn.addEventListener('click', async () => {
      if (state.inlineFieldDeps && state.inlineFieldDeps.loading) return;
      if (state.inlineFieldDeps) { state.inlineFieldDeps = null; renderSidebar(); return; }
      state.inlineFieldDeps = { loading: true, fieldName: result.logicalName };
      renderSidebar();
      const depApi = window.XrmInspectAPI;
      if (!depApi) { state.inlineFieldDeps = { error: 'Módulo API no cargado.' }; renderSidebar(); return; }
      try {
        const meta = await depApi.getAttributeMetadata(state.formInfo.entityName, result.logicalName);
        if (!meta || !meta.MetadataId) throw new Error(`Campo no encontrado: ${result.logicalName}`);
        const depsData = await depApi.getFieldDependencies(meta.MetadataId);
        state.inlineFieldDeps = {
          fieldName: result.logicalName,
          entityName: state.formInfo.entityName,
          metadataId: meta.MetadataId,
          displayName: (meta.DisplayName && meta.DisplayName.UserLocalizedLabel) ? meta.DisplayName.UserLocalizedLabel.Label : result.logicalName,
          deps: depsData.value || [],
        };
      } catch (err) { state.inlineFieldDeps = { error: err.message || String(err) }; }
      renderSidebar();
    });
    panel.appendChild(depsBtn);
    if (state.inlineFieldDeps && !isLoadingDeps) panel.appendChild(buildFieldDepsResult(state.inlineFieldDeps));
  }

  // Phase 5: OptionSet valid values collapsible table
  if (result.options && result.options.length) {
    let optionsOpen = false;
    const section = h('div', { class: 'options-section' });
    const toggleRow = h('div', { style: 'display:flex;align-items:center;gap:6px;' });
    const toggle = h('button', { class: 'options-toggle', style: 'flex:1;' },
      h('span', {}, `Opciones Válidas (${result.options.length})`),
      h('span', { class: 'options-chevron' }, '▶')
    );
    const copyAllBtn = h('button', { class: 'options-copy', style: 'font-size:10px;padding:2px 7px;' }, '📋 Copiar todo');
    copyAllBtn.addEventListener('click', () => {
      const text = result.options.map(o => `${o.text} = ${o.value}`).join('\n');
      copyText(text, copyAllBtn);
    });
    toggleRow.appendChild(toggle);
    toggleRow.appendChild(copyAllBtn);
    const body = h('div', { class: 'options-body' });

    const table = h('table', { class: 'options-table' });
    const thead = h('tr', {}, h('th', {}, 'Etiqueta'), h('th', {}, 'Valor'));
    table.appendChild(thead);
    result.options.forEach(opt => {
      const copyBtn = h('button', { class: 'options-copy' }, 'Copiar');
      copyBtn.addEventListener('click', () => copyText(String(opt.value), copyBtn));
      const tr = h('tr', {},
        h('td', {}, opt.text),
        h('td', {}, h('span', {}, String(opt.value)), copyBtn)
      );
      table.appendChild(tr);
    });
    body.appendChild(table);

    toggle.addEventListener('click', () => {
      optionsOpen = !optionsOpen;
      body.classList.toggle('open', optionsOpen);
      toggle.querySelector('.options-chevron').textContent = optionsOpen ? '▼' : '▶';
    });

    section.appendChild(toggleRow);
    section.appendChild(body);
    panel.appendChild(section);
  }

  return panel;
}

// ── Unlock Field ─────────────────────────────────────────────────────────────

function buildUnlockFieldFeature() {
  const c = h('div', {});
  const btn = h('button', { class: state.pickingUnlock ? 'feature-btn warn-active' : 'feature-btn' },
    h('span', { class: 'feature-icon' }, '🔓'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, state.pickingUnlock ? 'Hacé clic en un campo bloqueado…' : 'Desbloquear Campo'),
      h('div', { class: 'feature-desc' }, 'Quitar bloqueo del lado del cliente')
    )
  );
  btn.addEventListener('click', () => state.pickingUnlock ? cancelPicking() : startUnlockPick());
  c.appendChild(btn);
  if (state.unlockResult) {
    c.appendChild(state.unlockResult.success
      ? h('div', { class: 'success-box' }, '✓ Desbloqueado: ' + state.unlockResult.fieldName)
      : h('div', { class: 'error-box' }, '⚠ ' + (state.unlockResult.error || 'Error desconocido')));
  }
  if (state.pickingUnlock) {
    c.appendChild(h('div', { class: 'click-hint' }, '👆 Hacé clic en un campo bloqueado del formulario'));
    c.appendChild(h('div', { class: 'warn-box' }, '⚠ Solo desbloqueo del lado del cliente. No omite la seguridad del servidor ni la seguridad a nivel de campo.'));
  }
  return c;
}

function startUnlockPick() {
  state.pickingUnlock = true;
  state.pickingField = state.pickingSubgrid = state.pickingDeps = false;
  state.unlockResult = null;
  renderSidebar();
  showPickCursor();
  document.addEventListener('click',   onUnlockClick, true);
  document.addEventListener('keydown', _onPickEsc,    true);
}

async function onUnlockClick(e) {
  const host = document.getElementById('xrminspect-host');
  if (host && host.contains(e.target)) return;
  e.preventDefault(); e.stopPropagation();
  cancelPicking();
  const fieldName = getFieldNameFromElement(e.target);
  if (!fieldName) { state.unlockResult = { error: 'No se pudo determinar el nombre del campo.' }; renderSidebar(); return; }
  state.unlockResult = await runInPageContext(unlockField, [fieldName]);
  renderSidebar();
}

// ── Subgrid Inspector ────────────────────────────────────────────────────────

function buildSubgridInspectorFeature() {
  const c = h('div', {});
  const btn = h('button', { class: state.pickingSubgrid ? 'feature-btn active' : 'feature-btn' },
    h('span', { class: 'feature-icon' }, '📋'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, state.pickingSubgrid ? 'Hacé clic en una subgrilla…' : 'Inspeccionar Subgrilla'),
      h('div', { class: 'feature-desc' }, 'Nombre lógico, vista, entidad destino')
    )
  );
  btn.addEventListener('click', () => state.pickingSubgrid ? cancelPicking() : startSubgridPick());
  c.appendChild(btn);
  if (state.subgridResult) c.appendChild(buildSubgridResult(state.subgridResult));
  if (state.pickingSubgrid) c.appendChild(h('div', { class: 'click-hint' }, '👆 Hacé clic en una subgrilla del formulario'));
  return c;
}

function startSubgridPick() {
  state.pickingSubgrid = true;
  state.pickingField = state.pickingUnlock = state.pickingDeps = false;
  renderSidebar();
  showPickCursor();
  document.addEventListener('click',   onSubgridClick, true);
  document.addEventListener('keydown', _onPickEsc,     true);
}

async function onSubgridClick(e) {
  const host = document.getElementById('xrminspect-host');
  if (host && host.contains(e.target)) return;
  e.preventDefault(); e.stopPropagation();
  cancelPicking();
  const name = getSubgridNameFromElement(e.target);
  if (!name) { state.subgridResult = { error: 'No se pudo identificar una subgrilla aquí.' }; renderSidebar(); return; }
  state.subgridResult = { loading: true };
  renderSidebar();
  const result = await runInPageContext(getSubgridInfo, [name]);
  result._name = name;
  state.subgridResult = result;
  renderSidebar();
}

function buildSubgridResult(result) {
  const panel = h('div', { class: 'result-panel visible border-teal' });
  if (result.loading) { panel.appendChild(spinner()); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }
  panel.appendChild(h('div', { class: 'result-title' }, 'Inspector de Subgrilla'));

  const rRow = (label, value) => h('div', { class: 'result-row' },
    h('span', { class: 'result-label' }, label),
    h('span', { class: 'result-value' }, value ?? '—')
  );

  panel.appendChild(rRow('Nombre Lógico',  result.logicalName || result._name));
  panel.appendChild(rRow('Entidad Destino',result.targetEntity));
  panel.appendChild(rRow('Nombre de Vista',result.viewLabel));
  panel.appendChild(rRow('ID de Vista',    result.viewId));

  const actions = h('div', { class: 'subgrid-actions' });
  if (result.viewId) {
    const eb = h('button', { class: 'subgrid-btn' }, 'Editar Vista');
    eb.addEventListener('click', async () => {
      const api = window.XrmInspectAPI;
      const orgUrl2 = api ? api.getOrgUrl() : window.location.origin;
      const vid = result.viewId;
      let url = `${orgUrl2}/tools/vieweditor/viewManager.aspx?id=%7b${vid}%7d`;
      if (result.targetEntity && api) {
        try {
          const meta = await api.getEntityMetadataId(result.targetEntity);
          if (meta && meta.MetadataId) {
            url = `${orgUrl2}/tools/vieweditor/viewManager.aspx?id=%7b${vid}%7d&entityId=%7b${meta.MetadataId}%7d`;
          }
        } catch (_) {}
      }
      window.open(url, '_blank');
    });
    actions.appendChild(eb);
    const cb = h('button', { class: 'subgrid-btn' }, 'Copiar ID de Vista');
    cb.addEventListener('click', () => copyText(result.viewId, cb));
    actions.appendChild(cb);
  }
  if (result.logicalName || result._name) {
    const nb = h('button', { class: 'subgrid-btn' }, 'Copiar Nombre');
    const n = result.logicalName || result._name;
    nb.addEventListener('click', () => copyText(n, nb));
    actions.appendChild(nb);
  }
  panel.appendChild(actions);
  return panel;
}

// ── Business Rules ───────────────────────────────────────────────────────────

// Scope integer → human label for Dynamics workflow scope field
const SCOPE_LABEL = { 1: 'Usuario', 2: 'Unidad de Negocio', 4: 'Padre: UA Hija', 8: 'Organización' };

function buildBusinessRulesFeature() {
  const c = h('div', {});
  const noInfo = !state.formInfo;
  const btn = h('button', { class: 'feature-btn', disabled: noInfo });
  btn.appendChild(h('span', { class: 'feature-icon' }, '⚖'));
  btn.appendChild(h('span', { class: 'feature-text' },
    h('div', { class: 'feature-name' }, 'Reglas de Negocio'),
    h('div', { class: 'feature-desc' }, 'Reglas activas y borradores de esta entidad')
  ));

  if (noInfo) {
    c.appendChild(btn);
    c.appendChild(buildFormInfoRequiredNote());
    return c;
  }

  btn.addEventListener('click', async () => {
    if (state.businessRulesResult && state.businessRulesResult.loading) return;
    const entityName = state.formInfo.entityName;
    state.businessRulesResult = { loading: true, entityName };
    renderSidebar();
    try {
      const data = await window.XrmInspectAPI.getBusinessRules(entityName);
      state.businessRulesResult = { loading: false, entityName, rules: data.value || [] };
    } catch (err) {
      state.businessRulesResult = { loading: false, entityName, error: err.message };
    }
    renderSidebar();
  });
  c.appendChild(btn);
  if (state.businessRulesResult) c.appendChild(buildBusinessRulesResult(state.businessRulesResult));
  return c;
}

function buildBusinessRulesResult(result) {
  const panel = h('div', { class: 'result-panel visible border-purple' });
  if (result.loading) { panel.appendChild(spinner(`Cargando reglas de negocio para "${result.entityName}"…`)); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  const title = `Reglas de Negocio — ${result.entityName} (${result.rules.length})`;
  panel.appendChild(h('div', { class: 'result-title' }, title));

  if (!result.rules.length) {
    panel.appendChild(h('div', { class: 'dep-empty', style: 'padding:0' }, 'No se encontraron reglas de negocio para esta entidad.'));
    return panel;
  }

  const orgUrl = window.XrmInspectAPI ? window.XrmInspectAPI.getOrgUrl() : window.location.origin;
  result.rules.forEach(rule => {
    const isActive = rule.statecode === 1;
    const scopeLabel = SCOPE_LABEL[rule.scope] || `Scope ${rule.scope}`;
    const dateStr = rule.createdon ? rule.createdon.slice(0, 10) : '';

    const openBtn = h('button', { class: 'subgrid-btn' }, '↗ Abrir');
    openBtn.addEventListener('click', () =>
      window.open(`${orgUrl}/main.aspx?etn=workflow&pagetype=entityrecord&id={${rule.workflowid}}`, '_blank')
    );

    const card = h('div', { class: 'biz-rule-card' },
      h('div', { class: 'biz-rule-header' },
        h('span', { class: `biz-rule-status ${isActive ? 'active' : 'draft'}` }, isActive ? 'Activa' : 'Borrador'),
        openBtn
      ),
      h('div', { class: 'biz-rule-name' }, rule.name || '(unnamed)'),
      h('div', { class: 'biz-rule-meta' },
        h('span', { class: 'step-tag' }, scopeLabel),
        dateStr ? h('span', { class: 'step-tag' }, dateStr) : null
      )
    );
    panel.appendChild(card);
  });
  return panel;
}

// ── Logical Name Overlay feature button ──────────────────────────────────────

function buildLogicalNameOverlayFeature() {
  const c = h('div', {});
  const isOn = state.logicalNamesVisible;
  const btn = h('button', { class: isOn ? 'feature-btn active' : 'feature-btn' });
  btn.appendChild(h('span', { class: 'feature-icon' }, '🏷'));
  btn.appendChild(h('span', { class: 'feature-text' },
    h('div', { class: 'feature-name' }, isOn ? 'Nombres Lógicos: ACTIVADO' : 'Mostrar Nombres Lógicos'),
    h('div', { class: 'feature-desc' }, 'Mostrar nombres lógicos junto a las etiquetas del formulario')
  ));
  btn.addEventListener('click', () => {
    state.logicalNamesVisible = !state.logicalNamesVisible;
    renderSidebar();
    if (state.logicalNamesVisible) {
      applyLogicalNameOverlay();
    } else {
      removeLogicalNameLabels();
    }
  });
  c.appendChild(btn);
  return c;
}

// ── Element detection helpers ─────────────────────────────────────────────────

// Returns true if a string looks like a Dynamics field logical name:
// alphanumeric + underscore only, starts with a letter, max 100 chars.
function isCrmFieldName(s) {
  if (!s || s.length === 0 || s.length > 100) return false;
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(s)) return false;
  if (s.startsWith('Crm') || s === 'null' || s === 'undefined') return false;
  return true;
}

function getFieldNameFromElement(el) {
  let cur = el;
  for (let i = 0; i < 25; i++) {
    if (!cur || cur === document.body) break;

    // Explicit field-name attributes — highest priority
    const fieldName = cur.getAttribute && cur.getAttribute('data-field-name');
    const ctrlName  = cur.getAttribute && (cur.getAttribute('controlname') || cur.getAttribute('data-control-name'));
    if (fieldName && isCrmFieldName(fieldName)) return fieldName;
    if (ctrlName  && isCrmFieldName(ctrlName))  return ctrlName;

    // data-id: Dynamics UCI sets this to the field logical name on the container div.
    // Nested elements often have "fieldname.suffix" — take only the base portion.
    const dataId = cur.getAttribute && cur.getAttribute('data-id');
    if (dataId) {
      const base = dataId.split('.')[0];
      if (isCrmFieldName(base)) return base;
    }

    // Dynamics label classes: ms-crm-FieldLabel-*, requiredMark, fieldLabel.
    // When the click lands on a label, walk up a few more levels to find the container data-id.
    if (cur.classList && cur.classList.length) {
      const cls = Array.from(cur.classList).join(' ');
      if (/ms-crm-FieldLabel|requiredMark|fieldLabel/.test(cls)) {
        let p = cur.parentElement;
        for (let j = 0; j < 8; j++) {
          if (!p || p === document.body) break;
          const pid = p.getAttribute && p.getAttribute('data-id');
          if (pid) {
            const base = pid.split('.')[0];
            if (isCrmFieldName(base)) return base;
          }
          p = p.parentElement;
        }
      }
    }

    cur = cur.parentElement;
  }
  return null;
}

function getSubgridNameFromElement(el) {
  let cur = el;
  for (let i = 0; i < 15; i++) {
    if (!cur) break;
    const ctrlName = cur.getAttribute && (cur.getAttribute('data-control-name') || cur.getAttribute('controlname'));
    if (ctrlName) return ctrlName;
    const candidate = cur.getAttribute && cur.getAttribute('data-id') || cur.id || '';
    if (candidate && (cur.classList.contains('ms-crm-Subgrid-InlineEdit') || candidate.includes('subgrid'))) {
      return candidate;
    }
    cur = cur.parentElement;
  }
  return null;
}
