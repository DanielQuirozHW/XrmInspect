// XrmInspect — form-inspector.js
// Field inspector, unlock field, subgrid inspector, logical name overlay,
// business rules, element detection helpers

// ── Tablas para Rol de Seguridad ─────────────────────────────────────────────

function buildRelatedTablesFeature() {
  const c = h('div', {});
  const noInfo = !state.formInfo;
  const isLoading = state.relatedTablesResult && state.relatedTablesResult.loading;
  const btn = h('button', { class: 'feature-btn', disabled: noInfo || isLoading });
  btn.appendChild(h('span', { class: 'feature-icon' }, '🛡️'));
  btn.appendChild(h('span', { class: 'feature-text' },
    h('div', { class: 'feature-name' }, isLoading ? 'Buscando…' : 'Tablas para Rol de Seguridad'),
    h('div', { class: 'feature-desc' }, 'Tablas custom (new_) relacionadas por lookup, subgrilla o relación 1:N / N:1 / N:N')
  ));

  if (noInfo) {
    c.appendChild(btn);
    c.appendChild(buildFormInfoRequiredNote());
    return c;
  }

  btn.addEventListener('click', async () => {
    if (isLoading) return;
    if (state.relatedTablesResult) { state.relatedTablesResult = null; renderSidebar(); return; }
    closeSiblingPanels('utilityResults', 'relatedTablesResult');
    state.relatedTablesResult = { loading: true };
    renderSidebar();

    const formScan = await runInPageContext(getRelatedTables, []);
    if (formScan.error) { state.relatedTablesResult = formScan; renderSidebar(); return; }

    let oneToMany = [], manyToOne = [], manyToMany = [], relError = null;
    try {
      const meta = await window.XrmInspectAPI.getEntityRelationships(state.formInfo.entityName);
      oneToMany = meta.OneToManyRelationships || [];
      manyToOne = meta.ManyToOneRelationships || [];
      manyToMany = meta.ManyToManyRelationships || [];
    } catch (err) {
      relError = err.message || String(err);
    }

    state.relatedTablesResult = { ...formScan, oneToMany, manyToOne, manyToMany, relError };
    renderSidebar();
  });
  c.appendChild(btn);
  if (state.relatedTablesResult && !isLoading) c.appendChild(buildRelatedTablesResult(state.relatedTablesResult));
  return c;
}

function buildRelatedTablesResult(result) {
  const panel = h('div', { class: 'result-panel visible border-purple' });
  panel.appendChild(resultCloseButton(() => { state.relatedTablesResult = null; renderSidebar(); }));
  if (result.error) { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  const selfEntity = state.formInfo ? state.formInfo.entityName : null;

  // entity logical name → { lookup, subgrid, parent, child, manyToMany: Set(details) }
  // Filtered to custom (new_) tables only — system tables aren't relevant to this checklist.
  const map = new Map();
  function addEntry(entity, kind, detail) {
    if (!entity || entity === selfEntity) return;
    if (!entity.startsWith('new_')) return;
    if (!map.has(entity)) map.set(entity, { lookup: new Set(), subgrid: new Set(), parent: new Set(), child: new Set(), manyToMany: new Set() });
    map.get(entity)[kind].add(detail);
  }

  (result.lookups || []).forEach(l => l.targets.forEach(t => addEntry(t, 'lookup', l.field)));
  (result.subgrids || []).forEach(s => addEntry(s.targetEntity, 'subgrid', s.field));
  (result.oneToMany || []).forEach(r => addEntry(r.ReferencingEntity, 'child', r.SchemaName || r.ReferencingAttribute));
  (result.manyToOne || []).forEach(r => addEntry(r.ReferencedEntity, 'parent', r.SchemaName || r.ReferencingAttribute));
  (result.manyToMany || []).forEach(r => {
    const other = r.Entity1LogicalName === selfEntity ? r.Entity2LogicalName : r.Entity1LogicalName;
    addEntry(other, 'manyToMany', r.SchemaName);
  });

  const entities = [...map.keys()].sort();

  panel.appendChild(h('div', { class: 'result-title' }, `Tablas Custom Relacionadas (${entities.length})`));

  if (result.relError) {
    panel.appendChild(h('div', { class: 'warn-box' },
      '⚠ No se pudo leer el metadata de relaciones (' + result.relError + ') — mostrando solo lo detectado en el formulario.'
    ));
  }

  if (!entities.length) {
    panel.appendChild(h('div', { class: 'dep-empty' }, 'No se detectaron tablas custom (new_) relacionadas.'));
    return panel;
  }

  const copyAllBtn = h('button', { class: 'form-info-btn', style: 'margin-bottom:8px;' }, '📋 Copiar nombres de tabla');
  copyAllBtn.addEventListener('click', () => copyText(entities.join('\n'), copyAllBtn));
  panel.appendChild(copyAllBtn);

  entities.forEach(entity => {
    const info = map.get(entity);
    const reasons = [];
    if (info.lookup.size)     reasons.push(`🔗 Lookup: ${[...info.lookup].join(', ')}`);
    if (info.subgrid.size)    reasons.push(`📋 Subgrilla: ${[...info.subgrid].join(', ')}`);
    if (info.parent.size)     reasons.push(`⬆ N:1: ${[...info.parent].join(', ')}`);
    if (info.child.size)      reasons.push(`⬇ 1:N: ${[...info.child].join(', ')}`);
    if (info.manyToMany.size) reasons.push(`⇄ N:N: ${[...info.manyToMany].join(', ')}`);

    const cpBtn = h('button', { class: 'subgrid-btn' }, 'Copiar');
    cpBtn.addEventListener('click', () => copyText(entity, cpBtn));

    panel.appendChild(h('div', { class: 'biz-rule-card' },
      h('div', { class: 'biz-rule-header' },
        h('span', { class: 'biz-rule-name', style: 'font-family:monospace;' }, entity),
        cpBtn
      ),
      h('div', { class: 'biz-rule-meta' }, ...reasons.map(r => h('span', { class: 'step-tag' }, r)))
    ));
  });

  panel.appendChild(h('div', { style: 'font-size:10px;color:#64748b;margin-top:6px;' },
    '⚠ Solo lectura — aplicá los permisos manualmente en el Rol de Seguridad correspondiente.'
  ));

  return panel;
}

// ── Logical Name Overlay ─────────────────────────────────────────────────────

// Remove all injected logical name badges (and their flex line-break spacers)
// from the real page DOM.
function removeLogicalNameLabels() {
  document.querySelectorAll('.xrm-ln-label, .xrm-ln-break').forEach(el => el.remove());
}

// Inject a real, in-flow badge right under each field's label — not an
// absolute overlay — so it reads like a permanent part of the form (chip
// with the logical name, pushes the row height like Dynamics' own labels).
//
// Two separate layout problems, both handled here:
// 1. WHERE it lands: appending to "the label's parent" (previous approach)
//    assumed that parent contains ONLY the label. In grid-per-field layouts
//    the label and the value control are siblings under that same parent, so
//    appendChild put the badge AFTER the value too (label → value → badge).
//    Inserting it as the label's next DOM sibling via insertAdjacentElement
//    fixes this regardless of how that shared container is structured.
// 2. HOW it wraps: if that shared container is a flex ROW (label + value, or
//    label + required-asterisk, side by side), plain display:block on the
//    badge does nothing — flex items ignore block formatting and just line
//    up beside each other. Forcing flex-wrap on the row alone isn't enough
//    either — the wrapped item still needs to be the one claiming the full
//    line. Giving the BADGE itself flex-basis:100% did that but also forced
//    it to stretch full-width regardless of how short its text was. Instead,
//    a zero-size spacer between the label and the badge carries the
//    flex-basis:100% (eating the rest of the line so the badge wraps), while
//    the badge stays sized to its own content either way.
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

    const label = container.querySelector('label');
    const row = label ? label.parentElement : null;
    const isFlexRow = !!row && getComputedStyle(row).display.includes('flex');
    if (isFlexRow) row.style.flexWrap = 'wrap';

    const badge = document.createElement('div');
    badge.className = 'xrm-ln-label';
    badge.setAttribute('data-ctrl', name);
    badge.textContent = name;
    // Content-sized chip — max-width:100% instead of none so a very long
    // logical name still clips to the column rather than overflowing the form.
    badge.style.cssText = [
      'display:block', 'position:relative', 'z-index:1',
      'margin:3px 0 2px', 'width:max-content', 'max-width:100%',
      'box-sizing:border-box', 'overflow:hidden', 'text-overflow:ellipsis',
      'background:#f0fdfa', 'border:1px solid #99f6e4', 'border-radius:999px',
      'font-size:11px', 'font-weight:500',
      "font-family:'Segoe UI',-apple-system,BlinkMacSystemFont,system-ui,sans-serif",
      'letter-spacing:.15px',
      'color:#0f766e', 'padding:2px 9px', 'cursor:pointer',
      'white-space:nowrap', 'line-height:1.4',
      'box-shadow:0 1px 2px rgba(15,118,110,0.08)',
      'transition:background .12s ease',
    ].join(';');

    badge.addEventListener('mouseenter', () => { badge.style.background = '#ccfbf1'; });
    badge.addEventListener('mouseleave', () => { badge.style.background = '#f0fdfa'; });

    badge.addEventListener('click', e => {
      e.stopPropagation();
      navigator.clipboard.writeText(name).then(() => {
        const original = name;
        badge.textContent = '✓ Copiado';
        setTimeout(() => { badge.textContent = original; }, 1200);
      });
    });

    if (!label) { container.appendChild(badge); return; }

    // Insert right after the label itself — not appended to the shared
    // container — so it lands between the label and the value control
    // regardless of what else is a sibling in that container.
    if (isFlexRow) {
      const breaker = document.createElement('span');
      breaker.className = 'xrm-ln-break';
      breaker.style.cssText = 'flex-basis:100%;width:0;height:0;overflow:hidden;';
      label.insertAdjacentElement('afterend', breaker);
      breaker.insertAdjacentElement('afterend', badge);
    } else {
      label.insertAdjacentElement('afterend', badge);
    }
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

// ── Matriz de Roles de Seguridad ──────────────────────────────────────────────

const PRIVILEGE_TYPE_LABELS = {
  Create: 'Crear', Read: 'Leer', Write: 'Escribir', Delete: 'Eliminar',
  Append: 'Anexar', AppendTo: 'Anexar a', Assign: 'Asignar', Share: 'Compartir',
};

// PrivilegeDepthMask's exact bit layout isn't publicly documented — this takes
// the highest (most permissive) bit set, which is correct whether the field
// turns out to be a true combinable bitmask or a discrete value that happens
// to equal one of these same powers of two (1=Local/BU, 2=Deep/BU padre-hijo,
// 4=Global/Organización — Basic/Usuario has no bit, it's the default when a
// roleprivileges row exists with none of the higher bits set). Sanity-check
// against a real org: System Administrator should show "Organización" on
// every cell.
function privilegeDepthLabel(mask) {
  if (mask == null) return 'Usuario';
  if (mask & 4) return 'Organización';
  if (mask & 2) return 'Unidad de Negocio (Raíz y Secundarias)';
  if (mask & 1) return 'Unidad de Negocio';
  return 'Usuario';
}

const ROLE_MATRIX_ROW_LIMIT = 200;

function buildRolePrivilegeMatrixFeature() {
  const c = h('div', {});
  const noInfo = !state.formInfo;
  const isLoading = state.rolePrivilegeMatrixResult && state.rolePrivilegeMatrixResult.loading;
  const btn = h('button', { class: 'feature-btn', disabled: noInfo || isLoading });
  btn.appendChild(h('span', { class: 'feature-icon' }, '🛡️'));
  btn.appendChild(h('span', { class: 'feature-text' },
    h('div', { class: 'feature-name' }, isLoading ? 'Buscando…' : '¿Qué roles tienen permisos sobre esta tabla?'),
    h('div', { class: 'feature-desc' }, 'Matriz de privilegios por rol de seguridad, igual al editor nativo')
  ));

  if (noInfo) {
    c.appendChild(btn);
    c.appendChild(buildFormInfoRequiredNote());
    return c;
  }

  btn.addEventListener('click', async () => {
    if (isLoading) return;
    if (state.rolePrivilegeMatrixResult) { state.rolePrivilegeMatrixResult = null; renderSidebar(); return; }
    closeSiblingPanels('utilityResults', 'rolePrivilegeMatrixResult');
    const entityName = state.formInfo.entityName;
    state.rolePrivilegeMatrixResult = { loading: true, entityName };
    renderSidebar();
    try {
      const api = window.XrmInspectAPI;
      if (!api) throw new Error('Módulo API no cargado.');
      const data = await api.getRolePrivilegeMatrix(entityName);
      state.rolePrivilegeMatrixResult = { entityName, ...data };
    } catch (err) {
      state.rolePrivilegeMatrixResult = { entityName, error: err.message || String(err) };
    }
    renderSidebar();
  });
  c.appendChild(btn);
  if (state.rolePrivilegeMatrixResult) c.appendChild(buildRolePrivilegeMatrixResult(state.rolePrivilegeMatrixResult));
  return c;
}

function buildRolePrivilegeMatrixResult(result) {
  const panel = h('div', { class: 'result-panel visible border-blue' });
  panel.appendChild(resultCloseButton(() => { state.rolePrivilegeMatrixResult = null; renderSidebar(); }));
  if (result.loading) { panel.appendChild(spinner(`Buscando roles con permisos sobre ${result.entityName}…`)); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  panel.appendChild(h('div', { class: 'result-title' }, `Roles de Seguridad — ${result.entityName}`));

  if (!result.roles || !result.roles.length) {
    panel.appendChild(h('div', { class: 'dep-empty', style: 'padding:0' }, 'Ningún rol tiene privilegios sobre esta tabla.'));
    return panel;
  }

  const shownRoles = result.roles.slice(0, ROLE_MATRIX_ROW_LIMIT);
  if (result.roles.length > ROLE_MATRIX_ROW_LIMIT) {
    panel.appendChild(h('div', { class: 'warn-box', style: 'margin-bottom:8px;font-size:11px;' },
      `⚠ Mostrando los primeros ${ROLE_MATRIX_ROW_LIMIT} de ${result.roles.length} roles.`));
  }

  const table = h('table', { class: 'meta-table' });
  const headerRow = h('tr', {}, h('th', {}, 'Rol'));
  result.privileges.forEach(p => headerRow.appendChild(h('th', {}, PRIVILEGE_TYPE_LABELS[p] || p)));
  table.appendChild(headerRow);

  shownRoles.forEach(role => {
    const tr = h('tr', {}, h('td', {}, role.roleName));
    result.privileges.forEach(p => {
      const has = Object.prototype.hasOwnProperty.call(role.access, p);
      tr.appendChild(h('td', { style: has ? 'color:#93c5fd;' : 'color:#3d4462;' },
        has ? privilegeDepthLabel(role.access[p]) : 'Ninguno'));
    });
    table.appendChild(tr);
  });

  panel.appendChild(h('div', { style: 'overflow-x:auto;' }, table));
  return panel;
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
  closeSiblingPanels('formInspectorResults', 'fieldResult');
  const fieldName = getFieldNameFromElement(e.target);
  if (!fieldName) { state.fieldResult = { error: 'No se pudo determinar el nombre del campo. Hacé clic directamente en el campo.' }; renderSidebar(); return; }
  state.fieldResult = { loading: true };
  renderSidebar();
  state.fieldResult = await runInPageContext(getFieldInfo, [fieldName]);
  renderSidebar();

  // Progressive enhancement — creation date comes from metadata (Web API), not
  // Xrm.Page, and needs the entity name, so it's fetched separately and merged
  // in once ready without blocking the rest of the field info.
  if (!state.fieldResult.error && state.formInfo && state.formInfo.entityName && window.XrmInspectAPI) {
    try {
      const meta = await window.XrmInspectAPI.getAttributeMetadata(state.formInfo.entityName, fieldName);
      if (meta && meta.CreatedOn && state.fieldResult && state.fieldResult.logicalName === fieldName) {
        state.fieldResult = { ...state.fieldResult, createdOn: meta.CreatedOn };
        renderSidebar();
      }
    } catch (_) {}
  }
}

function buildFieldResult(result) {
  const panel = h('div', { class: 'result-panel visible border-blue' });
  panel.appendChild(resultCloseButton(() => { state.fieldResult = null; state.inlineFieldDeps = null; renderSidebar(); }));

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
  if (result.createdOn) panel.appendChild(rRow('Fecha de Creación', result.createdOn.slice(0, 10)));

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

  // Phase 5: OptionSet valid values collapsible table. statuscode specifically
  // gets grouped by its associated statecode (Activo/Inactivo/…) — Dataverse's
  // StatusAttributeMetadata carries a State value per option (via $expand=
  // OptionSet) that Xrm.Page.getAttribute().getOptions() never exposes
  // client-side, so this needs its own Web API call. That call is deferred
  // until the user actually expands this section (first click), not fetched
  // up front for every field — most fields here aren't statuscode.
  if (result.options && result.options.length) {
    const isStatusCode = result.logicalName === 'statuscode';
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

    function buildOptionsTable(options) {
      const table = h('table', { class: 'options-table' });
      table.appendChild(h('tr', {}, h('th', {}, 'Etiqueta'), h('th', {}, 'Valor')));
      options.forEach(opt => {
        const copyBtn = h('button', { class: 'options-copy' }, 'Copiar');
        copyBtn.addEventListener('click', () => copyText(String(opt.value), copyBtn));
        table.appendChild(h('tr', {}, h('td', {}, opt.text), h('td', {}, h('span', {}, String(opt.value)), copyBtn)));
      });
      return table;
    }

    // Groups: Activo(0) before Inactivo(1) before any other/unrecognized state,
    // matching the statecode convention already documented in CLAUDE.md.
    function buildGroupedByState(stateMap, statusStateMap) {
      const byState = new Map();
      result.options.forEach(opt => {
        const stateVal = statusStateMap.has(opt.value) ? statusStateMap.get(opt.value) : null;
        const key = stateVal != null ? stateVal : -1;
        if (!byState.has(key)) byState.set(key, []);
        byState.get(key).push(opt);
      });
      const wrap = h('div', {});
      [...byState.keys()].sort((a, b) => a - b).forEach(key => {
        const label = key === -1 ? '⚠ Estado no encontrado' : `${stateMap.get(key) || 'Estado ' + key} (${key})`;
        wrap.appendChild(h('div', { style: 'font-size:11px;font-weight:600;color:#93c5fd;margin:6px 0 2px;' }, label));
        wrap.appendChild(buildOptionsTable(byState.get(key)));
      });
      return wrap;
    }

    function renderBody() {
      body.innerHTML = '';
      if (!isStatusCode) { body.appendChild(buildOptionsTable(result.options)); return; }
      if (result._statusGroupsLoading) { body.appendChild(spinner('Agrupando por estado…')); return; }
      if (result._statusGroups) { body.appendChild(buildGroupedByState(result._statusGroups.stateMap, result._statusGroups.statusStateMap)); return; }
      body.appendChild(buildOptionsTable(result.options));
      if (result._statusGroupsError) {
        body.appendChild(h('div', { class: 'warn-box', style: 'margin-top:6px;font-size:10px;' },
          '⚠ No se pudo agrupar por estado: ' + result._statusGroupsError));
      }
    }
    renderBody();

    toggle.addEventListener('click', async () => {
      optionsOpen = !optionsOpen;
      body.classList.toggle('open', optionsOpen);
      toggle.querySelector('.options-chevron').textContent = optionsOpen ? '▼' : '▶';

      const canResolve = isStatusCode && !result._statusGroups && !result._statusGroupsLoading &&
        state.formInfo && state.formInfo.entityName && window.XrmInspectAPI;
      if (optionsOpen && canResolve) {
        result._statusGroupsLoading = true;
        renderBody();
        try {
          const data = await window.XrmInspectAPI.getStateStatusOptions(state.formInfo.entityName);
          const stateMap = new Map();
          (data.stateOptions || []).forEach(attr => (attr.OptionSet && attr.OptionSet.Options || []).forEach(o => {
            stateMap.set(o.Value, (o.Label && o.Label.UserLocalizedLabel && o.Label.UserLocalizedLabel.Label) || String(o.Value));
          }));
          const statusStateMap = new Map();
          (data.statusOptions || []).forEach(attr => (attr.OptionSet && attr.OptionSet.Options || []).forEach(o => {
            statusStateMap.set(o.Value, o.State);
          }));
          result._statusGroups = { stateMap, statusStateMap };
        } catch (err) {
          result._statusGroupsError = err.message || String(err);
        }
        result._statusGroupsLoading = false;
        renderBody();
      }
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
    if (state.unlockResult.success) {
      const isLocked = !!state.unlockResult.locked;
      const isBusy = !!state.unlockResult.busy;
      const box = h('div', { class: 'success-box' },
        (isLocked ? '🔒 Bloqueado de nuevo: ' : '✓ Desbloqueado: ') + state.unlockResult.fieldName + ' '
      );
      const toggleBtn = h('button', { class: 'form-info-btn', style: 'margin-left:8px;' },
        isBusy ? '…' : (isLocked ? '🔓 Desbloquear de nuevo' : '🔒 Bloquear de nuevo'));
      if (isBusy) toggleBtn.disabled = true;
      toggleBtn.addEventListener('click', async () => {
        if (state.unlockResult.busy) return;
        const fieldName = state.unlockResult.fieldName;
        const goingToLock = !state.unlockResult.locked;
        state.unlockResult = Object.assign({}, state.unlockResult, { busy: true });
        renderSidebar();
        const r = await runInPageContext(goingToLock ? lockField : unlockField, [fieldName]);
        state.unlockResult = r.error ? { error: r.error } : { success: true, fieldName, locked: goingToLock };
        renderSidebar();
      });
      box.appendChild(toggleBtn);
      c.appendChild(box);
    } else {
      c.appendChild(h('div', { class: 'error-box' }, '⚠ ' + (state.unlockResult.error || 'Error desconocido')));
    }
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
  closeSiblingPanels('formInspectorResults', 'unlockResult');
  const fieldName = getFieldNameFromElement(e.target);
  if (!fieldName) { state.unlockResult = { error: 'No se pudo determinar el nombre del campo.' }; renderSidebar(); return; }
  state.unlockResult = await runInPageContext(unlockField, [fieldName]);
  renderSidebar();
}

// ── Mostrar Campos, Tabs y Secciones Ocultas ─────────────────────────────────

// The MAIN button itself is the toggle — clicking it a 2nd time re-hides
// exactly what the 1st click made visible (via the same fields/tabs/sections
// list showAllHiddenFields() returned), and a 3rd click shows them again.
// Previously the revert only existed as a small secondary button buried
// inside the success box, so the main 👁 button itself never seemed to
// "revert" — this is why the toggle looked broken despite hideFields()
// already existing and working correctly.
function buildShowHiddenFieldsFeature() {
  const c = h('div', {});
  const result = state.showHiddenFieldsResult;
  const isLoading = result && result.loading;
  const isHiding = result && result.hiding;
  const isShown = !!(result && result.shown); // something is currently forced-visible by this tool

  const btn = h('button', { class: 'feature-btn' },
    h('span', { class: 'feature-icon' }, isShown ? '🙈' : '👁'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' },
        isLoading ? 'Mostrando…' : isHiding ? 'Ocultando…' : isShown ? 'Ocultar de Nuevo' : 'Mostrar Campos, Tabs y Secciones Ocultas'),
      h('div', { class: 'feature-desc' }, isShown
        ? 'Vuelve a ocultar exactamente lo que este botón mostró'
        : 'Fuerza visible=true en todo el formulario: campos, tabs y secciones')
    )
  );
  if (isLoading || isHiding) btn.disabled = true;
  btn.addEventListener('click', async () => {
    if (isLoading || isHiding) return;

    if (isShown) {
      // 2nd click — revert only what we made visible, not the whole form.
      state.showHiddenFieldsResult = Object.assign({}, result, { hiding: true });
      renderSidebar();
      const hideResult = await runInPageContext(hideFields, [{ fields: result.fields, tabs: result.tabs, sections: result.sections }]);
      state.showHiddenFieldsResult = hideResult.error ? { error: hideResult.error } : null;
      renderSidebar();
      return;
    }

    // 1st (or 3rd, 5th, …) click — show whatever is currently hidden.
    closeSiblingPanels('formInspectorResults', 'showHiddenFieldsResult');
    state.showHiddenFieldsResult = { loading: true };
    renderSidebar();
    state.showHiddenFieldsResult = await runInPageContext(showAllHiddenFields, []);
    renderSidebar();
  });
  c.appendChild(btn);
  if (result && !isLoading) c.appendChild(buildShowHiddenFieldsResult(result));
  return c;
}

function buildShowHiddenFieldsResult(result) {
  if (result.error) return h('div', { class: 'error-box' }, '⚠ ' + result.error);
  if (!result.shown) return h('div', { class: 'success-box' }, 'No había nada oculto.');

  const fields = result.fields || [];
  const tabs = result.tabs || [];
  const sections = result.sections || [];
  const parts = [];
  if (fields.length) parts.push(`${fields.length} campo(s)`);
  if (tabs.length) parts.push(`${tabs.length} tab(s)`);
  if (sections.length) parts.push(`${sections.length} sección(es)`);

  const box = h('div', { class: 'success-box' }, `✓ Ahora visible: ${parts.join(', ')}. `);
  const copyBtn = h('button', { class: 'form-info-btn', style: 'margin-left:8px;' }, 'Copiar nombres');
  copyBtn.addEventListener('click', () => {
    const names = [...fields, ...tabs, ...sections.map(s => `${s.tab} > ${s.name}`)];
    copyText(names.join('\n'), copyBtn);
  });
  box.appendChild(copyBtn);
  return box;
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
  closeSiblingPanels('formInspectorResults', 'subgridResult');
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
  panel.appendChild(resultCloseButton(() => { state.subgridResult = null; renderSidebar(); }));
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
  // /tools/vieweditor/viewManager.aspx is the retired classic web client
  // page — same fix as "Editar Formulario": deep-link into the maker portal.
  if (result.viewId && result.targetEntity && window.XrmInspectAPI) {
    const api = window.XrmInspectAPI;
    const eb = h('button', { class: 'subgrid-btn' }, 'Editar Vista');
    eb.addEventListener('click', async () => {
      eb.disabled = true; eb.textContent = '…';
      try {
        const [envId, solutionId] = await Promise.all([
          api.getEnvironmentId(),
          api.getDefaultSolutionId(),
        ]);
        if (!envId || !solutionId) throw new Error('Sin EnvironmentId/SolutionId');
        window.open(`https://make.powerapps.com/e/${envId}/s/${solutionId}/entity/${result.targetEntity}/view/edit/${result.viewId}`, '_blank');
      } catch (_) { eb.textContent = '⚠'; }
      setTimeout(() => { eb.disabled = false; eb.textContent = 'Editar Vista'; }, 1500);
    });
    actions.appendChild(eb);
  }
  if (result.viewId) {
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
  if (result.fetchXml) {
    const fb = h('button', { class: 'subgrid-btn' }, 'Copiar FetchXML');
    fb.addEventListener('click', () => copyText(formatXml(result.fetchXml), fb));
    actions.appendChild(fb);
    const fdb = h('button', { class: 'subgrid-btn' }, '⬇ Descargar FetchXML');
    fdb.addEventListener('click', () => {
      const blob = new Blob([formatXml(result.fetchXml)], { type: 'application/xml' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (result.logicalName || result._name || 'subgrid').replace(/[^\w\s-]/g, '').trim() + '-fetchxml.xml';
      a.click();
      URL.revokeObjectURL(a.href);
    });
    actions.appendChild(fdb);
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
    closeSiblingPanels('utilityResults', 'businessRulesResult');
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
  if (state.businessRulesResult) c.appendChild(buildBusinessRulesResult(state.businessRulesResult, () => { state.businessRulesResult = null; renderSidebar(); }));
  return c;
}

// onClose is passed in — this panel is shared by two independent triggers
// (the Utilidades feature and the Form Info "Reglas" shortcut), each backed
// by its own state field, so the panel can't assume which one to clear.
function buildBusinessRulesResult(result, onClose) {
  const panel = h('div', { class: 'result-panel visible border-purple' });
  panel.appendChild(resultCloseButton(onClose));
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

// ── Ver Valores del Registro ─────────────────────────────────────────────────

// Xrm.Page.data.entity.attributes only contains attributes bound to a control
// on the CURRENT form — statuscode/statecode/createdon/modifiedon and custom
// fields not placed on this particular form never show up there even though
// they exist on the record. We always merge these back in via the Web API.
const ALWAYS_INCLUDE_FIELDS = ['statecode', 'statuscode', 'createdon', 'modifiedon'];

// Fetches the fields that Xrm.Page silently omits (see ALWAYS_INCLUDE_FIELDS
// above, plus every custom attribute — any publisher prefix, not just "new_")
// and appends them to result.fields in place.
async function mergeAlwaysIncludeFields(result, info) {
  const api = window.XrmInspectAPI;
  if (!api || !info || !info.entityName || !info.recordId) return;

  const existing = new Set(result.fields.map(f => f.logicalName));
  let attrs = [];
  try { attrs = (await api.getEntityAttributes(info.entityName)).value || []; } catch (_) {}

  const customNames = attrs
    .filter(a => a.IsCustomAttribute && a.IsValidForRead !== false)
    .filter(a => {
      const t = (a.AttributeTypeName && a.AttributeTypeName.Value) ? a.AttributeTypeName.Value : String(a.AttributeTypeName || '');
      return t !== 'VirtualType' && t !== 'ImageType' && t !== 'FileType';
    })
    .map(a => a.LogicalName);

  const wanted = [...new Set([...ALWAYS_INCLUDE_FIELDS, ...customNames])].filter(n => !existing.has(n));
  if (!wanted.length) return;

  let data;
  try {
    const entitySet = await api.getEntitySetName(info.entityName);
    data = await api.getRecordFieldValues(entitySet, info.recordId, wanted);
  } catch (_) {
    return;
  }

  wanted.forEach(name => {
    if (!(name in data)) return;
    const formatted = data[`${name}@OData.Community.Display.V1.FormattedValue`];
    const raw = data[name];
    const value = formatted != null ? formatted : (raw == null ? null : String(raw));
    result.fields.push({ logicalName: name, type: null, value, isDirty: false });
  });
  result.fields.sort((a, b) => a.logicalName.localeCompare(b.logicalName));
}

function buildFieldValuesFeature() {
  const c = h('div', {});
  const noInfo = !state.formInfo;
  const btn = h('button', { class: 'feature-btn', disabled: noInfo });
  btn.appendChild(h('span', { class: 'feature-icon' }, '📄'));
  btn.appendChild(h('span', { class: 'feature-text' },
    h('div', { class: 'feature-name' }, 'Ver Valores del Registro'),
    h('div', { class: 'feature-desc' }, 'Nombre lógico y valor actual de todos los campos')
  ));

  if (noInfo) {
    c.appendChild(btn);
    c.appendChild(buildFormInfoRequiredNote());
    return c;
  }

  btn.addEventListener('click', async () => {
    if (state.fieldValuesResult && state.fieldValuesResult.loading) return;
    if (state.fieldValuesResult) { state.fieldValuesResult = null; renderSidebar(); return; }
    closeSiblingPanels('recordDataResults', 'fieldValuesResult');
    state.fieldValuesResult = { loading: true };
    renderSidebar();
    const result = await runInPageContext(getAllFieldValues, []);
    if (!result.error) await mergeAlwaysIncludeFields(result, state.formInfo);
    state.fieldValuesResult = result;
    renderSidebar();
  });
  c.appendChild(btn);
  if (state.fieldValuesResult) c.appendChild(buildFieldValuesPanel(state.fieldValuesResult));
  return c;
}

function buildFieldValuesPanel(result) {
  const panel = h('div', { class: 'xml-panel' });
  const closeBtn = h('button', { class: 'results-close', onclick: () => { state.fieldValuesResult = null; renderSidebar(); } }, '✕');
  panel.appendChild(h('div', { class: 'xml-panel-bar' }, h('span', {}, '📄 Valores del Registro'), closeBtn));

  if (result.loading) { panel.appendChild(h('div', { style: 'padding:10px;' }, spinner())); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  const content = h('div', { style: 'padding:10px;' });

  const dlBtn = h('button', { class: 'form-info-btn', style: 'margin-bottom:8px;' }, '⬇ Descargar JSON');
  dlBtn.addEventListener('click', () => {
    const json = JSON.stringify(result.fields, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.formInfo.entityName || 'registro') + '-valores.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  content.appendChild(dlBtn);

  const copyAllBtn = h('button', { class: 'form-info-btn', style: 'margin:0 0 8px 6px;' }, '📋 Copiar todo');
  copyAllBtn.addEventListener('click', () => {
    const text = result.fields.map(f => `${f.logicalName} = ${f.value ?? '(vacío)'}`).join('\n');
    copyText(text, copyAllBtn);
  });
  content.appendChild(copyAllBtn);

  const searchInput = h('input', { class: 'meta-search', type: 'text', placeholder: '🔍 Buscar campo o valor…' });
  content.appendChild(searchInput);

  const tableWrap = h('div', {});
  content.appendChild(tableWrap);

  function renderTable(filter) {
    tableWrap.innerHTML = '';
    const fl = filter.toLowerCase();
    const filtered = fl
      ? result.fields.filter(f => f.logicalName.toLowerCase().includes(fl) || String(f.value || '').toLowerCase().includes(fl))
      : result.fields;
    const table = h('table', { class: 'meta-table' });
    table.appendChild(h('tr', {}, h('th', {}, 'Nombre lógico'), h('th', {}, 'Valor'), h('th', {})));
    filtered.forEach(f => {
      const cpBtn = h('button', { class: 'form-info-btn', style: 'padding:1px 5px;font-size:10px;' }, '📋');
      cpBtn.addEventListener('click', () => copyText(String(f.value ?? ''), cpBtn));
      const valueCell = f.value == null
        ? h('span', { style: 'color:#3d4462;font-style:italic;' }, '(vacío)')
        : h('span', {}, f.value);
      table.appendChild(h('tr', {},
        h('td', { class: f.isDirty ? 'meta-required' : '' }, f.logicalName + (f.isDirty ? ' ✏️' : '')),
        h('td', {}, valueCell),
        h('td', {}, cpBtn)
      ));
    });
    tableWrap.appendChild(table);
    if (!filtered.length) tableWrap.appendChild(h('div', { class: 'dep-empty' }, 'Sin resultados.'));
  }
  searchInput.addEventListener('input', () => renderTable(searchInput.value));
  renderTable('');

  const dirtyCount = result.fields.filter(f => f.isDirty).length;
  content.appendChild(h('div', { style: 'font-size:10px;color:#64748b;margin-top:6px;' },
    `${result.fields.length} campos · ${dirtyCount} modificado(s) sin guardar (✏️)`
  ));

  panel.appendChild(content);
  return panel;
}

// ── ¿Por qué dice "Sin guardar"? ──────────────────────────────────────────────

function buildUnsavedDiffFeature() {
  const c = h('div', {});
  const noInfo = !state.formInfo;
  const btn = h('button', { class: 'feature-btn', disabled: noInfo });
  btn.appendChild(h('span', { class: 'feature-icon' }, '⚠️'));
  btn.appendChild(h('span', { class: 'feature-text' },
    h('div', { class: 'feature-name' }, '¿Por qué dice "Sin guardar"?'),
    h('div', { class: 'feature-desc' }, 'Detecta qué campos cambiaron y no se guardaron')
  ));

  if (noInfo) {
    c.appendChild(btn);
    c.appendChild(buildFormInfoRequiredNote());
    return c;
  }

  btn.addEventListener('click', async () => {
    if (state.unsavedDiffResult && state.unsavedDiffResult.loading) return;
    if (state.unsavedDiffResult) { state.unsavedDiffResult = null; renderSidebar(); return; }
    closeSiblingPanels('recordDataResults', 'unsavedDiffResult');
    state.unsavedDiffResult = { loading: true };
    renderSidebar();
    state.unsavedDiffResult = await runInPageContext(getAllFieldValues, []);
    renderSidebar();
  });
  c.appendChild(btn);
  if (state.unsavedDiffResult) c.appendChild(buildUnsavedDiffPanel(state.unsavedDiffResult));
  return c;
}

function buildUnsavedDiffPanel(result) {
  const panel = h('div', { class: 'xml-panel' });
  const closeBtn = h('button', { class: 'results-close', onclick: () => { state.unsavedDiffResult = null; renderSidebar(); } }, '✕');
  panel.appendChild(h('div', { class: 'xml-panel-bar' }, h('span', {}, '⚠️ Diagnóstico "Sin guardar"'), closeBtn));

  if (result.loading) { panel.appendChild(h('div', { style: 'padding:10px;' }, spinner())); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  const content = h('div', { style: 'padding:10px;' });
  const dirtyFields = result.fields.filter(f => f.isDirty);

  if (!result.entityIsDirty && !dirtyFields.length) {
    content.appendChild(h('div', { class: 'success-box' }, '✓ El formulario no tiene cambios sin guardar.'));
    panel.appendChild(content);
    return panel;
  }

  if (result.entityIsDirty && !dirtyFields.length) {
    content.appendChild(h('div', { class: 'warn-box' },
      '⚠ El formulario está marcado como "Sin guardar" pero ningún campo individual aparece modificado. ' +
      'Puede deberse a cambios en subgrillas, notas, archivos adjuntos o relaciones N:N, que no se reflejan como atributos del formulario.'
    ));
    panel.appendChild(content);
    return panel;
  }

  content.appendChild(h('div', { class: 'warn-box' },
    `⚠ ${dirtyFields.length} campo(s) modificado(s) desde que se cargó o guardó el formulario por última vez. ` +
    'Esto es lo que dispara el indicador "Sin guardar" — revisá si algún script del onLoad está seteando estos valores sin guardarlos.'
  ));

  const copyAllBtn = h('button', { class: 'form-info-btn', style: 'margin:8px 0;' }, '📋 Copiar lista');
  copyAllBtn.addEventListener('click', () => {
    const text = dirtyFields.map(f => `${f.logicalName} = ${f.value ?? '(vacío)'}`).join('\n');
    copyText(text, copyAllBtn);
  });
  content.appendChild(copyAllBtn);

  dirtyFields.forEach(f => {
    const cpBtn = h('button', { class: 'subgrid-btn' }, 'Copiar');
    cpBtn.addEventListener('click', () => copyText(String(f.value ?? ''), cpBtn));
    content.appendChild(h('div', { class: 'biz-rule-card' },
      h('div', { class: 'biz-rule-header' },
        h('span', { class: 'biz-rule-status draft' }, 'Modificado'),
        cpBtn
      ),
      h('div', { class: 'biz-rule-name' }, f.logicalName),
      h('div', { class: 'biz-rule-meta' },
        h('span', { class: 'step-tag' }, f.value == null ? '(vacío)' : f.value)
      )
    ));
  });

  panel.appendChild(content);
  return panel;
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
